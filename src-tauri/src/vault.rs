use crate::db::{DbHandle, UpsertNotePayload};
use crate::error::{AppError, AppResult};
use crate::markdown::{ensure_frontmatter_id, parse_note};
use image::ImageFormat;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Cursor;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use walkdir::WalkDir;

const ECHO_TTL: Duration = Duration::from_secs(3);

#[derive(Default)]
pub struct EchoGuard {
    recent: Mutex<HashMap<String, (String, Instant)>>,
}

impl EchoGuard {
    pub fn record(&self, rel_path: &str, content: &str) {
        let hash = sha256_bytes(content.as_bytes());
        let mut map = self.recent.lock().unwrap();
        let now = Instant::now();
        map.retain(|_, (_, ts)| now.duration_since(*ts) < ECHO_TTL);
        map.insert(normalize_rel_path(rel_path), (hash, now));
    }

    pub fn is_echo(&self, rel_path: &str, content: &str) -> bool {
        let hash = sha256_bytes(content.as_bytes());
        let mut map = self.recent.lock().unwrap();
        let now = Instant::now();
        map.retain(|_, (_, ts)| now.duration_since(*ts) < ECHO_TTL);
        if let Some((prev_hash, _)) = map.get(&normalize_rel_path(rel_path)) {
            return prev_hash == &hash;
        }
        false
    }
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn normalize_rel_path(rel: &str) -> String {
    rel.replace('\\', "/").trim_start_matches('/').to_string()
}

pub fn to_rel_path(vault_root: &Path, full_path: &Path) -> AppResult<String> {
    let rel = full_path
        .strip_prefix(vault_root)
        .map_err(|_| AppError::InvalidPath(full_path.display().to_string()))?;
    Ok(normalize_rel_path(&rel.to_string_lossy()))
}

pub fn resolve_safe_vault_path(vault_root: &Path, rel_path: &str) -> AppResult<PathBuf> {
    let rel = Path::new(rel_path);
    if rel.is_absolute() {
        return Err(AppError::InvalidPath(rel_path.to_string()));
    }
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return Err(AppError::InvalidPath(rel_path.to_string()));
        }
    }
    Ok(vault_root.join(rel))
}

/// Atomically writes bytes using `.tmp` + rename with short Windows retry/backoff.
pub fn atomic_write(target: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.tmp.{}",
        target
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file"),
        Uuid::now_v7()
    );
    let tmp_path = target.with_file_name(tmp_name);
    std::fs::write(&tmp_path, bytes)?;

    let mut last_err = None;
    for attempt in 0..5 {
        match std::fs::rename(&tmp_path, target) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                std::thread::sleep(Duration::from_millis(15 * (attempt + 1)));
            }
        }
    }
    let _ = std::fs::remove_file(&tmp_path);
    Err(AppError::Io(last_err.unwrap()))
}

