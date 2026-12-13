use crate::config::{build_argv, VaultConfig};
use crate::error::{AppError, AppResult};
use crate::vault::{resolve_safe_vault_path, sha256_bytes};
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;

const FLUSH_INTERVAL_MS: u64 = 16;
const MAX_RING_BYTES: usize = 256 * 1024;
const MAX_CHUNK_BYTES: usize = 32 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", content = "payload")]
pub enum PtyOutputEvent {
    Data(Vec<u8>),
    Exit(i32),
    Error(String),
}

// --- OS-Specific Process Tree & Throttling Guard ---

#[cfg(windows)]
mod os_proc {
    use std::ffi::c_void;
    use std::ptr;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectCpuRateControlInformation,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_CPU_RATE_CONTROL_INFORMATION, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_CPU_RATE_CONTROL_ENABLE, JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, SetPriorityClass, IDLE_PRIORITY_CLASS, NORMAL_PRIORITY_CLASS,
        PROCESS_ALL_ACCESS, PROCESS_SET_INFORMATION,
    };

    pub struct OsProcessGuard {
        job: HANDLE,
        pid: Option<u32>,
    }

    unsafe impl Send for OsProcessGuard {}
    unsafe impl Sync for OsProcessGuard {}

    impl OsProcessGuard {
        pub fn new() -> Result<Self, std::io::Error> {
            unsafe {
                let job = CreateJobObjectW(ptr::null(), ptr::null());
                if job == 0 {
                    return Err(std::io::Error::last_os_error());
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    let err = std::io::Error::last_os_error();
                    CloseHandle(job);
                    return Err(err);
                }
                Ok(Self { job, pid: None })
            }
        }

        pub fn assign_pid(&mut self, pid: u32) {
            self.pid = Some(pid);
            unsafe {
                let proc = OpenProcess(PROCESS_ALL_ACCESS, 0, pid);
                if proc != 0 {
                    let _ = AssignProcessToJobObject(self.job, proc);
                    CloseHandle(proc);
                }
            }
        }

        pub fn set_throttled(&self, throttled: bool, cpu_rate_percent: u32) {
            unsafe {
                let mut cpu_info: JOBOBJECT_CPU_RATE_CONTROL_INFORMATION = std::mem::zeroed();
                if throttled {
                    cpu_info.ControlFlags =
                        JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
                    cpu_info.Anonymous.CpuRate = cpu_rate_percent.clamp(1, 100) * 100;
                } else {
                    cpu_info.ControlFlags = 0;
                }
                let _ = SetInformationJobObject(
                    self.job,
                    JobObjectCpuRateControlInformation,
                    &cpu_info as *const _ as *const c_void,
                    std::mem::size_of::<JOBOBJECT_CPU_RATE_CONTROL_INFORMATION>() as u32,
                );

                if let Some(pid) = self.pid {
                    let proc = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
                    if proc != 0 {
                        let cls = if throttled {
                            IDLE_PRIORITY_CLASS
                        } else {
                            NORMAL_PRIORITY_CLASS
                        };
                        let _ = SetPriorityClass(proc, cls);
                        CloseHandle(proc);
                    }
                }
            }
        }
    }

    impl Drop for OsProcessGuard {
        fn drop(&mut self) {
            unsafe {
                if self.job != 0 {
                    CloseHandle(self.job);
                    self.job = 0;
                }
            }
        }
    }
}

#[cfg(unix)]
mod os_proc {
    pub struct OsProcessGuard {
        pid: Option<u32>,
    }

    impl OsProcessGuard {
        pub fn new() -> Result<Self, std::io::Error> {
            Ok(Self { pid: None })
        }

        pub fn assign_pid(&mut self, pid: u32) {
            self.pid = Some(pid);
        }

        pub fn set_throttled(&self, throttled: bool, _cpu_rate_percent: u32) {
            if let Some(pid) = self.pid {
                let prio = if throttled { 19 } else { 0 };
                unsafe {
                    libc::setpriority(libc::PRIO_PGRP, pid as libc::id_t, prio);
                }
            }
        }
    }

    impl Drop for OsProcessGuard {
        fn drop(&mut self) {
            if let Some(pid) = self.pid {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGTERM);
                }
            }
        }
    }
}

use os_proc::OsProcessGuard;

