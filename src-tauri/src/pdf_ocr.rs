use crate::config::PdfConfig;
use crate::error::{AppError, AppResult};
use crate::pdf::{PdfActorHandle, PdfTextSpan};
use crate::srs::now_unix_secs;
use crate::vault::{atomic_write, normalize_rel_path, sha256_bytes};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{watch, Mutex};

const OCR_WORKER_PY: &str = include_str!("../resources/ocr_worker.py");

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOcrManifest {
    pub file_path: String,
    pub engine: String, // "paddleocr" | "marker"
    pub status: String, // "running" | "completed" | "partial" | "error"
    pub page_count: u16,
    pub pages_completed: u16,
    pub markdown_path: Option<String>,
    pub error: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOcrProgressEvent {
    pub file_path: String,
    pub engine: String,
    pub page: u16,
    pub total: u16,
    pub percent: f32,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOcrCompleteEvent {
    pub file_path: String,
    pub engine: String,
    pub page_count: u16,
    pub markdown_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOcrErrorEvent {
    pub file_path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfOcrEnvStatus {
    pub python_executable: String,
    pub python_version: Option<String>,
    pub paddleocr_available: bool,
    pub marker_available: bool,
    pub error: Option<String>,
}

pub fn ocr_cache_dir(vault_root: &Path, pdf_rel: &str) -> PathBuf {
    let hash = &sha256_bytes(normalize_rel_path(pdf_rel).as_bytes())[..16];
    vault_root.join(".system/pdf_ocr").join(hash)
}

pub fn ocr_manifest_path(vault_root: &Path, pdf_rel: &str) -> PathBuf {
    ocr_cache_dir(vault_root, pdf_rel).join("manifest.json")
}

pub fn ocr_page_spans_path(vault_root: &Path, pdf_rel: &str, page_1based: u16) -> PathBuf {
    ocr_cache_dir(vault_root, pdf_rel)
        .join("pages")
        .join(format!("{page_1based}.json"))
}

pub fn read_ocr_manifest(vault_root: &Path, pdf_rel: &str) -> Option<PdfOcrManifest> {
    let path = ocr_manifest_path(vault_root, pdf_rel);
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn write_ocr_manifest(vault_root: &Path, pdf_rel: &str, manifest: &PdfOcrManifest) -> AppResult<()> {
    let path = ocr_manifest_path(vault_root, pdf_rel);
    let json = serde_json::to_string_pretty(manifest)
        .map_err(|e| AppError::Runner(format!("Failed to serialize OCR manifest: {e}")))?;
    atomic_write(&path, json.as_bytes())
}

pub fn read_ocr_page_spans(
    vault_root: &Path,
    pdf_rel: &str,
    page_1based: u16,
) -> Option<Vec<PdfTextSpan>> {
    let path = ocr_page_spans_path(vault_root, pdf_rel, page_1based);
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn ensure_worker_script(vault_root: &Path) -> AppResult<PathBuf> {
    let script_path = vault_root.join(".system/pdf_ocr/ocr_worker.py");
    atomic_write(&script_path, OCR_WORKER_PY.as_bytes())?;
    Ok(script_path)
}

fn configure_no_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        // CREATE_NO_WINDOW = 0x08000000
        cmd.creation_flags(0x0800_0000);
    }
    let _ = cmd;
}

pub async fn resolve_python_executable(configured: &str) -> AppResult<String> {
    let trimmed = configured.trim();
    if !trimmed.is_empty() {
        if Path::new(trimmed).exists() || which_probe(trimmed).await {
            return Ok(trimmed.to_string());
        }
        return Err(AppError::Runner(format!(
            "Configured Python executable not found: {trimmed}"
        )));
    }

    #[cfg(target_os = "windows")]
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let venv_py = PathBuf::from(local_app_data)
            .join("Atenas")
            .join("ocr-venv")
            .join("Scripts")
            .join("python.exe");
        if venv_py.is_file() {
            return Ok(venv_py.to_string_lossy().to_string());
        }
    }

    for candidate in ["python", "python3", "py"] {
        if which_probe(candidate).await {
            return Ok(candidate.to_string());
        }
    }

    Err(AppError::Runner(
        "No Python executable found. Set Python Path in Settings → PDF & OCR.".to_string(),
    ))
}

async fn which_probe(bin: &str) -> bool {
    let mut cmd = Command::new(bin);
    cmd.arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    configure_no_window(&mut cmd);
    matches!(cmd.status().await, Ok(s) if s.success())
}

pub async fn check_ocr_environment(vault_root: &Path, cfg: &PdfConfig) -> PdfOcrEnvStatus {
    let python_exe = match resolve_python_executable(&cfg.python_path).await {
        Ok(p) => p,
        Err(e) => {
            return PdfOcrEnvStatus {
                python_executable: cfg.python_path.clone(),
                python_version: None,
                paddleocr_available: false,
                marker_available: false,
                error: Some(e.to_string()),
            };
        }
    };

    let worker_path = match ensure_worker_script(vault_root) {
        Ok(p) => p,
        Err(e) => {
            return PdfOcrEnvStatus {
                python_executable: python_exe,
                python_version: None,
                paddleocr_available: false,
                marker_available: false,
                error: Some(e.to_string()),
            };
        }
    };

    let mut cmd = Command::new(&python_exe);
    cmd.arg(&worker_path)
        .arg("check")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_no_window(&mut cmd);

    match cmd.output().await {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
                PdfOcrEnvStatus {
                    python_executable: v["python_executable"]
                        .as_str()
                        .unwrap_or(&python_exe)
                        .to_string(),
                    python_version: v["python_version"].as_str().map(|s| s.to_string()),
                    paddleocr_available: v["paddleocr"].as_bool().unwrap_or(false),
                    marker_available: v["marker"].as_bool().unwrap_or(false),
                    error: None,
                }
            } else {
                PdfOcrEnvStatus {
                    python_executable: python_exe,
                    python_version: None,
                    paddleocr_available: false,
                    marker_available: false,
                    error: Some(format!("Unexpected check output: {stdout}")),
                }
            }
        }
        Ok(out) => PdfOcrEnvStatus {
            python_executable: python_exe,
            python_version: None,
            paddleocr_available: false,
            marker_available: false,
            error: Some(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        },
        Err(e) => PdfOcrEnvStatus {
            python_executable: python_exe,
            python_version: None,
            paddleocr_available: false,
            marker_available: false,
            error: Some(format!("Failed to launch Python: {e}")),
        },
    }
}

struct OcrJobHandle {
    cancel_tx: watch::Sender<bool>,
}

#[derive(Clone, Default)]
pub struct OcrJobManager {
    jobs: Arc<Mutex<HashMap<String, OcrJobHandle>>>,
}

impl OcrJobManager {
    pub async fn cancel(&self, pdf_rel: &str) -> AppResult<()> {
        let key = normalize_rel_path(pdf_rel);
        let guard = self.jobs.lock().await;
        if let Some(handle) = guard.get(&key) {
            let _ = handle.cancel_tx.send(true);
            Ok(())
        } else {
            Err(AppError::Runner("No active OCR job for this PDF".into()))
        }
    }

    pub async fn is_running(&self, pdf_rel: &str) -> bool {
        let key = normalize_rel_path(pdf_rel);
        self.jobs.lock().await.contains_key(&key)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn start_job(
        &self,
        app: AppHandle,
        vault_root: PathBuf,
        pdf_actor: PdfActorHandle,
        pdf_rel: String,
        abs_pdf: PathBuf,
        pdf_cfg: PdfConfig,
        engine: String,
        force: bool,
    ) -> AppResult<PdfOcrManifest> {
        let key = normalize_rel_path(&pdf_rel);
        {
            let guard = self.jobs.lock().await;
            if guard.contains_key(&key) {
                return Err(AppError::Runner("OCR is already running for this PDF".into()));
            }
        }

        let custom_lib = if pdf_cfg.pdfium_lib_path.trim().is_empty() {
            None
        } else {
            Some(pdf_cfg.pdfium_lib_path.clone())
        };

        let doc_info = pdf_actor
            .get_info(abs_pdf.clone(), key.clone(), custom_lib.clone())
            .await?;
        let total_pages = doc_info.page_count.max(1);

        let python_exe = resolve_python_executable(&pdf_cfg.python_path).await?;
        let worker_path = ensure_worker_script(&vault_root)?;
        let cache_dir = ocr_cache_dir(&vault_root, &key);
        std::fs::create_dir_all(&cache_dir)?;

        let mut manifest = PdfOcrManifest {
            file_path: key.clone(),
            engine: engine.clone(),
            status: "running".to_string(),
            page_count: total_pages,
            pages_completed: 0,
            markdown_path: None,
            error: None,
            updated_at: now_unix_secs(),
        };
        write_ocr_manifest(&vault_root, &key, &manifest)?;
        let initial_manifest = manifest.clone();

        let (cancel_tx, mut cancel_rx) = watch::channel(false);
        {
            let mut guard = self.jobs.lock().await;
            guard.insert(key.clone(), OcrJobHandle { cancel_tx });
        }

        let jobs_map = Arc::clone(&self.jobs);
        let key_for_task = key.clone();

        tokio::spawn(async move {
            let tmp_pages_dir = cache_dir.join("tmp_pages");

            let run_res: AppResult<PdfOcrManifest> = async {
                if engine == "paddleocr" {
                    std::fs::create_dir_all(&tmp_pages_dir)?;
                    for page in 1..=total_pages {
                        if *cancel_rx.borrow() {
                            return Err(AppError::Runner("Cancelled".into()));
                        }
                        let span_path = ocr_page_spans_path(&vault_root, &key_for_task, page);
                        if span_path.exists() && !force {
                            continue;
                        }
                        let _ = app.emit(
                            "pdf-ocr-progress",
                            PdfOcrProgressEvent {
                                file_path: key_for_task.clone(),
                                engine: engine.clone(),
                                page,
                                total: total_pages,
                                percent: ((page as f32 / total_pages as f32) * 30.0).round(),
                                message: format!("Rendering page {page}/{total_pages} for OCR..."),
                            },
                        );
                        let png_bytes = pdf_actor
                            .render_page_png(
                                abs_pdf.clone(),
                                page.saturating_sub(1),
                                1600,
                                0,
                                custom_lib.clone(),
                            )
                            .await?;
                        let png_path = tmp_pages_dir.join(format!("page_{page:04}.png"));
                        atomic_write(&png_path, &png_bytes)?;
                    }
                }

                let mut cmd = Command::new(&python_exe);
                cmd.arg("-u").arg(&worker_path);
                if engine == "marker" {
                    cmd.arg("marker")
                        .arg("--pdf")
                        .arg(&abs_pdf)
                        .arg("--out-dir")
                        .arg(&cache_dir)
                        .arg("--total-pages")
                        .arg(total_pages.to_string());
                    if pdf_cfg.ocr_use_gpu {
                        cmd.arg("--gpu");
                    }
                } else {
                    cmd.arg("paddleocr")
                        .arg("--pages-dir")
                        .arg(&tmp_pages_dir)
                        .arg("--out-dir")
                        .arg(&cache_dir)
                        .arg("--lang")
                        .arg(if pdf_cfg.ocr_lang.trim().is_empty() {
                            "en"
                        } else {
                            pdf_cfg.ocr_lang.trim()
                        });
                    if pdf_cfg.ocr_use_gpu {
                        cmd.arg("--gpu");
                    }
                    if force {
                        cmd.arg("--force");
                    }
                }

                if !pdf_cfg.ocr_models_dir.trim().is_empty() {
                    cmd.env("HF_HOME", pdf_cfg.ocr_models_dir.trim())
                        .env("TORCH_HOME", pdf_cfg.ocr_models_dir.trim())
                        .env("PADDLE_HOME", pdf_cfg.ocr_models_dir.trim());
                }

                cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
                configure_no_window(&mut cmd);

                let mut child = cmd
                    .spawn()
                    .map_err(|e| AppError::Runner(format!("Failed to start OCR worker: {e}")))?;

                let stdout = child
                    .stdout
                    .take()
                    .ok_or_else(|| AppError::Runner("Missing OCR worker stdout".into()))?;
                let stderr = child
                    .stderr
                    .take()
                    .ok_or_else(|| AppError::Runner("Missing OCR worker stderr".into()))?;

                let stderr_task = tokio::spawn(async move {
                    let mut buf = String::new();
                    let mut lines = BufReader::new(stderr).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        if buf.len() < 4096 {
                            buf.push_str(&line);
                            buf.push('\n');
                        }
                    }
                    buf
                });

                let mut lines = BufReader::new(stdout).lines();
                let mut worker_err: Option<String> = None;

                loop {
                    tokio::select! {
                        _ = cancel_rx.changed() => {
                            if *cancel_rx.borrow() {
                                let _ = child.kill().await;
                                return Err(AppError::Runner("Cancelled".into()));
                            }
                        }
                        line_res = lines.next_line() => {
                            match line_res {
                                Ok(Some(line)) => {
                                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                                        match v["type"].as_str() {
                                            Some("progress") => {
                                                let page = v["page"].as_u64().unwrap_or(0) as u16;
                                                let total = v["total"].as_u64().unwrap_or(total_pages as u64).max(1) as u16;
                                                let msg = v["message"].as_str().unwrap_or("Running OCR...").to_string();
                                                let base_pct = if engine == "paddleocr" {
                                                    30.0 + (page as f32 / total as f32) * 70.0
                                                } else {
                                                    (page as f32 / total as f32) * 100.0
                                                };
                                                manifest.pages_completed = manifest.pages_completed.max(page);
                                                manifest.updated_at = now_unix_secs();
                                                let _ = write_ocr_manifest(&vault_root, &key_for_task, &manifest);
                                                let _ = app.emit("pdf-ocr-progress", PdfOcrProgressEvent {
                                                    file_path: key_for_task.clone(),
                                                    engine: engine.clone(),
                                                    page,
                                                    total,
                                                    percent: base_pct.min(99.0).round(),
                                                    message: msg,
                                                });
                                            }
                                            Some("done") => {
                                                let completed = v["pages_completed"].as_u64().unwrap_or(total_pages as u64) as u16;
                                                manifest.pages_completed = completed;
                                                manifest.markdown_path = v["markdown_path"].as_str().map(|s| s.to_string());
                                            }
                                            Some("error") => {
                                                worker_err = v["message"].as_str().map(|s| s.to_string());
                                            }
                                            _ => {}
                                        }
                                    }
                                }
                                Ok(None) => break,
                                Err(e) => {
                                    worker_err = Some(format!("Read error: {e}"));
                                    break;
                                }
                            }
                        }
                    }
                }

                let status = child
                    .wait()
                    .await
                    .map_err(|e| AppError::Runner(format!("OCR process wait error: {e}")))?;
                let stderr_text = stderr_task.await.unwrap_or_default();

                if let Some(err) = worker_err {
                    return Err(AppError::Runner(err));
                }
                if !status.success() {
                    let detail = if stderr_text.trim().is_empty() {
                        format!("OCR worker exited with status {status}")
                    } else {
                        stderr_text.trim().to_string()
                    };
                    return Err(AppError::Runner(detail));
                }

                manifest.status = "completed".to_string();
                manifest.updated_at = now_unix_secs();
                write_ocr_manifest(&vault_root, &key_for_task, &manifest)?;
                Ok(manifest.clone())
            }
            .await;

            let _ = std::fs::remove_dir_all(&tmp_pages_dir);
            jobs_map.lock().await.remove(&key_for_task);

            match run_res {
                Ok(done_manifest) => {
                    let _ = app.emit(
                        "pdf-ocr-complete",
                        PdfOcrCompleteEvent {
                            file_path: key_for_task,
                            engine: done_manifest.engine,
                            page_count: done_manifest.page_count,
                            markdown_path: done_manifest.markdown_path,
                        },
                    );
                }
                Err(err) => {
                    let msg = err.to_string();
                    let is_cancel = msg.contains("Cancelled");
                    let mut failed_manifest = read_ocr_manifest(&vault_root, &key_for_task).unwrap_or(manifest);
                    failed_manifest.status = if is_cancel && failed_manifest.pages_completed > 0 {
                        "partial".to_string()
                    } else if is_cancel {
                        "cancelled".to_string()
                    } else {
                        "error".to_string()
                    };
                    failed_manifest.error = if is_cancel { None } else { Some(msg.clone()) };
                    failed_manifest.updated_at = now_unix_secs();
                    let _ = write_ocr_manifest(&vault_root, &key_for_task, &failed_manifest);

                    let _ = app.emit(
                        "pdf-ocr-error",
                        PdfOcrErrorEvent {
                            file_path: key_for_task,
                            error: msg,
                        },
                    );
                }
            }
        });

        Ok(initial_manifest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ocr_cache_dir_is_deterministic_and_uses_hash16() {
        let root = PathBuf::from("/tmp/atenas_test_vault");
        let a = ocr_cache_dir(&root, "books\\math\\Linear Algebra.pdf");
        let b = ocr_cache_dir(&root, "books/math/Linear Algebra.pdf");
        assert_eq!(a, b);
        let name = a.file_name().unwrap().to_string_lossy();
        assert_eq!(name.len(), 16);
    }

    #[test]
    fn ocr_manifest_and_spans_roundtrip() {
        let dir = std::env::temp_dir().join(format!("atenas_ocr_test_{}", now_unix_secs()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let manifest = PdfOcrManifest {
            file_path: "scan.pdf".to_string(),
            engine: "paddleocr".to_string(),
            status: "completed".to_string(),
            page_count: 2,
            pages_completed: 2,
            markdown_path: Some("ocr_output.md".to_string()),
            error: None,
            updated_at: 12345,
        };
        write_ocr_manifest(&dir, "scan.pdf", &manifest).unwrap();
        let loaded = read_ocr_manifest(&dir, "scan.pdf").unwrap();
        assert_eq!(loaded.engine, "paddleocr");
        assert_eq!(loaded.pages_completed, 2);

        let spans = vec![PdfTextSpan {
            text: "Hello OCR".to_string(),
            rect: [0.1, 0.2, 0.5, 0.25],
        }];
        let span_path = ocr_page_spans_path(&dir, "scan.pdf", 1);
        atomic_write(&span_path, serde_json::to_string(&spans).unwrap().as_bytes()).unwrap();
        let read_spans = read_ocr_page_spans(&dir, "scan.pdf", 1).unwrap();
        assert_eq!(read_spans.len(), 1);
        assert_eq!(read_spans[0].text, "Hello OCR");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