pub fn init_vault_dirs(vault_root: &Path) -> AppResult<()> {
    // Check before creating `.system/` whether this directory is already an existing vault
    let is_existing_vault = vault_root.join(".system").exists()
        || std::fs::read_dir(vault_root)
            .map(|mut it| it.next().is_some())
            .unwrap_or(false);

    std::fs::create_dir_all(vault_root.join(".system/local"))?;
    std::fs::create_dir_all(vault_root.join(".system/aux"))?;
    std::fs::create_dir_all(vault_root.join(".system/srs"))?;
    std::fs::create_dir_all(vault_root.join(".system/trash"))?;

    let config_path = vault_root.join(".system/config.toml");
    if !config_path.exists() {
        let default_config = r#"# Atenas Vault Configuration
[languages.cpp]
compile_cmd = "g++ -O2 -Wall {file} -o {bin}"
run_cmd = "{bin}"
default_mode = "terminal"
timeout_sec = 30

[languages.python]
run_cmd = "python -u {file}"
default_mode = "terminal"
timeout_sec = 60

[languages.lean]
run_cmd = "lean {file}"
default_mode = "terminal"
timeout_sec = 60

[supervisor]
background_throttle_delay_sec = 15
background_cpu_rate_percent = 15
max_concurrent_processes = 6
"#;
        atomic_write(&config_path, default_config.as_bytes())?;
    }

    // Only seed 00-Inbox/welcome.md in a brand-new, completely empty directory
    if !is_existing_vault {
        let inbox = vault_root.join("00-Inbox");
        std::fs::create_dir_all(&inbox)?;
        let welcome_id = Uuid::now_v7().to_string();
        let welcome = format!(
            "---\nid: {welcome_id}\ntags:\n  - meta/welcome\n---\n\n# Welcome to Atenas\n\nYour local-first Zettelkasten, code, and spaced-repetition workspace.\n\n- Inline math: $\\nabla f(x^*) = \\lambda \\nabla g(x^*)$\n- Try pasting an image (`Ctrl+V`) or linking to [[New Idea]].\n"
        );
        atomic_write(&inbox.join("welcome.md"), welcome.as_bytes())?;
    }

    Ok(())
}

pub fn file_mtime_secs(path: &Path) -> i64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Indexes a single markdown file, ensuring it has a unique UUIDv7 and updating SQLite.
pub async fn index_single_file(
    vault_root: &Path,
    full_path: &Path,
    db: &DbHandle,
    echo_guard: &EchoGuard,
    seen_ids: &mut HashMap<String, String>,
) -> AppResult<String> {
    let rel_path = to_rel_path(vault_root, full_path)?;
    let raw = std::fs::read_to_string(full_path)?;
    let preliminary = parse_note(&rel_path, &raw, "temp");

    let mut final_raw = raw;
    let is_duplicate = match preliminary.note_id.as_ref() {
        Some(existing_id) => seen_ids
            .get(existing_id)
            .is_some_and(|prev_path| prev_path != &rel_path),
        None => false,
    };

    let (note_id, changed_id) = if is_duplicate {
        let old_id = preliminary.note_id.clone().unwrap();
        let new_id = ensure_hierarchical_note_id(vault_root, &rel_path, None)?;
        clone_aux_dir(vault_root, &old_id, &new_id)?;
        (new_id, true)
    } else {
        let target_id = ensure_hierarchical_note_id(
            vault_root,
            &rel_path,
            preliminary.note_id.as_deref(),
        )?;
        let changed = preliminary.note_id.as_deref() != Some(target_id.as_str());
        if changed {
            if let Some(ref old_id) = preliminary.note_id {
                move_aux_dir(vault_root, old_id, &target_id)?;
            }
        }
        (target_id, changed)
    };

    if changed_id {
        final_raw = ensure_frontmatter_id(&final_raw, &note_id);
        echo_guard.record(&rel_path, &final_raw);
        atomic_write(full_path, final_raw.as_bytes())?;
    }

    seen_ids.insert(note_id.clone(), rel_path.clone());
    let parsed = parse_note(&rel_path, &final_raw, &note_id);
    let mtime = file_mtime_secs(full_path);

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel_path,
        mtime,
        parsed,
    })
    .await?;

    Ok(note_id)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FolderIdRegistry {
    #[serde(default)]
    pub next_folder_hex: u64,
    #[serde(default)]
    pub next_note_hex: u64,
    #[serde(default)]
    pub folders: HashMap<String, String>,
}

