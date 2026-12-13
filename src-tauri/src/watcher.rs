use crate::db::DbHandle;
use crate::error::AppResult;
use crate::vault::{index_single_file, to_rel_path, EchoGuard};
use notify::RecursiveMode;
use notify_debouncer_mini::{new_debouncer, DebouncedEventKind, Debouncer};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
pub struct NoteUpdatedEvent {
    pub file_path: String,
    pub note_id: String,
}

pub struct WatcherGuard {
    _debouncer: Debouncer<notify::RecommendedWatcher>,
}

fn is_ignored_path(vault_root: &Path, path: &Path) -> bool {
    if let Ok(rel) = path.strip_prefix(vault_root) {
        for comp in rel.components() {
            let s = comp.as_os_str().to_string_lossy();
            if s == ".system" || s == ".git" || s == "node_modules" {
                return true;
            }
        }
    }
    false
}

pub fn start_vault_watcher(
    app: AppHandle,
    vault_root: PathBuf,
    db: DbHandle,
    echo_guard: Arc<EchoGuard>,
) -> AppResult<WatcherGuard> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();

    let mut debouncer = new_debouncer(
        Duration::from_millis(250),
        move |res: Result<Vec<notify_debouncer_mini::DebouncedEvent>, notify::Error>| {
            if let Ok(events) = res {
                let paths: Vec<PathBuf> = events
                    .into_iter()
                    .filter(|e| matches!(e.kind, DebouncedEventKind::Any))
                    .map(|e| e.path)
                    .collect();
                if !paths.is_empty() {
                    let _ = tx.send(paths);
                }
            }
        },
    )
    .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;

    debouncer
        .watcher()
        .watch(&vault_root, RecursiveMode::Recursive)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;

    let root_clone = vault_root.clone();
    tauri::async_runtime::spawn(async move {
        let mut seen_ids = HashMap::new();
        while let Some(paths) = rx.recv().await {
            let mut any_change = false;
            for path in paths {
                if is_ignored_path(&root_clone, &path) {
                    continue;
                }
                if path.extension().and_then(|s| s.to_str()) != Some("md") {
                    continue;
                }
                let Ok(rel_path) = to_rel_path(&root_clone, &path) else {
                    continue;
                };

                if !path.exists() {
                    if db.delete_note(rel_path).await.is_ok() {
                        any_change = true;
                    }
                    continue;
                }

                let Ok(content) = std::fs::read_to_string(&path) else {
                    continue;
                };
                if echo_guard.is_echo(&rel_path, &content) {
                    continue;
                }

                if let Ok(note_id) =
                    index_single_file(&root_clone, &path, &db, &echo_guard, &mut seen_ids).await
                {
                    any_change = true;
                    let _ = app.emit(
                        "vault:note-updated",
                        NoteUpdatedEvent {
                            file_path: rel_path,
                            note_id,
                        },
                    );
                }
            }
            if any_change {
                let _ = app.emit("vault:changed", ());
            }
        }
    });

    Ok(WatcherGuard {
        _debouncer: debouncer,
    })
}