struct ProcessHandle {
    mode: String,
    _guard: OsProcessGuard,
    pty_master: Option<Box<dyn MasterPty + Send>>,
    pty_writer: Option<Box<dyn Write + Send>>,
}

#[derive(Default)]
pub struct ProcessRegistry {
    active: Mutex<HashMap<(String, String), ProcessHandle>>,
}

#[cfg(windows)]
fn resolve_windows_command(prog: &str, args: &[String]) -> (String, Vec<String>) {
    let prog_path = Path::new(prog);
    // If caller already gave an explicit path or extension, check if it's .bat/.cmd
    if prog_path.components().count() > 1 || prog_path.extension().is_some() {
        let ext = prog_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase());
        if matches!(ext.as_deref(), Some("bat" | "cmd")) {
            let mut cmd_args = vec!["/C".to_string(), prog.to_string()];
            cmd_args.extend(args.iter().cloned());
            return ("cmd.exe".to_string(), cmd_args);
        }
        return (prog.to_string(), args.to_vec());
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            for ext in ["exe", "com"] {
                let candidate = dir.join(format!("{prog}.{ext}"));
                if candidate.is_file() {
                    return (candidate.to_string_lossy().to_string(), args.to_vec());
                }
            }
            for ext in ["bat", "cmd"] {
                let candidate = dir.join(format!("{prog}.{ext}"));
                if candidate.is_file() {
                    let mut cmd_args = vec!["/C".to_string(), candidate.to_string_lossy().to_string()];
                    cmd_args.extend(args.iter().cloned());
                    return ("cmd.exe".to_string(), cmd_args);
                }
            }
        }
    }

    // Fallback for Lean 4 installed via elan (%USERPROFILE%\.elan\bin\lean.exe)
    if prog.eq_ignore_ascii_case("lean") || prog.eq_ignore_ascii_case("lake") {
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let candidate = Path::new(&profile)
                .join(".elan")
                .join("bin")
                .join(format!("{prog}.exe"));
            if candidate.is_file() {
                return (candidate.to_string_lossy().to_string(), args.to_vec());
            }
        }
    }

    (prog.to_string(), args.to_vec())
}

#[cfg(not(windows))]
fn resolve_windows_command(prog: &str, args: &[String]) -> (String, Vec<String>) {
    (prog.to_string(), args.to_vec())
}

impl ProcessRegistry {
    pub fn run_block(
        self: &Arc<Self>,
        vault_root: &Path,
        cache_root: &Path,
        tab_id: String,
        block_id: String,
        note_id: String,
        rel_code_path: String,
        lang: String,
        mode_override: Option<String>,
        flags: Option<String>,
        channel: Channel<PtyOutputEvent>,
    ) -> AppResult<()> {
        let cfg = VaultConfig::load(vault_root)?;
        let profile = cfg.get_language(&lang)?.clone();
        let mode = mode_override
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| profile.default_mode.clone());

        // Stop any previous execution for this same (tab_id, block_id)
        self.stop_block(&tab_id, &block_id);

        {
            let map = self.active.lock().unwrap();
            if map.len() >= cfg.supervisor.max_concurrent_processes {
                return Err(AppError::Runner(format!(
                    "Max concurrent processes ({}) reached",
                    cfg.supervisor.max_concurrent_processes
                )));
            }
        }

        let aux_dir = vault_root.join(".system/aux").join(&note_id);
        let code_file = resolve_safe_vault_path(&aux_dir, &rel_code_path)?;
        if !code_file.exists() {
            return Err(AppError::Runner(format!(
                "Auxiliary source file not found: {rel_code_path}"
            )));
        }

        // External machine-local build artifact path
        let vault_hash = &sha256_bytes(vault_root.to_string_lossy().as_bytes())[..12];
        let safe_block_name: String = block_id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
            .collect();
        let build_dir = cache_root
            .join("build")
            .join(vault_hash)
            .join(&note_id);
        std::fs::create_dir_all(&build_dir)?;
        let bin_name = if cfg!(windows) {
            format!("{safe_block_name}.exe")
        } else {
            safe_block_name
        };
        let bin_path = build_dir.join(bin_name);