pub fn load_folder_id_registry(vault_root: &Path) -> AppResult<FolderIdRegistry> {
    let path = vault_root.join(".system/folder_ids.json");
    if !path.exists() {
        return Ok(FolderIdRegistry::default());
    }
    let raw = std::fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

pub fn save_folder_id_registry(vault_root: &Path, reg: &FolderIdRegistry) -> AppResult<()> {
    let path = vault_root.join(".system/folder_ids.json");
    let json = serde_json::to_string_pretty(reg)
        .map_err(|e| AppError::Runner(format!("Failed to serialize folder_ids.json: {e}")))?;
    atomic_write(&path, json.as_bytes())
}

/// Ensures every folder segment in `folder_rel` has a short unique incremental hex ID,
/// returning the ordered list of folder hex IDs `[folder0, folder1, ...]`.
pub fn ensure_folder_hex_chain(
    vault_root: &Path,
    folder_rel: &str,
) -> AppResult<Vec<String>> {
    let clean = normalize_rel_path(folder_rel)
        .trim_matches('/')
        .to_string();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    let mut reg = load_folder_id_registry(vault_root)?;
    let mut changed = false;
    let mut chain = Vec::new();
    let mut accum = String::new();

    for part in clean.split('/').filter(|p| !p.is_empty()) {
        if !accum.is_empty() {
            accum.push('/');
        }
        accum.push_str(part);
        let fid = if let Some(existing) = reg.folders.get(&accum) {
            existing.clone()
        } else {
            let mut candidate = format!("{:x}", reg.next_folder_hex);
            while reg.folders.values().any(|v| v == &candidate) {
                reg.next_folder_hex += 1;
                candidate = format!("{:x}", reg.next_folder_hex);
            }
            reg.next_folder_hex += 1;
            reg.folders.insert(accum.clone(), candidate.clone());
            changed = true;
            candidate
        };
        chain.push(fid);
    }

    if changed {
        save_folder_id_registry(vault_root, &reg)?;
    }
    Ok(chain)
}

/// Computes `folder0_folder1_..._note_id` using incremental hex codes for folders and notes.
pub fn ensure_hierarchical_note_id(
    vault_root: &Path,
    note_rel_path: &str,
    existing_id: Option<&str>,
) -> AppResult<String> {
    let rel = normalize_rel_path(note_rel_path);
    let folder_rel = Path::new(&rel)
        .parent()
        .map(|p| normalize_rel_path(&p.to_string_lossy()))
        .unwrap_or_default();

    let chain = ensure_folder_hex_chain(vault_root, &folder_rel)?;
    let mut reg = load_folder_id_registry(vault_root)?;

    // Determine leaf hex code: preserve existing leaf if valid hex, else allocate next incremental hex
    let leaf = existing_id
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .and_then(|s| s.rsplit('_').next())
        .filter(|seg| !seg.is_empty() && seg.len() <= 8 && seg.chars().all(|c| c.is_ascii_hexdigit()))
        .map(|s| s.to_lowercase());

    let note_hex = match leaf {
        Some(h) => h,
        None => {
            let code = format!("{:x}", reg.next_note_hex);
            reg.next_note_hex += 1;
            save_folder_id_registry(vault_root, &reg)?;
            code
        }
    };

    if chain.is_empty() {
        Ok(note_hex)
    } else {
        Ok(format!("{}_{}", chain.join("_"), note_hex))
    }
}

pub fn rename_folder_in_registry(
    vault_root: &Path,
    old_folder_rel: &str,
    new_folder_rel: &str,
) -> AppResult<()> {
    let old_clean = normalize_rel_path(old_folder_rel).trim_matches('/').to_string();
    let new_clean = normalize_rel_path(new_folder_rel).trim_matches('/').to_string();
    let mut reg = load_folder_id_registry(vault_root)?;
    let mut updated = HashMap::new();
    for (k, v) in reg.folders.drain() {
        if k == old_clean {
            updated.insert(new_clean.clone(), v);
        } else if let Some(rest) = k.strip_prefix(&format!("{old_clean}/")) {
            updated.insert(format!("{new_clean}/{rest}"), v);
        } else {
            updated.insert(k, v);
        }
    }
    reg.folders = updated;
    save_folder_id_registry(vault_root, &reg)
}

pub fn remove_folder_from_registry(vault_root: &Path, folder_rel: &str) -> AppResult<()> {
    let clean = normalize_rel_path(folder_rel).trim_matches('/').to_string();
    let mut reg = load_folder_id_registry(vault_root)?;
    reg.folders
        .retain(|k, _| k != &clean && !k.starts_with(&format!("{clean}/")));
    save_folder_id_registry(vault_root, &reg)
}

pub fn move_aux_dir(vault_root: &Path, from_id: &str, to_id: &str) -> AppResult<()> {
    if from_id == to_id {
        return Ok(());
    }
    let src = vault_root.join(".system/aux").join(from_id);
    if !src.exists() {
        return Ok(());
    }
    let dst = vault_root.join(".system/aux").join(to_id);
    if dst.exists() {
        clone_aux_dir(vault_root, from_id, to_id)?;
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::rename(&src, &dst).is_err() {
        clone_aux_dir(vault_root, from_id, to_id)?;
    }
    Ok(())
}

pub async fn scan_and_index_vault(
    vault_root: &Path,
    db: &DbHandle,
    echo_guard: &EchoGuard,
) -> AppResult<usize> {
    db.reset_derived_index().await?;
    let mut seen_ids = HashMap::new();
    let mut count = 0;

    for entry in WalkDir::new(vault_root)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".system" && name != ".git" && name != "node_modules"
        })
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_file()
            && entry.path().extension().and_then(|s| s.to_str()) == Some("md")
        {
            index_single_file(vault_root, entry.path(), db, echo_guard, &mut seen_ids).await?;
            count += 1;
        }
    }

    Ok(count)
}

fn clone_aux_dir(vault_root: &Path, from_id: &str, to_id: &str) -> AppResult<()> {
    let src = vault_root.join(".system/aux").join(from_id);
    if !src.exists() {
        return Ok(());
    }
    let dst = vault_root.join(".system/aux").join(to_id);
    for entry in WalkDir::new(&src).into_iter().filter_map(|e| e.ok()) {
        let rel = entry.path().strip_prefix(&src).unwrap();
        let target = dst.join(rel);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            if let Some(p) = target.parent() {
                std::fs::create_dir_all(p)?;
            }
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Moves unreferenced aux files into `.system/trash/` so Ctrl+Z undo remains recoverable.
pub fn gc_unreferenced_aux(
    vault_root: &Path,
    note_id: &str,
    referenced_rel_paths: &[String],
) -> AppResult<()> {
    let aux_dir = vault_root.join(".system/aux").join(note_id);
    if !aux_dir.exists() {
        return Ok(());
    }
    let keep: HashSet<String> = referenced_rel_paths
        .iter()
        .map(|s| normalize_rel_path(s))
        .collect();

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    for entry in WalkDir::new(&aux_dir).into_iter().filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() {
            continue;
        }
        let rel = normalize_rel_path(&entry.path().strip_prefix(&aux_dir).unwrap().to_string_lossy());
        if rel == "cards.json" || keep.contains(&rel) {
            continue;
        }
        let trash_target = vault_root
            .join(".system/trash")
            .join(format!("{note_id}_{ts}"))
            .join(&rel);
        if let Some(parent) = trash_target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let _ = std::fs::rename(entry.path(), &trash_target);
    }
    Ok(())
}

/// Decodes an uploaded/pasted image, converts it to WebP in `.system/aux/<note_id>/assets/`,
/// and returns its relative aux path (`assets/img_<id>.webp`).
pub fn save_pasted_image(vault_root: &Path, note_id: &str, bytes: &[u8]) -> AppResult<String> {
    let img = image::load_from_memory(bytes)?;
    let mut webp_buf = Cursor::new(Vec::new());
    img.write_to(&mut webp_buf, ImageFormat::WebP)?;

    let short_id = &Uuid::now_v7().simple().to_string()[..12];
    let rel_asset = format!("assets/img_{short_id}.webp");
    let target = vault_root.join(".system/aux").join(note_id).join(&rel_asset);
    atomic_write(&target, webp_buf.get_ref())?;
    Ok(rel_asset)
}