        // Optional compile step
        if let Some(ref compile_tmpl) = profile.compile_cmd {
            let (raw_comp_prog, raw_comp_args) =
                build_argv(compile_tmpl, &code_file, &bin_path, flags.as_deref())?;
            let (comp_prog, comp_args) = resolve_windows_command(&raw_comp_prog, &raw_comp_args);
            let _ = channel.send(PtyOutputEvent::Data(
                format!("\x1b[90m$ {comp_prog} {}\x1b[0m\r\n", comp_args.join(" "))
                    .into_bytes(),
            ));
            let output = Command::new(&comp_prog)
                .args(&comp_args)
                .current_dir(&aux_dir)
                .output()
                .map_err(|e| AppError::Runner(format!("Failed to launch compiler '{comp_prog}': {e}")))?;

            if !output.stdout.is_empty() {
                let _ = channel.send(PtyOutputEvent::Data(output.stdout));
            }
            if !output.stderr.is_empty() {
                let _ = channel.send(PtyOutputEvent::Data(output.stderr));
            }
            if !output.status.success() {
                let code = output.status.code().unwrap_or(1);
                let _ = channel.send(PtyOutputEvent::Exit(code));
                return Ok(());
            }
        }

        let run_flags = if profile.compile_cmd.is_none() {
            flags.as_deref()
        } else {
            None
        };
        let (raw_run_prog, raw_run_args) =
            build_argv(&profile.run_cmd, &code_file, &bin_path, run_flags)?;
        let (run_prog, run_args) = resolve_windows_command(&raw_run_prog, &raw_run_args);

        if mode == "gui" {
            let mut guard = OsProcessGuard::new()?;
            let mut child = Command::new(&run_prog)
                .args(&run_args)
                .current_dir(&aux_dir)
                .spawn()
                .map_err(|e| AppError::Runner(format!("Failed to launch '{run_prog}': {e}")))?;
            guard.assign_pid(child.id());

            let key = (tab_id.clone(), block_id.clone());
            {
                let mut map = self.active.lock().unwrap();
                map.insert(
                    key.clone(),
                    ProcessHandle {
                        mode: "gui".into(),
                        _guard: guard,
                        pty_master: None,
                        pty_writer: None,
                    },
                );
            }

            let registry = Arc::clone(self);
            std::thread::spawn(move || {
                let status = child.wait();
                let code = status.ok().and_then(|s| s.code()).unwrap_or(0);
                registry.active.lock().unwrap().remove(&key);
                let _ = channel.send(PtyOutputEvent::Exit(code));
            });
            return Ok(());
        }

        // Interactive PTY mode (mode=terminal)
        let mut effective_cwd = aux_dir.clone();
        let (final_prog, final_args) =
            if lang.eq_ignore_ascii_case("lean") || lang.eq_ignore_ascii_case("lean4") {
                let mut lake_candidates = vec![vault_root.join(".system/lean")];
                // Also scan immediate subdirectories of `.system/lean/` (e.g. `.system/lean/mathlib_env/`)
                if let Ok(entries) = std::fs::read_dir(vault_root.join(".system/lean")) {
                    for entry in entries.flatten() {
                        if entry.path().is_dir() {
                            lake_candidates.push(entry.path());
                        }
                    }
                }
                lake_candidates.push(vault_root.to_path_buf());

                let lake_dir = lake_candidates
                    .into_iter()
                    .find(|d| d.join("lakefile.toml").is_file() || d.join("lakefile.lean").is_file());
                if let Some(ld) = lake_dir {
                    effective_cwd = ld;
                    let (lp, la) = resolve_windows_command(
                        "lake",
                        &[
                            "env".to_string(),
                            "lean".to_string(),
                            code_file.to_string_lossy().to_string(),
                        ],
                    );
                    (lp, la)
                } else {
                    (run_prog.clone(), run_args.clone())
                }
            } else {
                (run_prog.clone(), run_args.clone())
            };

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| AppError::Runner(format!("openpty failed: {e}")))?;

        let mut cmd = CommandBuilder::new(&final_prog);
        cmd.args(&final_args);
        cmd.cwd(&effective_cwd);

        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            if lang.eq_ignore_ascii_case("lean") || lang.eq_ignore_ascii_case("lean4") {
                AppError::Runner(format!(
                    "Failed to launch Lean 4 ('{final_prog}'): {e}. Install elan (https://elan-init.lean-lang.org) and restart Atenas. For 'import Mathlib...', initialize a Lake project in '<vault>/.system/lean/' with Mathlib."
                ))
            } else {
                AppError::Runner(format!("Failed to spawn '{final_prog}': {e}"))
            }
        })?;
        drop(pair.slave);

        let mut guard = OsProcessGuard::new()?;
        if let Some(pid) = child.process_id() {
            guard.assign_pid(pid);
        }

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| AppError::Runner(format!("PTY reader error: {e}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| AppError::Runner(format!("PTY writer error: {e}")))?;

        let key = (tab_id, block_id);
        {
            let mut map = self.active.lock().unwrap();
            map.insert(
                key.clone(),
                ProcessHandle {
                    mode: "terminal".into(),
                    _guard: guard,
                    pty_master: Some(pair.master),
                    pty_writer: Some(writer),
                },
            );
        }

        // Bounded ring buffer + 16ms batched flush thread
        let ring = Arc::new(Mutex::new(VecDeque::<u8>::with_capacity(MAX_RING_BYTES)));
        let done_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));

        let ring_writer = Arc::clone(&ring);
        let done_writer = Arc::clone(&done_flag);
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut q = ring_writer.lock().unwrap();
                        for &b in &buf[..n] {
                            if q.len() >= MAX_RING_BYTES {
                                q.pop_front();
                            }
                            q.push_back(b);
                        }
                    }
                }
            }
            done_writer.store(true, std::sync::atomic::Ordering::Release);
        });

        let registry = Arc::clone(self);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(FLUSH_INTERVAL_MS));
                let chunk: Vec<u8> = {
                    let mut q = ring.lock().unwrap();
                    let take = q.len().min(MAX_CHUNK_BYTES);
                    q.drain(..take).collect()
                };
                if !chunk.is_empty() {
                    let _ = channel.send(PtyOutputEvent::Data(chunk));
                }
                if done_flag.load(std::sync::atomic::Ordering::Acquire)
                    && ring.lock().unwrap().is_empty()
                {
                    break;
                }
            }

            let code = child
                .wait()
                .ok()
                .map(|s| s.exit_code() as i32)
                .unwrap_or(0);
            registry.active.lock().unwrap().remove(&key);
            let _ = channel.send(PtyOutputEvent::Exit(code));
        });

        Ok(())
    }

    pub fn write_pty(&self, tab_id: &str, block_id: &str, data: &[u8]) -> AppResult<()> {
        let mut map = self.active.lock().unwrap();
        if let Some(handle) = map.get_mut(&(tab_id.to_string(), block_id.to_string())) {
            if let Some(ref mut w) = handle.pty_writer {
                w.write_all(data)?;
                w.flush()?;
            }
        }
        Ok(())
    }

    pub fn resize_pty(&self, tab_id: &str, block_id: &str, cols: u16, rows: u16) -> AppResult<()> {
        let map = self.active.lock().unwrap();
        if let Some(handle) = map.get(&(tab_id.to_string(), block_id.to_string())) {
            if let Some(ref master) = handle.pty_master {
                let _ = master.resize(PtySize {
                    rows: rows.max(2),
                    cols: cols.max(10),
                    pixel_width: 0,
                    pixel_height: 0,
                });
            }
        }
        Ok(())
    }

    pub fn stop_block(&self, tab_id: &str, block_id: &str) {
        let handle = self
            .active
            .lock()
            .unwrap()
            .remove(&(tab_id.to_string(), block_id.to_string()));
        drop(handle);
    }

    pub fn stop_tab(&self, tab_id: &str) {
        let mut map = self.active.lock().unwrap();
        let keys: Vec<(String, String)> = map
            .keys()
            .filter(|(t, _)| t == tab_id)
            .cloned()
            .collect();
        for k in keys {
            map.remove(&k);
        }
    }

    /// Throttles/unthrottles `mode=terminal` jobs on window focus changes.
    /// Never throttles `mode=gui` windows.
    pub fn set_focus_state(&self, focused: bool, cpu_rate_percent: u32) {
        let map = self.active.lock().unwrap();
        for handle in map.values() {
            if handle.mode == "terminal" {
                handle._guard.set_throttled(!focused, cpu_rate_percent);
            }
        }
    }

    pub fn shutdown_all(&self) {
        self.active.lock().unwrap().clear();
    }
}
