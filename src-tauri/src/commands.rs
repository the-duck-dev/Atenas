use crate::ai;
use crate::config::{AiConfig, FsrsConfig, PdfConfig, VaultConfig};
use crate::db::{
    CardRecord, DbHandle, DueCardView, GraphData, NoteLinks, NoteSummary, RevlogRecord, SearchHit,
    SrsStats, TagCount, UpsertNotePayload,
};
use crate::error::{AppError, AppResult};
use crate::fsrs::{preview_intervals_secs, schedule_review, FsrsState};
use crate::markdown::{
    ensure_frontmatter_id, parse_note, split_frontmatter, split_header_and_sync_body,
    update_frontmatter_cover, update_frontmatter_icon, update_frontmatter_key,
    update_frontmatter_parent, update_frontmatter_tags,
};
use crate::pdf::{PdfActorHandle, PdfDocInfo, PdfTextSpan};
use crate::pdf_ocr::{
    check_ocr_environment, ocr_cache_dir, read_ocr_manifest, read_ocr_page_spans, OcrJobManager,
    PdfOcrEnvStatus, PdfOcrManifest,
};
use crate::runner::{ProcessRegistry, PtyOutputEvent};
use crate::srs::{
    append_revlog_jsonl, load_note_cards_file, now_unix_secs, replay_srs_into_db,
    save_note_cards_file, CardGroupFile, CardItemFile,
};
use crate::vault::{
    atomic_write, ensure_folder_hex_chain, ensure_hierarchical_note_id, file_mtime_secs,
    init_vault_dirs, move_aux_dir, normalize_rel_path, remove_folder_from_registry,
    rename_folder_in_registry, resolve_safe_vault_path, save_pasted_image, scan_and_index_vault,
    sha256_bytes, to_rel_path, EchoGuard,
};
use crate::watcher::{start_vault_watcher, WatcherGuard};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
use uuid::Uuid;
use walkdir::WalkDir;

pub struct VaultSession {
    pub vault_root: PathBuf,
    pub db: DbHandle,
    pub echo_guard: Arc<EchoGuard>,
    _watcher: WatcherGuard,
}

#[derive(Default)]
pub struct AppState {
    pub session: Mutex<Option<VaultSession>>,
    pub registry: Arc<ProcessRegistry>,
    pub pdf: PdfActorHandle,
    pub pdf_ocr: OcrJobManager,
}

#[derive(Debug, Serialize)]
pub struct OpenVaultResult {
    pub vault_path: String,
    pub indexed_count: usize,
}

#[derive(Debug, Serialize)]
pub struct NoteDocument {
    pub note_id: String,
    pub parent_note_id: Option<String>,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub sync_group: Option<String>,
    pub sync_primary: bool,
    pub file_path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub content: String,
}

#[derive(Debug, Serialize)]
pub struct SaveNoteResult {
    pub note_id: String,
    pub title: String,
}

#[derive(Debug, Serialize)]
pub struct PastedImageResult {
    pub rel_aux_path: String,
    pub abs_path: String,
}

fn last_vault_record_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .or_else(|_| app.path().app_data_dir())
        .ok()
        .map(|d| d.join("last_vault.txt"))
}

#[tauri::command]
pub async fn get_default_vault_path(app: AppHandle) -> AppResult<String> {
    if let Some(record_path) = last_vault_record_path(&app) {
        if let Ok(saved) = std::fs::read_to_string(&record_path) {
            let trimmed = saved.trim();
            if !trimmed.is_empty() && Path::new(trimmed).exists() {
                return Ok(trimmed.to_string());
            }
        }
    }
    let base = app
        .path()
        .document_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| AppError::InvalidPath(e.to_string()))?;
    Ok(base.join("AtenasVault").to_string_lossy().to_string())
}

#[tauri::command]
pub async fn open_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    vault_path: String,
) -> AppResult<OpenVaultResult> {
    let root = PathBuf::from(&vault_path);
    init_vault_dirs(&root)?;

    let db = DbHandle::open(&root.join(".system/local/index.db"))?;
    let echo_guard = Arc::new(EchoGuard::default());
    let indexed_count = scan_and_index_vault(&root, &db, &echo_guard).await?;
    let cfg = VaultConfig::load(&root)?;
    let _ = replay_srs_into_db(&root, &db, &cfg.fsrs).await?;
    let watcher = start_vault_watcher(app.clone(), root.clone(), db.clone(), echo_guard.clone())?;

    if let Some(record_path) = last_vault_record_path(&app) {
        let _ = atomic_write(&record_path, vault_path.as_bytes());
    }

    let mut guard = state.session.lock().await;
    *guard = Some(VaultSession {
        vault_root: root,
        db,
        echo_guard,
        _watcher: watcher,
    });

    Ok(OpenVaultResult {
        vault_path,
        indexed_count,
    })
}

#[tauri::command]
pub async fn list_notes(
    state: State<'_, AppState>,
    tag_prefix: Option<String>,
) -> AppResult<Vec<NoteSummary>> {
    let db = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.db.clone()
    };
    db.list_notes(tag_prefix).await
}

#[tauri::command]
pub async fn list_tags(state: State<'_, AppState>) -> AppResult<Vec<TagCount>> {
    let db = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.db.clone()
    };
    db.list_tags().await
}

#[tauri::command]
pub async fn read_note(state: State<'_, AppState>, file_path: String) -> AppResult<NoteDocument> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let mut content = std::fs::read_to_string(&full)?;
    let prelim = parse_note(&rel, &content, "temp");
    let note_id = match prelim.note_id {
        Some(id) => {
            let expected = ensure_hierarchical_note_id(&vault_root, &rel, Some(&id))?;
            if expected != id {
                move_aux_dir(&vault_root, &id, &expected)?;
                content = ensure_frontmatter_id(&content, &expected);
                echo_guard.record(&rel, &content);
                atomic_write(&full, content.as_bytes())?;
                let parsed = parse_note(&rel, &content, &expected);
                db.upsert_note(UpsertNotePayload {
                    note_id: expected.clone(),
                    file_path: rel.clone(),
                    mtime: file_mtime_secs(&full),
                    parsed,
                })
                .await?;
            }
            expected
        }
        None => {
            let new_id = ensure_hierarchical_note_id(&vault_root, &rel, None)?;
            content = ensure_frontmatter_id(&content, &new_id);
            echo_guard.record(&rel, &content);
            atomic_write(&full, content.as_bytes())?;
            let parsed = parse_note(&rel, &content, &new_id);
            db.upsert_note(UpsertNotePayload {
                note_id: new_id.clone(),
                file_path: rel.clone(),
                mtime: file_mtime_secs(&full),
                parsed,
            })
            .await?;
            new_id
        }
    };
    let parsed = parse_note(&rel, &content, &note_id);
    Ok(NoteDocument {
        note_id,
        parent_note_id: parsed.parent_note_id,
        icon: parsed.icon,
        cover: parsed.cover,
        sync_group: parsed.sync_group,
        sync_primary: parsed.sync_primary,
        file_path: rel,
        title: parsed.title,
        tags: parsed.tags,
        content,
    })
}

#[tauri::command]
pub async fn list_folders(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let mut folders = Vec::new();
    for entry in WalkDir::new(&vault_root)
        .min_depth(1)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".system" && name != ".git" && name != "node_modules"
        })
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_dir() {
            if let Ok(rel) = to_rel_path(&vault_root, entry.path()) {
                if !rel.is_empty() {
                    folders.push(rel);
                }
            }
        }
    }
    folders.sort();
    Ok(folders)
}

async fn ensure_folder_base_note_internal(
    vault_root: &Path,
    db: &DbHandle,
    echo_guard: &EchoGuard,
    folder_rel: &str,
) -> AppResult<String> {
    let base_rel = format!("{folder_rel}/_index.md");
    let base_full = resolve_safe_vault_path(vault_root, &base_rel)?;
    if base_full.exists() {
        return Ok(base_rel);
    }
    let folder_title = Path::new(folder_rel)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("Folder");
    let note_id = ensure_hierarchical_note_id(vault_root, &base_rel, None)?;
    let content = format!(
        "---\nid: {note_id}\nicon: \"📁\"\ntags: []\n---\n\n# {folder_title}\n\n![[gallery:folder={folder_rel} | cols=3, rows=2]]\n\n"
    );
    echo_guard.record(&base_rel, &content);
    atomic_write(&base_full, content.as_bytes())?;
    let parsed = parse_note(&base_rel, &content, &note_id);
    db.upsert_note(UpsertNotePayload {
        note_id,
        file_path: base_rel.clone(),
        mtime: file_mtime_secs(&base_full),
        parsed,
    })
    .await?;
    Ok(base_rel)
}

#[tauri::command]
pub async fn create_folder(state: State<'_, AppState>, folder_path: String) -> AppResult<String> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&folder_path).trim_matches('/').to_string();
    if rel.is_empty() {
        return Err(AppError::InvalidPath("Folder path cannot be empty".into()));
    }
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    std::fs::create_dir_all(&full)?;
    let _ = ensure_folder_hex_chain(&vault_root, &rel)?;
    // Folder ⇔ Block equivalence: auto-generate a Notion-style base note for the folder
    let _ = ensure_folder_base_note_internal(&vault_root, &db, &echo_guard, &rel).await?;
    Ok(rel)
}

#[tauri::command]
pub async fn open_folder_base_note(
    state: State<'_, AppState>,
    folder_path: String,
) -> AppResult<String> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&folder_path).trim_matches('/').to_string();
    if rel.is_empty() {
        return Err(AppError::InvalidPath("Folder path cannot be empty".into()));
    }
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    if !full.exists() {
        std::fs::create_dir_all(&full)?;
    }
    ensure_folder_base_note_internal(&vault_root, &db, &echo_guard, &rel).await
}

#[tauri::command]
pub async fn rename_folder(
    state: State<'_, AppState>,
    folder_path: String,
    new_name: String,
) -> AppResult<String> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let old_rel = normalize_rel_path(&folder_path).trim_matches('/').to_string();
    let clean_new = new_name
        .trim()
        .replace(['/', '\\', ':', '*', '?', '"', '<', '>', '|'], "-");
    if old_rel.is_empty() || clean_new.is_empty() {
        return Err(AppError::InvalidPath("Invalid folder name".into()));
    }
    let parent = Path::new(&old_rel)
        .parent()
        .map(|p| normalize_rel_path(&p.to_string_lossy()))
        .unwrap_or_default();
    let new_rel = if parent.is_empty() {
        clean_new.clone()
    } else {
        format!("{parent}/{clean_new}")
    };
    if new_rel == old_rel {
        return Ok(new_rel);
    }
    let old_full = resolve_safe_vault_path(&vault_root, &old_rel)?;
    let new_full = resolve_safe_vault_path(&vault_root, &new_rel)?;
    if !old_full.exists() {
        return Err(AppError::InvalidPath(format!("Folder not found: {old_rel}")));
    }
    if new_full.exists() {
        return Err(AppError::InvalidPath(format!("Target folder already exists: {new_rel}")));
    }

    std::fs::rename(&old_full, &new_full)?;
    rename_folder_in_registry(&vault_root, &old_rel, &new_rel)?;

    // Update folder_icons.json keys
    let icons_path = vault_root.join(".system/folder_icons.json");
    if icons_path.exists() {
        if let Ok(raw) = std::fs::read_to_string(&icons_path) {
            if let Ok(map) = serde_json::from_str::<std::collections::HashMap<String, String>>(&raw) {
                let mut next_map = std::collections::HashMap::new();
                for (k, v) in map {
                    if k == old_rel {
                        next_map.insert(new_rel.clone(), v);
                    } else if let Some(rest) = k.strip_prefix(&format!("{old_rel}/")) {
                        next_map.insert(format!("{new_rel}/{rest}"), v);
                    } else {
                        next_map.insert(k, v);
                    }
                }
                if let Ok(json) = serde_json::to_string_pretty(&next_map) {
                    let _ = atomic_write(&icons_path, json.as_bytes());
                }
            }
        }
    }

    // Update base note gallery directive if it points to old folder
    let base_full = new_full.join("_index.md");
    if base_full.exists() {
        if let Ok(raw) = std::fs::read_to_string(&base_full) {
            let updated = raw.replace(
                &format!("gallery:folder={old_rel}"),
                &format!("gallery:folder={new_rel}"),
            );
            if updated != raw {
                let base_rel = format!("{new_rel}/_index.md");
                echo_guard.record(&base_rel, &updated);
                let _ = atomic_write(&base_full, updated.as_bytes());
            }
        }
    }

    let _ = scan_and_index_vault(&vault_root, &db, &echo_guard).await?;
    Ok(new_rel)
}

#[tauri::command]
pub async fn delete_folder(state: State<'_, AppState>, folder_path: String) -> AppResult<()> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&folder_path).trim_matches('/').to_string();
    if rel.is_empty() {
        return Err(AppError::InvalidPath("Folder path cannot be empty".into()));
    }
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    if full.exists() {
        let ts = now_unix_secs();
        let leaf = Path::new(&rel)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("folder");
        let trash_dest = vault_root
            .join(".system/trash/folders")
            .join(format!("{ts}_{leaf}"));
        if let Some(parent) = trash_dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&full, &trash_dest)?;
    }

    remove_folder_from_registry(&vault_root, &rel)?;

    let icons_path = vault_root.join(".system/folder_icons.json");
    if icons_path.exists() {
        if let Ok(raw) = std::fs::read_to_string(&icons_path) {
            if let Ok(mut map) =
                serde_json::from_str::<std::collections::HashMap<String, String>>(&raw)
            {
                map.retain(|k, _| k != &rel && !k.starts_with(&format!("{rel}/")));
                if let Ok(json) = serde_json::to_string_pretty(&map) {
                    let _ = atomic_write(&icons_path, json.as_bytes());
                }
            }
        }
    }

    let _ = scan_and_index_vault(&vault_root, &db, &echo_guard).await?;
    Ok(())
}

#[tauri::command]
pub async fn rename_note(
    state: State<'_, AppState>,
    file_path: String,
    new_name: String,
) -> AppResult<NoteDocument> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let old_rel = normalize_rel_path(&file_path);
    let old_full = resolve_safe_vault_path(&vault_root, &old_rel)?;
    if !old_full.exists() {
        return Err(AppError::InvalidPath(format!("Note not found: {old_rel}")));
    }
    let clean_title = new_name.trim().to_string();
    if clean_title.is_empty() {
        return Err(AppError::InvalidPath("Note name cannot be empty".into()));
    }
    let is_base_note = old_rel == "_index.md" || old_rel.ends_with("/_index.md");
    let slug = slugify_filename(&clean_title);
    let parent = Path::new(&old_rel)
        .parent()
        .map(|p| normalize_rel_path(&p.to_string_lossy()))
        .unwrap_or_default();
    let new_rel = if is_base_note {
        old_rel.clone()
    } else if parent.is_empty() {
        format!("{slug}.md")
    } else {
        format!("{parent}/{slug}.md")
    };
    let new_full = resolve_safe_vault_path(&vault_root, &new_rel)?;
    if new_rel.to_lowercase() != old_rel.to_lowercase() && new_full.exists() {
        return Err(AppError::InvalidPath(format!("Note already exists: {new_rel}")));
    }

    let mut content = std::fs::read_to_string(&old_full)?;
    // Update first H1 heading if present
    let mut replaced_h1 = false;
    let mut lines: Vec<String> = Vec::new();
    for line in content.lines() {
        if !replaced_h1 && line.starts_with("# ") {
            lines.push(format!("# {clean_title}"));
            replaced_h1 = true;
        } else {
            lines.push(line.to_string());
        }
    }
    if replaced_h1 {
        content = lines.join("\n");
        if !content.ends_with('\n') {
            content.push('\n');
        }
    }

    if new_rel != old_rel {
        std::fs::rename(&old_full, &new_full)?;
        db.delete_note(old_rel).await?;
    }

    let prelim = parse_note(&new_rel, &content, "temp");
    let note_id = ensure_hierarchical_note_id(&vault_root, &new_rel, prelim.note_id.as_deref())?;
    content = ensure_frontmatter_id(&content, &note_id);
    echo_guard.record(&new_rel, &content);
    atomic_write(&new_full, content.as_bytes())?;

    let parsed = parse_note(&new_rel, &content, &note_id);
    let title = parsed.title.clone();
    let tags = parsed.tags.clone();
    let parent_note_id = parsed.parent_note_id.clone();
    let icon = parsed.icon.clone();
    let cover = parsed.cover.clone();
    let sync_group = parsed.sync_group.clone();
    let sync_primary = parsed.sync_primary;

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: new_rel.clone(),
        mtime: file_mtime_secs(&new_full),
        parsed,
    })
    .await?;

    Ok(NoteDocument {
        note_id,
        parent_note_id,
        icon,
        cover,
        sync_group,
        sync_primary,
        file_path: new_rel,
        title,
        tags,
        content,
    })
}

fn slugify_filename(title: &str) -> String {
    let slug: String = title
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c
            } else if c == ' ' || c == '-' || c == '_' {
                '-'
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join("-");
    let cleaned = slug.trim_matches('-').to_string();
    if cleaned.is_empty() {
        format!("note-{}", &Uuid::now_v7().simple().to_string()[..6])
    } else {
        cleaned
    }
}

#[tauri::command]
pub async fn create_subnote(
    state: State<'_, AppState>,
    parent_note_id: String,
    parent_file_path: String,
    title: String,
) -> AppResult<NoteSummary> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let parent_rel = normalize_rel_path(&parent_file_path);
    let parent_p = Path::new(&parent_rel);
    let parent_dir = parent_p.parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    let parent_stem = parent_p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("subnotes");
    let sub_dir = if parent_dir.is_empty() {
        parent_stem.to_string()
    } else {
        format!("{parent_dir}/{parent_stem}")
    };

    let base_slug = slugify_filename(&title);
    let mut rel = format!("{sub_dir}/{base_slug}.md");
    let mut counter = 2;
    while resolve_safe_vault_path(&vault_root, &rel)?.exists() {
        rel = format!("{sub_dir}/{base_slug}-{counter}.md");
        counter += 1;
    }

    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let note_id = ensure_hierarchical_note_id(&vault_root, &rel, None)?;
    let content = format!(
        "---\nid: {note_id}\nparent: {parent_note_id}\ntags: []\n---\n\n# {title}\n\n"
    );
    echo_guard.record(&rel, &content);
    atomic_write(&full, content.as_bytes())?;

    let parsed = parse_note(&rel, &content, &note_id);
    let mtime = file_mtime_secs(&full);
    let tags = parsed.tags.clone();
    let final_title = parsed.title.clone();

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime,
        parsed,
    })
    .await?;

    Ok(NoteSummary {
        note_id,
        parent_note_id: Some(parent_note_id),
        icon: None,
        cover: None,
        sync_group: None,
        sync_primary: false,
        file_path: rel,
        title: final_title,
        mtime,
        tags,
    })
}

#[tauri::command]
pub async fn update_note_tags(
    state: State<'_, AppState>,
    file_path: String,
    tags: Vec<String>,
) -> AppResult<NoteDocument> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let raw = std::fs::read_to_string(&full)?;
    let updated = update_frontmatter_tags(&raw, &tags);

    let prelim = parse_note(&rel, &updated, "temp");
    let (note_id, final_content) = match prelim.note_id {
        Some(id) => (id, updated),
        None => {
            let new_id = Uuid::now_v7().to_string();
            let with_id = ensure_frontmatter_id(&updated, &new_id);
            (new_id, with_id)
        }
    };

    echo_guard.record(&rel, &final_content);
    atomic_write(&full, final_content.as_bytes())?;

    let parsed = parse_note(&rel, &final_content, &note_id);
    let title = parsed.title.clone();
    let final_tags = parsed.tags.clone();
    let parent_note_id = parsed.parent_note_id.clone();
    let icon = parsed.icon.clone();
    let cover = parsed.cover.clone();
    let sync_group = parsed.sync_group.clone();
    let sync_primary = parsed.sync_primary;

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime: file_mtime_secs(&full),
        parsed,
    })
    .await?;

    Ok(NoteDocument {
        note_id,
        parent_note_id,
        icon,
        cover,
        sync_group,
        sync_primary,
        file_path: rel,
        title,
        tags: final_tags,
        content: final_content,
    })
}

#[tauri::command]
pub async fn update_note_icon(
    state: State<'_, AppState>,
    file_path: String,
    icon: Option<String>,
) -> AppResult<NoteDocument> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let raw = std::fs::read_to_string(&full)?;
    let updated = update_frontmatter_icon(&raw, icon.as_deref());

    let prelim = parse_note(&rel, &updated, "temp");
    let (note_id, final_content) = match prelim.note_id {
        Some(id) => (id, updated),
        None => {
            let new_id = Uuid::now_v7().to_string();
            let with_id = ensure_frontmatter_id(&updated, &new_id);
            (new_id, with_id)
        }
    };

    echo_guard.record(&rel, &final_content);
    atomic_write(&full, final_content.as_bytes())?;

    let parsed = parse_note(&rel, &final_content, &note_id);
    let title = parsed.title.clone();
    let final_tags = parsed.tags.clone();
    let parent_note_id = parsed.parent_note_id.clone();
    let final_icon = parsed.icon.clone();
    let final_cover = parsed.cover.clone();
    let sync_group = parsed.sync_group.clone();
    let sync_primary = parsed.sync_primary;

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime: file_mtime_secs(&full),
        parsed,
    })
    .await?;

    // Sync folder icon when updating a folder's base note (`<folder>/_index.md`)
    if let Some(folder_rel) = rel.strip_suffix("/_index.md") {
        let icons_path = vault_root.join(".system/folder_icons.json");
        let mut map: std::collections::HashMap<String, String> = if icons_path.exists() {
            let raw_icons = std::fs::read_to_string(&icons_path).unwrap_or_default();
            serde_json::from_str(&raw_icons).unwrap_or_default()
        } else {
            std::collections::HashMap::new()
        };
        match final_icon.as_deref() {
            Some(ic) => {
                map.insert(folder_rel.to_string(), ic.to_string());
            }
            None => {
                map.remove(folder_rel);
            }
        }
        if let Ok(json) = serde_json::to_string_pretty(&map) {
            let _ = atomic_write(&icons_path, json.as_bytes());
        }
    }

    Ok(NoteDocument {
        note_id,
        parent_note_id,
        icon: final_icon,
        cover: final_cover,
        sync_group,
        sync_primary,
        file_path: rel,
        title,
        tags: final_tags,
        content: final_content,
    })
}

#[tauri::command]
pub async fn update_note_cover(
    state: State<'_, AppState>,
    file_path: String,
    cover: Option<String>,
) -> AppResult<NoteDocument> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let raw = std::fs::read_to_string(&full)?;
    let updated = update_frontmatter_cover(&raw, cover.as_deref());

    let prelim = parse_note(&rel, &updated, "temp");
    let (note_id, final_content) = match prelim.note_id {
        Some(id) => (id, updated),
        None => {
            let new_id = Uuid::now_v7().to_string();
            let with_id = ensure_frontmatter_id(&updated, &new_id);
            (new_id, with_id)
        }
    };

    echo_guard.record(&rel, &final_content);
    atomic_write(&full, final_content.as_bytes())?;

    let parsed = parse_note(&rel, &final_content, &note_id);
    let title = parsed.title.clone();
    let final_tags = parsed.tags.clone();
    let parent_note_id = parsed.parent_note_id.clone();
    let final_icon = parsed.icon.clone();
    let final_cover = parsed.cover.clone();
    let sync_group = parsed.sync_group.clone();
    let sync_primary = parsed.sync_primary;

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime: file_mtime_secs(&full),
        parsed,
    })
    .await?;

    // Sync folder icon when updating a folder's base note (`<folder>/_index.md`)
    if let Some(folder_rel) = rel.strip_suffix("/_index.md") {
        let icons_path = vault_root.join(".system/folder_icons.json");
        let mut map: std::collections::HashMap<String, String> = if icons_path.exists() {
            let raw_icons = std::fs::read_to_string(&icons_path).unwrap_or_default();
            serde_json::from_str(&raw_icons).unwrap_or_default()
        } else {
            std::collections::HashMap::new()
        };
        match final_icon.as_deref() {
            Some(ic) => {
                map.insert(folder_rel.to_string(), ic.to_string());
            }
            None => {
                map.remove(folder_rel);
            }
        }
        if let Ok(json) = serde_json::to_string_pretty(&map) {
            let _ = atomic_write(&icons_path, json.as_bytes());
        }
    }

    Ok(NoteDocument {
        note_id,
        parent_note_id,
        icon: final_icon,
        cover: final_cover,
        sync_group,
        sync_primary,
        file_path: rel,
        title,
        tags: final_tags,
        content: final_content,
    })
}

#[tauri::command]
pub async fn update_note_parent(
    state: State<'_, AppState>,
    file_path: String,
    parent_note_id: Option<String>,
) -> AppResult<NoteDocument> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let raw = std::fs::read_to_string(&full)?;

    let prelim = parse_note(&rel, &raw, "temp");
    let (note_id, base_content) = match prelim.note_id {
        Some(id) => (id, raw),
        None => {
            let new_id = Uuid::now_v7().to_string();
            let with_id = ensure_frontmatter_id(&raw, &new_id);
            (new_id, with_id)
        }
    };

    let cleaned_parent = parent_note_id
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty());
    if cleaned_parent == Some(note_id.as_str()) {
        return Err(AppError::InvalidPath(
            "A note cannot be its own parent note".into(),
        ));
    }

    let final_content = update_frontmatter_parent(&base_content, cleaned_parent);
    echo_guard.record(&rel, &final_content);
    atomic_write(&full, final_content.as_bytes())?;

    let parsed = parse_note(&rel, &final_content, &note_id);
    let title = parsed.title.clone();
    let final_tags = parsed.tags.clone();
    let final_parent = parsed.parent_note_id.clone();
    let final_icon = parsed.icon.clone();
    let final_cover = parsed.cover.clone();
    let sync_group = parsed.sync_group.clone();
    let sync_primary = parsed.sync_primary;

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime: file_mtime_secs(&full),
        parsed,
    })
    .await?;

    Ok(NoteDocument {
        note_id,
        parent_note_id: final_parent,
        icon: final_icon,
        cover: final_cover,
        sync_group,
        sync_primary,
        file_path: rel,
        title,
        tags: final_tags,
        content: final_content,
    })
}

#[tauri::command]
pub async fn get_folder_icons(
    state: State<'_, AppState>,
) -> AppResult<std::collections::HashMap<String, String>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let path = vault_root.join(".system/folder_icons.json");
    if !path.exists() {
        return Ok(std::collections::HashMap::new());
    }
    let raw = std::fs::read_to_string(&path)?;
    let map = serde_json::from_str(&raw).unwrap_or_default();
    Ok(map)
}

#[tauri::command]
pub async fn set_folder_icon(
    state: State<'_, AppState>,
    folder_path: String,
    icon: Option<String>,
) -> AppResult<std::collections::HashMap<String, String>> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&folder_path).trim_matches('/').to_string();
    let path = vault_root.join(".system/folder_icons.json");
    let mut map: std::collections::HashMap<String, String> = if path.exists() {
        let raw = std::fs::read_to_string(&path)?;
        serde_json::from_str(&raw).unwrap_or_default()
    } else {
        std::collections::HashMap::new()
    };

    let cleaned_icon = icon
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    match cleaned_icon {
        Some(ref ic) => {
            map.insert(rel.clone(), ic.clone());
        }
        None => {
            map.remove(&rel);
        }
    }

    let json = serde_json::to_string_pretty(&map)
        .map_err(|e| AppError::Runner(format!("Failed to serialize folder_icons.json: {e}")))?;
    atomic_write(&path, json.as_bytes())?;

    // Sync icon with the folder's base note (`<folder>/_index.md`)
    let base_rel = format!("{rel}/_index.md");
    if let Ok(base_full) = resolve_safe_vault_path(&vault_root, &base_rel) {
        if base_full.exists() {
            if let Ok(raw) = std::fs::read_to_string(&base_full) {
                let updated = update_frontmatter_icon(&raw, cleaned_icon.as_deref());
                let prelim = parse_note(&base_rel, &updated, "temp");
                if let Some(nid) = prelim.note_id {
                    echo_guard.record(&base_rel, &updated);
                    let _ = atomic_write(&base_full, updated.as_bytes());
                    let parsed = parse_note(&base_rel, &updated, &nid);
                    let _ = db
                        .upsert_note(UpsertNotePayload {
                            note_id: nid,
                            file_path: base_rel,
                            mtime: file_mtime_secs(&base_full),
                            parsed,
                        })
                        .await;
                }
            }
        }
    }

    Ok(map)
}

#[tauri::command]
pub async fn create_note(
    state: State<'_, AppState>,
    file_path: String,
    title: String,
) -> AppResult<NoteSummary> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let mut rel = normalize_rel_path(&file_path);
    if !rel.ends_with(".md") {
        rel.push_str(".md");
    }
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    if full.exists() {
        return Err(AppError::InvalidPath(format!("File already exists: {rel}")));
    }
    let note_id = ensure_hierarchical_note_id(&vault_root, &rel, None)?;
    let content = format!("---\nid: {note_id}\ntags: []\n---\n\n# {title}\n\n");
    echo_guard.record(&rel, &content);
    atomic_write(&full, content.as_bytes())?;

    let parsed = parse_note(&rel, &content, &note_id);
    let mtime = file_mtime_secs(&full);
    let tags = parsed.tags.clone();
    let final_title = parsed.title.clone();

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime,
        parsed,
    })
    .await?;

    Ok(NoteSummary {
        note_id,
        parent_note_id: None,
        icon: None,
        cover: None,
        sync_group: None,
        sync_primary: false,
        file_path: rel,
        title: final_title,
        mtime,
        tags,
    })
}

#[tauri::command]
pub async fn save_note(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
    content: String,
) -> AppResult<SaveNoteResult> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;

    let prelim = parse_note(&rel, &content, "temp");
    let (note_id, final_content) = match prelim.note_id {
        Some(id) => (id, content),
        None => {
            let new_id = ensure_hierarchical_note_id(&vault_root, &rel, None)?;
            let updated = ensure_frontmatter_id(&content, &new_id);
            (new_id, updated)
        }
    };

    echo_guard.record(&rel, &final_content);
    atomic_write(&full, final_content.as_bytes())?;

    let parsed = parse_note(&rel, &final_content, &note_id);
    let title = parsed.title.clone();
    let sync_group_opt = parsed.sync_group.clone();
    let saved_icon = parsed.icon.clone();
    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: rel.clone(),
        mtime: file_mtime_secs(&full),
        parsed,
    })
    .await?;

    // Sync folder icon if saving a folder's base note (`<folder>/_index.md`)
    if let Some(folder_rel) = rel.strip_suffix("/_index.md") {
        if let Some(ic) = saved_icon {
            let icons_path = vault_root.join(".system/folder_icons.json");
            let mut map: std::collections::HashMap<String, String> = if icons_path.exists() {
                let raw_icons = std::fs::read_to_string(&icons_path).unwrap_or_default();
                serde_json::from_str(&raw_icons).unwrap_or_default()
            } else {
                std::collections::HashMap::new()
            };
            if map.get(folder_rel).map(|s| s.as_str()) != Some(ic.as_str()) {
                map.insert(folder_rel.to_string(), ic);
                if let Ok(json) = serde_json::to_string_pretty(&map) {
                    let _ = atomic_write(&icons_path, json.as_bytes());
                }
            }
        }
    }

    // Bidirectional mirror sync: propagate body edits to all other notes in the same sync_group
    if let Some(ref group_id) = sync_group_opt {
        let (_, new_body) = split_header_and_sync_body(&final_content);
        if let Ok(all_notes) = db.list_notes(None).await {
            for other in all_notes {
                if other.note_id == note_id {
                    continue;
                }
                if other.sync_group.as_deref() == Some(group_id.as_str()) {
                    if let Ok(other_full) = resolve_safe_vault_path(&vault_root, &other.file_path) {
                        if let Ok(other_raw) = std::fs::read_to_string(&other_full) {
                            let (other_header, _) = split_header_and_sync_body(&other_raw);
                            let synced_content = if new_body.is_empty() {
                                other_header
                            } else if other_header.ends_with('\n') {
                                format!("{other_header}\n{new_body}")
                            } else {
                                format!("{other_header}\n\n{new_body}")
                            };
                            if synced_content != other_raw {
                                echo_guard.record(&other.file_path, &synced_content);
                                let _ = atomic_write(&other_full, synced_content.as_bytes());
                                let other_parsed =
                                    parse_note(&other.file_path, &synced_content, &other.note_id);
                                let _ = db
                                    .upsert_note(UpsertNotePayload {
                                        note_id: other.note_id.clone(),
                                        file_path: other.file_path.clone(),
                                        mtime: file_mtime_secs(&other_full),
                                        parsed: other_parsed,
                                    })
                                    .await;
                                let _ = app.emit(
                                    "vault:note-updated",
                                    serde_json::json!({
                                        "file_path": other.file_path,
                                        "note_id": other.note_id,
                                    }),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(SaveNoteResult { note_id, title })
}

#[tauri::command]
pub async fn move_vault_item(
    state: State<'_, AppState>,
    source_path: String,
    is_folder: bool,
    target_folder: String,
) -> AppResult<String> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let src_rel = normalize_rel_path(&source_path).trim_matches('/').to_string();
    let dst_dir = normalize_rel_path(&target_folder).trim_matches('/').to_string();
    if src_rel.is_empty() {
        return Err(AppError::InvalidPath("Source path cannot be empty".into()));
    }
    if is_folder && (dst_dir == src_rel || dst_dir.starts_with(&format!("{src_rel}/"))) {
        return Err(AppError::InvalidPath(
            "Cannot move a folder into itself".into(),
        ));
    }

    let leaf = Path::new(&src_rel)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::InvalidPath("Invalid source filename".into()))?;
    let new_rel = if dst_dir.is_empty() {
        leaf.to_string()
    } else {
        format!("{dst_dir}/{leaf}")
    };
    if new_rel == src_rel {
        return Ok(new_rel);
    }

    let src_full = resolve_safe_vault_path(&vault_root, &src_rel)?;
    let dst_full = resolve_safe_vault_path(&vault_root, &new_rel)?;
    if !src_full.exists() {
        return Err(AppError::InvalidPath(format!("Not found: {src_rel}")));
    }
    if dst_full.exists() {
        return Err(AppError::InvalidPath(format!("Already exists: {new_rel}")));
    }
    if let Some(p) = dst_full.parent() {
        std::fs::create_dir_all(p)?;
    }
    std::fs::rename(&src_full, &dst_full)?;

    if is_folder {
        rename_folder_in_registry(&vault_root, &src_rel, &new_rel)?;
        let icons_path = vault_root.join(".system/folder_icons.json");
        if icons_path.exists() {
            if let Ok(raw) = std::fs::read_to_string(&icons_path) {
                if let Ok(map) =
                    serde_json::from_str::<std::collections::HashMap<String, String>>(&raw)
                {
                    let mut next_map = std::collections::HashMap::new();
                    for (k, v) in map {
                        if k == src_rel {
                            next_map.insert(new_rel.clone(), v);
                        } else if let Some(rest) = k.strip_prefix(&format!("{src_rel}/")) {
                            next_map.insert(format!("{new_rel}/{rest}"), v);
                        } else {
                            next_map.insert(k, v);
                        }
                    }
                    if let Ok(json) = serde_json::to_string_pretty(&next_map) {
                        let _ = atomic_write(&icons_path, json.as_bytes());
                    }
                }
            }
        }
    }

    let _ = scan_and_index_vault(&vault_root, &db, &echo_guard).await?;
    Ok(new_rel)
}

#[tauri::command]
pub async fn create_mirror_note(
    state: State<'_, AppState>,
    source_file_path: String,
    target_folder: String,
    new_title: Option<String>,
) -> AppResult<NoteSummary> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let src_rel = normalize_rel_path(&source_file_path);
    let src_full = resolve_safe_vault_path(&vault_root, &src_rel)?;
    let mut src_raw = std::fs::read_to_string(&src_full)?;
    let src_parsed = parse_note(&src_rel, &src_raw, "temp");
    let src_id = match src_parsed.note_id {
        Some(id) => id,
        None => {
            let id = ensure_hierarchical_note_id(&vault_root, &src_rel, None)?;
            src_raw = ensure_frontmatter_id(&src_raw, &id);
            id
        }
    };

    let group_id = match src_parsed.sync_group {
        Some(g) => g,
        None => {
            let g = format!("sync_{}", &Uuid::now_v7().simple().to_string()[..8]);
            src_raw = update_frontmatter_key(&src_raw, "sync_group", Some(&g));
            src_raw = update_frontmatter_key(&src_raw, "sync_primary", Some("true"));
            echo_guard.record(&src_rel, &src_raw);
            atomic_write(&src_full, src_raw.as_bytes())?;
            let p = parse_note(&src_rel, &src_raw, &src_id);
            db.upsert_note(UpsertNotePayload {
                note_id: src_id.clone(),
                file_path: src_rel.clone(),
                mtime: file_mtime_secs(&src_full),
                parsed: p,
            })
            .await?;
            g
        }
    };

    let (_, body_after_title) = split_header_and_sync_body(&src_raw);
    let dst_title = new_title
        .as_deref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| src_parsed.title.clone());

    let clean_dir = normalize_rel_path(&target_folder).trim_matches('/').to_string();
    let slug = slugify_filename(&dst_title);
    let mut dst_rel = if clean_dir.is_empty() {
        format!("{slug}.md")
    } else {
        format!("{clean_dir}/{slug}.md")
    };
    let mut counter = 2;
    while resolve_safe_vault_path(&vault_root, &dst_rel)?.exists() {
        dst_rel = if clean_dir.is_empty() {
            format!("{slug}-{counter}.md")
        } else {
            format!("{clean_dir}/{slug}-{counter}.md")
        };
        counter += 1;
    }

    let dst_full = resolve_safe_vault_path(&vault_root, &dst_rel)?;
    let dst_id = ensure_hierarchical_note_id(&vault_root, &dst_rel, None)?;
    let mut dst_content = format!(
        "---\nid: {dst_id}\nsync_group: {group_id}\ntags: []\n---\n\n# {dst_title}\n\n"
    );
    if !body_after_title.is_empty() {
        dst_content.push_str(&body_after_title);
    }
    echo_guard.record(&dst_rel, &dst_content);
    atomic_write(&dst_full, dst_content.as_bytes())?;

    let dst_parsed = parse_note(&dst_rel, &dst_content, &dst_id);
    let mtime = file_mtime_secs(&dst_full);
    let tags = dst_parsed.tags.clone();
    db.upsert_note(UpsertNotePayload {
        note_id: dst_id.clone(),
        file_path: dst_rel.clone(),
        mtime,
        parsed: dst_parsed,
    })
    .await?;

    Ok(NoteSummary {
        note_id: dst_id,
        parent_note_id: None,
        icon: src_parsed.icon,
        cover: None,
        sync_group: Some(group_id),
        sync_primary: false,
        file_path: dst_rel,
        title: dst_title,
        mtime,
        tags,
    })
}

#[tauri::command]
pub async fn create_mirror_folder(
    state: State<'_, AppState>,
    source_folder: String,
    target_parent_folder: String,
) -> AppResult<String> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let src_dir = normalize_rel_path(&source_folder).trim_matches('/').to_string();
    let dst_parent = normalize_rel_path(&target_parent_folder).trim_matches('/').to_string();
    let folder_name = Path::new(&src_dir)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| AppError::InvalidPath("Invalid source folder".into()))?;
    let dst_dir = if dst_parent.is_empty() {
        folder_name.to_string()
    } else {
        format!("{dst_parent}/{folder_name}")
    };
    if dst_dir == src_dir {
        return Err(AppError::InvalidPath(
            "Target folder must be in a different parent folder".into(),
        ));
    }

    let src_full = resolve_safe_vault_path(&vault_root, &src_dir)?;
    let dst_full = resolve_safe_vault_path(&vault_root, &dst_dir)?;
    std::fs::create_dir_all(&dst_full)?;
    let _ = ensure_folder_hex_chain(&vault_root, &dst_dir)?;

    // Mirror every .md file inside source_folder recursively
    for entry in WalkDir::new(&src_full).into_iter().filter_map(|e| e.ok()) {
        if entry.file_type().is_file()
            && entry.path().extension().and_then(|s| s.to_str()) == Some("md")
        {
            let rel_inside = entry.path().strip_prefix(&src_full).unwrap();
            let src_note_rel = to_rel_path(&vault_root, entry.path())?;
            let dst_note_rel = normalize_rel_path(&format!(
                "{dst_dir}/{}",
                rel_inside.to_string_lossy()
            ));
            let dst_note_full = resolve_safe_vault_path(&vault_root, &dst_note_rel)?;

            let mut src_raw = std::fs::read_to_string(entry.path())?;
            let src_parsed = parse_note(&src_note_rel, &src_raw, "temp");
            let src_id = match src_parsed.note_id {
                Some(id) => id,
                None => ensure_hierarchical_note_id(&vault_root, &src_note_rel, None)?,
            };
            let group_id = match src_parsed.sync_group {
                Some(g) => g,
                None => {
                    let g = format!("sync_{}", &Uuid::now_v7().simple().to_string()[..8]);
                    src_raw = update_frontmatter_key(&src_raw, "sync_group", Some(&g));
                    src_raw = update_frontmatter_key(&src_raw, "sync_primary", Some("true"));
                    echo_guard.record(&src_note_rel, &src_raw);
                    atomic_write(entry.path(), src_raw.as_bytes())?;
                    g
                }
            };

            let (_, body) = split_header_and_sync_body(&src_raw);
            let dst_id = ensure_hierarchical_note_id(&vault_root, &dst_note_rel, None)?;
            let mut dst_content = format!(
                "---\nid: {dst_id}\nsync_group: {group_id}\ntags: []\n---\n\n# {}\n\n",
                src_parsed.title
            );
            if !body.is_empty() {
                dst_content.push_str(&body);
            }
            echo_guard.record(&dst_note_rel, &dst_content);
            atomic_write(&dst_note_full, dst_content.as_bytes())?;
            let _ = src_id;
        }
    }

    let _ = scan_and_index_vault(&vault_root, &db, &echo_guard).await?;
    Ok(dst_dir)
}

#[tauri::command]
pub async fn set_sync_primary(
    state: State<'_, AppState>,
    file_path: String,
) -> AppResult<()> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    let raw = std::fs::read_to_string(&full)?;
    let parsed = parse_note(&rel, &raw, "temp");
    let group_id = parsed
        .sync_group
        .ok_or_else(|| AppError::InvalidPath("Note is not in a sync group".into()))?;

    let notes = db.list_notes(None).await?;
    for n in notes {
        if n.sync_group.as_deref() == Some(group_id.as_str()) {
            if let Ok(p) = resolve_safe_vault_path(&vault_root, &n.file_path) {
                if let Ok(n_raw) = std::fs::read_to_string(&p) {
                    let is_target = n.file_path == rel;
                    let updated = update_frontmatter_key(
                        &n_raw,
                        "sync_primary",
                        if is_target { Some("true") } else { None },
                    );
                    if updated != n_raw {
                        echo_guard.record(&n.file_path, &updated);
                        let _ = atomic_write(&p, updated.as_bytes());
                        let np = parse_note(&n.file_path, &updated, &n.note_id);
                        let _ = db
                            .upsert_note(UpsertNotePayload {
                                note_id: n.note_id,
                                file_path: n.file_path,
                                mtime: file_mtime_secs(&p),
                                parsed: np,
                            })
                            .await;
                    }
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn delete_note(state: State<'_, AppState>, file_path: String) -> AppResult<()> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let rel = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &rel)?;
    if full.exists() {
        let trash_dest = vault_root.join(".system/trash/notes").join(&rel);
        if let Some(parent) = trash_dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&full, &trash_dest)?;
    }
    db.delete_note(rel).await?;
    Ok(())
}

#[tauri::command]
pub async fn paste_image(
    state: State<'_, AppState>,
    note_id: String,
    bytes: Vec<u8>,
) -> AppResult<PastedImageResult> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let rel_aux_path = save_pasted_image(&vault_root, &note_id, &bytes)?;
    let abs_path = vault_root
        .join(".system/aux")
        .join(&note_id)
        .join(&rel_aux_path)
        .to_string_lossy()
        .to_string();
    Ok(PastedImageResult {
        rel_aux_path,
        abs_path,
    })
}

#[tauri::command]
pub async fn resolve_aux_asset_path(
    state: State<'_, AppState>,
    note_id: String,
    rel_aux_path: String,
) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let aux_root = vault_root.join(".system/aux").join(&note_id);
    let full = resolve_safe_vault_path(&aux_root, &rel_aux_path)?;
    Ok(full.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn search_vault(state: State<'_, AppState>, query: String) -> AppResult<Vec<SearchHit>> {
    let db = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.db.clone()
    };
    db.search_blocks(query).await
}

#[tauri::command]
pub async fn get_note_links(state: State<'_, AppState>, note_id: String) -> AppResult<NoteLinks> {
    let db = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.db.clone()
    };
    db.get_note_links(note_id).await
}

#[tauri::command]
pub async fn rebuild_index(state: State<'_, AppState>) -> AppResult<usize> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let count = scan_and_index_vault(&vault_root, &db, &echo_guard).await?;
    let cfg = VaultConfig::load(&vault_root)?;
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;
    Ok(count)
}

#[tauri::command]
pub async fn create_aux_code_file(
    state: State<'_, AppState>,
    note_id: String,
    lang: String,
) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (ext, starter) = match lang.trim().to_lowercase().as_str() {
        "cpp" | "c++" => (
            "cpp",
            "#include <iostream>\n\nint main() {\n    std::cout << \"Hello from Atenas!\\n\";\n    return 0;\n}\n",
        ),
        "c" => (
            "c",
            "#include <stdio.h>\n\nint main(void) {\n    printf(\"Hello from Atenas!\\n\");\n    return 0;\n}\n",
        ),
        "javascript" | "js" => ("js", "console.log('Hello from Atenas!');\n"),
        "lean" | "lean4" => (
            "lean",
            "-- Atenas Lean 4 Proof Block\ntheorem add_zero_right (n : Nat) : n + 0 = n := by\n  rfl\n\n#check add_zero_right\n#eval 2 + 2\n",
        ),
        _ => ("py", "print('Hello from Atenas!')\n"),
    };
    let short = &Uuid::now_v7().simple().to_string()[..8];
    let rel_code_path = format!("code_{short}.{ext}");
    let aux_dir = vault_root.join(".system/aux").join(&note_id);
    let full = resolve_safe_vault_path(&aux_dir, &rel_code_path)?;
    atomic_write(&full, starter.as_bytes())?;
    Ok(rel_code_path)
}

#[tauri::command]
pub async fn read_aux_file(
    state: State<'_, AppState>,
    note_id: String,
    rel_path: String,
) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let aux_dir = vault_root.join(".system/aux").join(&note_id);
    let full = resolve_safe_vault_path(&aux_dir, &rel_path)?;
    if !full.exists() {
        return Ok(String::new());
    }
    Ok(std::fs::read_to_string(&full)?)
}

#[tauri::command]
pub async fn write_aux_file(
    state: State<'_, AppState>,
    note_id: String,
    rel_path: String,
    content: String,
) -> AppResult<()> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let aux_dir = vault_root.join(".system/aux").join(&note_id);
    let full = resolve_safe_vault_path(&aux_dir, &rel_path)?;
    atomic_write(&full, content.as_bytes())?;
    Ok(())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn run_code_block(
    app: AppHandle,
    state: State<'_, AppState>,
    tab_id: String,
    block_id: String,
    note_id: String,
    rel_code_path: String,
    lang: String,
    mode: Option<String>,
    flags: Option<String>,
    on_event: Channel<PtyOutputEvent>,
) -> AppResult<()> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cache_root = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("atenas"));
    state.registry.run_block(
        &vault_root,
        &cache_root,
        tab_id,
        block_id,
        note_id,
        rel_code_path,
        lang,
        mode,
        flags,
        on_event,
    )
}

#[tauri::command]
pub async fn stop_code_block(
    state: State<'_, AppState>,
    tab_id: String,
    block_id: String,
) -> AppResult<()> {
    state.registry.stop_block(&tab_id, &block_id);
    Ok(())
}

#[tauri::command]
pub async fn stop_tab_processes(state: State<'_, AppState>, tab_id: String) -> AppResult<()> {
    state.registry.stop_tab(&tab_id);
    Ok(())
}

#[tauri::command]
pub async fn write_pty_input(
    state: State<'_, AppState>,
    tab_id: String,
    block_id: String,
    data: String,
) -> AppResult<()> {
    state
        .registry
        .write_pty(&tab_id, &block_id, data.as_bytes())
}

#[tauri::command]
pub async fn resize_pty(
    state: State<'_, AppState>,
    tab_id: String,
    block_id: String,
    cols: u16,
    rows: u16,
) -> AppResult<()> {
    state.registry.resize_pty(&tab_id, &block_id, cols, rows)
}

#[tauri::command]
pub async fn set_window_focus(state: State<'_, AppState>, focused: bool) -> AppResult<()> {
    let cpu_rate = {
        let guard = state.session.lock().await;
        match guard.as_ref() {
            Some(s) => VaultConfig::load(&s.vault_root)
                .map(|c| c.supervisor.background_cpu_rate_percent)
                .unwrap_or(15),
            None => 15,
        }
    };
    state.registry.set_focus_state(focused, cpu_rate);
    Ok(())
}

// --- Phase 3: Settings (FSRS + Secure Keyring AI), Cards, FSRS Review & Graph ---

#[derive(Debug, Serialize)]
pub struct VaultSettingsDto {
    pub fsrs: FsrsConfig,
    pub ai: AiConfig,
    pub pdf: PdfConfig,
    pub key_configured: bool,
}

#[derive(Debug, Serialize)]
pub struct CardGroupStateDto {
    pub group_id: String,
    pub stale: bool,
    pub cards: Vec<CardItemFile>,
}

#[derive(Debug, Serialize)]
pub struct DueCardDto {
    pub card: CardRecord,
    pub note_title: String,
    pub file_path: String,
    pub preview_intervals_secs: [i64; 4],
}

fn compute_note_prompt_hash(note_body: &str, ai_cfg: &AiConfig) -> String {
    let payload = format!(
        "{}\n---\n{}\n---\n{}",
        note_body.trim(),
        ai_cfg.system_prompt,
        ai_cfg.model
    );
    sha256_bytes(payload.as_bytes())
}

fn read_note_body_by_id(vault_root: &Path, file_path: &str) -> AppResult<String> {
    let full = resolve_safe_vault_path(vault_root, file_path)?;
    let raw = std::fs::read_to_string(&full)?;
    let (_, body) = split_frontmatter(&raw);
    Ok(body.to_string())
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> AppResult<VaultSettingsDto> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let key_configured = ai::has_api_key(&cfg.ai.provider);
    Ok(VaultSettingsDto {
        fsrs: cfg.fsrs,
        ai: cfg.ai,
        pdf: cfg.pdf,
        key_configured,
    })
}

#[tauri::command]
pub async fn save_settings(
    state: State<'_, AppState>,
    fsrs: FsrsConfig,
    ai: AiConfig,
    pdf: Option<PdfConfig>,
) -> AppResult<VaultSettingsDto> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let mut cfg = VaultConfig::load(&vault_root)?;
    cfg.fsrs = fsrs;
    cfg.ai = ai;
    if let Some(p) = pdf {
        cfg.pdf = p;
    }
    cfg.save(&vault_root)?;
    // Re-hydrate FSRS schedules immediately with updated retention/weights
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;
    let key_configured = ai::has_api_key(&cfg.ai.provider);
    Ok(VaultSettingsDto {
        fsrs: cfg.fsrs,
        ai: cfg.ai,
        pdf: cfg.pdf,
        key_configured,
    })
}

/// Write-only API key storage directly into the OS Credential Manager.
#[tauri::command]
pub async fn set_ai_api_key(provider: String, api_key: String) -> AppResult<bool> {
    ai::set_api_key(&provider, &api_key)?;
    Ok(ai::has_api_key(&provider))
}

#[tauri::command]
pub async fn get_ai_key_status(provider: String) -> AppResult<bool> {
    Ok(ai::has_api_key(&provider))
}

#[tauri::command]
pub async fn delete_ai_api_key(provider: String) -> AppResult<bool> {
    ai::delete_api_key(&provider)?;
    Ok(false)
}

#[tauri::command]
pub async fn create_card_group(state: State<'_, AppState>, note_id: String) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let group_id = format!("card_{}", &Uuid::now_v7().simple().to_string()[..8]);
    let mut file = load_note_cards_file(&vault_root, &note_id)?;
    file.groups.push(CardGroupFile {
        group_id: group_id.clone(),
        prompt_hash: String::new(),
        source_excerpt: String::new(),
        cards: Vec::new(),
    });
    save_note_cards_file(&vault_root, &note_id, &file)?;
    Ok(group_id)
}

#[tauri::command]
pub async fn get_card_group_state(
    state: State<'_, AppState>,
    note_id: String,
    file_path: String,
    group_id: String,
) -> AppResult<CardGroupStateDto> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let body = read_note_body_by_id(&vault_root, &file_path).unwrap_or_default();
    let current_hash = compute_note_prompt_hash(&body, &cfg.ai);

    let file = load_note_cards_file(&vault_root, &note_id)?;
    if let Some(group) = file.groups.into_iter().find(|g| g.group_id == group_id) {
        let stale = group.prompt_hash != current_hash;
        Ok(CardGroupStateDto {
            group_id,
            stale,
            cards: group.cards,
        })
    } else {
        Ok(CardGroupStateDto {
            group_id,
            stale: true,
            cards: Vec::new(),
        })
    }
}

#[tauri::command]
pub async fn add_manual_card(
    state: State<'_, AppState>,
    note_id: String,
    group_id: String,
    front_md: String,
    back_md: String,
    is_ai: Option<bool>,
) -> AppResult<CardGroupStateDto> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let ai_flag = is_ai.unwrap_or(false);
    let mut file = load_note_cards_file(&vault_root, &note_id)?;
    let card_id = Uuid::now_v7().to_string();
    let local_key = format!("manual_{}", &card_id.replace('-', "")[..8]);
    let item = CardItemFile {
        card_id: card_id.clone(),
        local_key: local_key.clone(),
        front_md: front_md.clone(),
        back_md: back_md.clone(),
        suspended: false,
        is_ai: ai_flag,
    };

    if let Some(g) = file.groups.iter_mut().find(|g| g.group_id == group_id) {
        g.cards.push(item);
    } else {
        file.groups.push(CardGroupFile {
            group_id: group_id.clone(),
            prompt_hash: String::new(),
            source_excerpt: String::new(),
            cards: vec![item],
        });
    }
    save_note_cards_file(&vault_root, &note_id, &file)?;

    let now = now_unix_secs();
    db.upsert_card(CardRecord {
        card_id,
        note_id: Some(note_id.clone()),
        source_block_id: Some(format!("{note_id}::root")),
        local_key,
        prompt_hash: String::new(),
        front_md,
        back_md,
        state: 0,
        due_timestamp: now,
        last_review_timestamp: None,
        stability: 0.0,
        difficulty: 0.0,
        elapsed_days: 0,
        scheduled_days: 0,
        reps: 0,
        lapses: 0,
        suspended: false,
        is_ai: ai_flag,
        orphaned_at: None,
    })
    .await?;

    let cards = file
        .groups
        .into_iter()
        .find(|g| g.group_id == group_id)
        .map(|g| g.cards)
        .unwrap_or_default();
    Ok(CardGroupStateDto {
        group_id,
        stale: false,
        cards,
    })
}

#[tauri::command]
pub async fn update_card(
    state: State<'_, AppState>,
    note_id: String,
    group_id: String,
    card_id: String,
    front_md: String,
    back_md: String,
    is_ai: Option<bool>,
) -> AppResult<CardGroupStateDto> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let mut file = load_note_cards_file(&vault_root, &note_id)?;
    let mut updated = false;
    if let Some(group) = file.groups.iter_mut().find(|g| g.group_id == group_id) {
        if let Some(card) = group.cards.iter_mut().find(|c| c.card_id == card_id) {
            card.front_md = front_md.trim().to_string();
            card.back_md = back_md.trim().to_string();
            if let Some(flag) = is_ai {
                card.is_ai = flag;
            }
            updated = true;
        }
    }
    if !updated {
        return Err(AppError::InvalidPath(format!("Card not found: {card_id}")));
    }

    save_note_cards_file(&vault_root, &note_id, &file)?;
    let cfg = VaultConfig::load(&vault_root)?;
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;

    let cards = file
        .groups
        .into_iter()
        .find(|g| g.group_id == group_id)
        .map(|g| g.cards)
        .unwrap_or_default();
    Ok(CardGroupStateDto {
        group_id,
        stale: false,
        cards,
    })
}

#[tauri::command]
pub async fn delete_card(
    state: State<'_, AppState>,
    note_id: String,
    group_id: String,
    card_id: String,
) -> AppResult<CardGroupStateDto> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let mut file = load_note_cards_file(&vault_root, &note_id)?;
    if let Some(group) = file.groups.iter_mut().find(|g| g.group_id == group_id) {
        if let Some(card) = group.cards.iter_mut().find(|c| c.card_id == card_id) {
            card.suspended = true;
        }
    }

    save_note_cards_file(&vault_root, &note_id, &file)?;
    let cfg = VaultConfig::load(&vault_root)?;
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;

    let cards = file
        .groups
        .into_iter()
        .find(|g| g.group_id == group_id)
        .map(|g| g.cards)
        .unwrap_or_default();
    Ok(CardGroupStateDto {
        group_id,
        stale: false,
        cards,
    })
}

#[tauri::command]
pub async fn move_card(
    state: State<'_, AppState>,
    from_note_id: String,
    from_group_id: String,
    card_id: String,
    to_note_id: String,
    to_file_path: String,
) -> AppResult<CardGroupStateDto> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    if from_note_id == to_note_id {
        return Err(AppError::InvalidPath("Card is already in this note".into()));
    }

    let mut from_file = load_note_cards_file(&vault_root, &from_note_id)?;
    let mut extracted: Option<CardItemFile> = None;
    if let Some(group) = from_file.groups.iter_mut().find(|g| g.group_id == from_group_id) {
        if let Some(pos) = group.cards.iter().position(|c| c.card_id == card_id) {
            extracted = Some(group.cards.remove(pos));
        }
    }
    let card = extracted.ok_or_else(|| AppError::InvalidPath(format!("Card not found: {card_id}")))?;

    // Load destination cards.json and ensure it has a group
    let mut to_file = load_note_cards_file(&vault_root, &to_note_id)?;
    let target_group_id = if let Some(first) = to_file.groups.first_mut() {
        first.cards.push(card);
        first.group_id.clone()
    } else {
        let gid = format!("card_{}", &Uuid::now_v7().simple().to_string()[..8]);
        to_file.groups.push(CardGroupFile {
            group_id: gid.clone(),
            prompt_hash: String::new(),
            source_excerpt: String::new(),
            cards: vec![card],
        });
        gid
    };

    save_note_cards_file(&vault_root, &from_note_id, &from_file)?;
    save_note_cards_file(&vault_root, &to_note_id, &to_file)?;

    // Ensure the destination note has a ![[card:<group_id>...]] block so the moved card is visible
    let to_rel = normalize_rel_path(&to_file_path);
    if let Ok(to_full) = resolve_safe_vault_path(&vault_root, &to_rel) {
        if to_full.exists() {
            if let Ok(raw) = std::fs::read_to_string(&to_full) {
                let marker = format!("![[card:{target_group_id}");
                if !raw.contains(&marker) {
                    let appended = format!(
                        "{}\n\n![[card:{target_group_id} | strategy=cloze_conceptual]]\n\n",
                        raw.trim_end()
                    );
                    echo_guard.record(&to_rel, &appended);
                    let _ = atomic_write(&to_full, appended.as_bytes());
                    let parsed = parse_note(&to_rel, &appended, &to_note_id);
                    let _ = db
                        .upsert_note(UpsertNotePayload {
                            note_id: to_note_id.clone(),
                            file_path: to_rel,
                            mtime: file_mtime_secs(&to_full),
                            parsed,
                        })
                        .await;
                }
            }
        }
    }

    let cfg = VaultConfig::load(&vault_root)?;
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;

    let remaining = from_file
        .groups
        .into_iter()
        .find(|g| g.group_id == from_group_id)
        .map(|g| g.cards)
        .unwrap_or_default();
    Ok(CardGroupStateDto {
        group_id: from_group_id,
        stale: false,
        cards: remaining,
    })
}

#[tauri::command]
pub async fn sync_card_group_llm(
    state: State<'_, AppState>,
    note_id: String,
    file_path: String,
    group_id: String,
) -> AppResult<CardGroupStateDto> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let body = read_note_body_by_id(&vault_root, &file_path)?;
    let new_hash = compute_note_prompt_hash(&body, &cfg.ai);

    let mut file = load_note_cards_file(&vault_root, &note_id)?;
    let group_idx = match file.groups.iter().position(|g| g.group_id == group_id) {
        Some(idx) => idx,
        None => {
            file.groups.push(CardGroupFile {
                group_id: group_id.clone(),
                prompt_hash: String::new(),
                source_excerpt: String::new(),
                cards: Vec::new(),
            });
            file.groups.len() - 1
        }
    };

    let existing_cards = file.groups[group_idx].cards.clone();
    let ops = ai::request_diff_card_sync(&cfg.ai, &body, &existing_cards).await?;

    let group = &mut file.groups[group_idx];
    for op in ops {
        let action = op.action.trim().to_lowercase();
        match action.as_str() {
            "keep" => {}
            "update" => {
                if let Some(c) = group.cards.iter_mut().find(|c| c.local_key == op.local_key) {
                    if !op.front.trim().is_empty() {
                        c.front_md = op.front;
                    }
                    if !op.back.trim().is_empty() {
                        c.back_md = op.back;
                    }
                    c.suspended = false;
                } else if !op.front.trim().is_empty() && !op.back.trim().is_empty() {
                    group.cards.push(CardItemFile {
                        card_id: Uuid::now_v7().to_string(),
                        local_key: op.local_key,
                        front_md: op.front,
                        back_md: op.back,
                        suspended: false,
                        is_ai: false,
                    });
                }
            }
            "add" => {
                if !op.front.trim().is_empty() && !op.back.trim().is_empty() {
                    if let Some(c) = group.cards.iter_mut().find(|c| c.local_key == op.local_key) {
                        c.front_md = op.front;
                        c.back_md = op.back;
                        c.suspended = false;
                    } else {
                        group.cards.push(CardItemFile {
                            card_id: Uuid::now_v7().to_string(),
                            local_key: op.local_key,
                            front_md: op.front,
                            back_md: op.back,
                            suspended: false,
                            is_ai: false,
                        });
                    }
                }
            }
            "retire" => {
                if let Some(c) = group.cards.iter_mut().find(|c| c.local_key == op.local_key) {
                    c.suspended = true;
                }
            }
            _ => {}
        }
    }
    group.prompt_hash = new_hash;
    let updated_cards = group.cards.clone();

    save_note_cards_file(&vault_root, &note_id, &file)?;
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;

    Ok(CardGroupStateDto {
        group_id,
        stale: false,
        cards: updated_cards,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowseCardDto {
    pub card: CardRecord,
    pub group_id: String,
    pub note_title: String,
    pub file_path: String,
}

#[tauri::command]
pub async fn list_all_cards(
    state: State<'_, AppState>,
    tag_prefix: Option<String>,
) -> AppResult<Vec<BrowseCardDto>> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let rows = db.list_all_cards(tag_prefix).await?;

    // Map (note_id, card_id) -> group_id from cards.json so Review Browser can edit/move/suspend directly
    let mut group_cache: std::collections::HashMap<String, std::collections::HashMap<String, String>> =
        std::collections::HashMap::new();
    let mut out = Vec::with_capacity(rows.len());

    for row in rows {
        let note_id = row.card.note_id.clone().unwrap_or_default();
        let gid = if !note_id.is_empty() {
            let map = group_cache.entry(note_id.clone()).or_insert_with(|| {
                let mut m = std::collections::HashMap::new();
                if let Ok(cf) = load_note_cards_file(&vault_root, &note_id) {
                    for g in cf.groups {
                        for c in g.cards {
                            m.insert(c.card_id, g.group_id.clone());
                        }
                    }
                }
                m
            });
            map.get(&row.card.card_id).cloned().unwrap_or_default()
        } else {
            String::new()
        };
        out.push(BrowseCardDto {
            card: row.card,
            group_id: gid,
            note_title: row.note_title,
            file_path: row.file_path,
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn set_card_suspended(
    state: State<'_, AppState>,
    note_id: String,
    card_id: String,
    suspended: bool,
) -> AppResult<bool> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let mut file = load_note_cards_file(&vault_root, &note_id)?;
    let mut found = false;
    for group in &mut file.groups {
        if let Some(card) = group.cards.iter_mut().find(|c| c.card_id == card_id) {
            card.suspended = suspended;
            found = true;
            break;
        }
    }
    if !found {
        return Err(AppError::InvalidPath(format!("Card not found: {card_id}")));
    }
    save_note_cards_file(&vault_root, &note_id, &file)?;
    let cfg = VaultConfig::load(&vault_root)?;
    let _ = replay_srs_into_db(&vault_root, &db, &cfg.fsrs).await?;
    Ok(suspended)
}

#[tauri::command]
pub async fn get_srs_stats(
    state: State<'_, AppState>,
    tag_prefix: Option<String>,
) -> AppResult<SrsStats> {
    let db = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.db.clone()
    };
    let now = now_unix_secs();
    db.get_srs_stats(tag_prefix, now).await
}

#[tauri::command]
pub async fn get_due_cards(
    state: State<'_, AppState>,
    tag_prefix: Option<String>,
) -> AppResult<Vec<DueCardDto>> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let now = now_unix_secs();
    let due: Vec<DueCardView> = db.get_due_cards(tag_prefix, now).await?;

    let out = due
        .into_iter()
        .map(|d| {
            let st = FsrsState {
                state: d.card.state,
                stability: d.card.stability,
                difficulty: d.card.difficulty,
                due_timestamp: d.card.due_timestamp,
                last_review_timestamp: d.card.last_review_timestamp,
                elapsed_days: d.card.elapsed_days,
                scheduled_days: d.card.scheduled_days,
                reps: d.card.reps,
                lapses: d.card.lapses,
            };
            let preview_intervals_secs = preview_intervals_secs(st, now, &cfg.fsrs);
            DueCardDto {
                card: d.card,
                note_title: d.note_title,
                file_path: d.file_path,
                preview_intervals_secs,
            }
        })
        .collect();
    Ok(out)
}

#[tauri::command]
pub async fn submit_card_review(
    state: State<'_, AppState>,
    card_id: String,
    rating: u8,
    duration_ms: i64,
) -> AppResult<CardRecord> {
    let (vault_root, db) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone())
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let mut card = db
        .get_card(card_id.clone())
        .await?
        .ok_or_else(|| AppError::Runner(format!("Card not found: {card_id}")))?;

    let now = now_unix_secs();
    let prev = FsrsState {
        state: card.state,
        stability: card.stability,
        difficulty: card.difficulty,
        due_timestamp: card.due_timestamp,
        last_review_timestamp: card.last_review_timestamp,
        elapsed_days: card.elapsed_days,
        scheduled_days: card.scheduled_days,
        reps: card.reps,
        lapses: card.lapses,
    };
    let next = schedule_review(prev, rating, now, &cfg.fsrs);

    let rev = RevlogRecord {
        rev_id: Uuid::now_v7().to_string(),
        card_id: card.card_id.clone(),
        review_time: now,
        rating: rating as i64,
        duration_ms: duration_ms.max(0),
        prev_state: prev.state,
        elapsed_days: next.elapsed_days,
        scheduled_days: next.scheduled_days,
        prev_stability: prev.stability,
        prev_difficulty: prev.difficulty,
    };

    // 1. Durable append-only JSONL write first
    append_revlog_jsonl(&vault_root, &rev)?;

    // 2. Update local SQLite index
    card.state = next.state;
    card.stability = next.stability;
    card.difficulty = next.difficulty;
    card.due_timestamp = next.due_timestamp;
    card.last_review_timestamp = next.last_review_timestamp;
    card.elapsed_days = next.elapsed_days;
    card.scheduled_days = next.scheduled_days;
    card.reps = next.reps;
    card.lapses = next.lapses;

    db.insert_revlog(rev).await?;
    db.upsert_card(card.clone()).await?;
    Ok(card)
}

#[tauri::command]
pub async fn get_graph_data(state: State<'_, AppState>) -> AppResult<GraphData> {
    let db = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.db.clone()
    };
    db.get_graph_data(now_unix_secs()).await
}

// --- Phase 4: Native PDF Reader, Cropping & Dual-Path OCR ---

#[derive(Debug, Serialize)]
pub struct PdfCropResult {
    pub directive: String,
    pub rel_aux_path: String,
    pub abs_path: String,
}

#[derive(Debug, Serialize)]
pub struct PdfOcrResult {
    pub text: String,
    pub source: String, // "pdf_text_layer" | "vision_ocr" | "vision_latex_ocr"
}

fn resolve_pdf_path_in_vault(vault_root: &Path, pdf_ref: &str) -> AppResult<(String, PathBuf)> {
    let rel = normalize_rel_path(pdf_ref);
    if let Ok(direct) = resolve_safe_vault_path(vault_root, &rel) {
        if direct.is_file() {
            return Ok((rel, direct));
        }
    }
    // Fallback: match by bare filename anywhere inside vault (excluding .system)
    let target_name = Path::new(&rel)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&rel)
        .to_lowercase();
    for entry in WalkDir::new(vault_root)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".system" && name != ".git" && name != "node_modules"
        })
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_file()
            && entry.file_name().to_string_lossy().to_lowercase() == target_name
        {
            let found_rel = to_rel_path(vault_root, entry.path())?;
            return Ok((found_rel, entry.path().to_path_buf()));
        }
    }
    Err(AppError::InvalidPath(format!("PDF not found in vault: {pdf_ref}")))
}

fn deterministic_pdf_crop_rel(pdf_rel: &str, page_1based: u16, rect: [f32; 4]) -> String {
    let key = format!(
        "{pdf_rel}#p={page_1based}&rect={:.4},{:.4},{:.4},{:.4}",
        rect[0], rect[1], rect[2], rect[3]
    );
    let hash = &sha256_bytes(key.as_bytes())[..12];
    format!("assets/pdf_{hash}.webp")
}

#[tauri::command]
pub async fn list_pdfs(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let mut pdfs = Vec::new();
    for entry in WalkDir::new(&vault_root)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            name != ".system" && name != ".git" && name != "node_modules"
        })
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_file() {
            let is_pdf = entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("pdf"))
                .unwrap_or(false);
            if is_pdf {
                if let Ok(rel) = to_rel_path(&vault_root, entry.path()) {
                    pdfs.push(rel);
                }
            }
        }
    }
    pdfs.sort();
    Ok(pdfs)
}

#[tauri::command]
pub async fn open_pdf(state: State<'_, AppState>, file_path: String) -> AppResult<PdfDocInfo> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let custom_lib = VaultConfig::load(&vault_root)
        .ok()
        .map(|c| c.pdf.pdfium_lib_path)
        .filter(|s| !s.is_empty());
    state.pdf.get_info(abs, rel, custom_lib).await
}

#[tauri::command]
pub async fn render_pdf_page(
    state: State<'_, AppState>,
    file_path: String,
    page: u16,
    width_px: u32,
) -> AppResult<tauri::ipc::Response> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (_, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let custom_lib = VaultConfig::load(&vault_root)
        .ok()
        .map(|c| c.pdf.pdfium_lib_path)
        .filter(|s| !s.is_empty());
    let page_idx = page.saturating_sub(1);
    // generation = 0 so concurrent visible pages in continuous scroll do not cancel each other
    let png = state
        .pdf
        .render_page_png(abs, page_idx, width_px, 0, custom_lib)
        .await?;
    Ok(tauri::ipc::Response::new(png))
}

#[tauri::command]
pub async fn crop_pdf_region(
    state: State<'_, AppState>,
    note_id: String,
    file_path: String,
    page: u16,
    rect: [f32; 4],
) -> AppResult<PdfCropResult> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let custom_lib = VaultConfig::load(&vault_root)
        .ok()
        .map(|c| c.pdf.pdfium_lib_path)
        .filter(|s| !s.is_empty());
    let rel_aux_path = deterministic_pdf_crop_rel(&rel, page, rect);
    let out_webp = vault_root
        .join(".system/aux")
        .join(&note_id)
        .join(&rel_aux_path);

    let _ = state
        .pdf
        .crop_region(
            abs,
            page.saturating_sub(1),
            rect,
            Some(out_webp.clone()),
            custom_lib,
        )
        .await?;

    let directive = format!(
        "![[pdf:{rel}#p={page}&rect={:.4},{:.4},{:.4},{:.4}]]",
        rect[0], rect[1], rect[2], rect[3]
    );
    Ok(PdfCropResult {
        directive,
        rel_aux_path,
        abs_path: out_webp.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn resolve_pdf_crop_image(
    state: State<'_, AppState>,
    note_id: String,
    file_path: String,
    page: u16,
    rect: [f32; 4],
) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let rel_aux_path = deterministic_pdf_crop_rel(&rel, page, rect);
    let out_webp = vault_root
        .join(".system/aux")
        .join(&note_id)
        .join(&rel_aux_path);

    if !out_webp.exists() {
        let custom_lib = VaultConfig::load(&vault_root)
            .ok()
            .map(|c| c.pdf.pdfium_lib_path)
            .filter(|s| !s.is_empty());
        let _ = state
            .pdf
            .crop_region(
                abs,
                page.saturating_sub(1),
                rect,
                Some(out_webp.clone()),
                custom_lib,
            )
            .await?;
    }

    Ok(out_webp.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn ocr_pdf_region(
    state: State<'_, AppState>,
    file_path: String,
    page: u16,
    rect: [f32; 4],
    mode: String, // "text" | "latex"
) -> AppResult<PdfOcrResult> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (_, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let (rel, _) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let cfg = VaultConfig::load(&vault_root)?;
    let custom_lib = if cfg.pdf.pdfium_lib_path.is_empty() {
        None
    } else {
        Some(cfg.pdf.pdfium_lib_path.clone())
    };
    let page_idx = page.saturating_sub(1);

    // Native-first text extraction for digital PDFs
    if mode != "latex" {
        if let Ok(native_text) = state
            .pdf
            .extract_text(abs.clone(), page_idx, rect, custom_lib.clone())
            .await
        {
            if !native_text.trim().is_empty() {
                return Ok(PdfOcrResult {
                    text: native_text,
                    source: "pdf_text_layer".to_string(),
                });
            }
        }

        // Fallback to local full-PDF OCR spans if available for this page
        if let Some(ocr_spans) = read_ocr_page_spans(&vault_root, &rel, page) {
            let matched: Vec<String> = ocr_spans
                .into_iter()
                .filter(|s| {
                    let cx = (s.rect[0] + s.rect[2]) * 0.5;
                    let cy = (s.rect[1] + s.rect[3]) * 0.5;
                    cx >= rect[0] && cx <= rect[2] && cy >= rect[1] && cy <= rect[3]
                })
                .map(|s| s.text)
                .collect();
            let joined = matched.join(" ");
            if !joined.trim().is_empty() {
                return Ok(PdfOcrResult {
                    text: joined,
                    source: "local_ocr_cache".to_string(),
                });
            }
        }
    }

    // Crop high-DPI PNG and route to vision-capable LLM OCR
    let png_bytes = state
        .pdf
        .crop_region(abs, page_idx, rect, None, custom_lib)
        .await?;
    let text = ai::request_vision_ocr(&cfg.ai, &png_bytes, &mode).await?;
    Ok(PdfOcrResult {
        text,
        source: if mode == "latex" {
            "vision_latex_ocr".to_string()
        } else {
            "vision_ocr".to_string()
        },
    })
}

#[tauri::command]
pub async fn get_pdf_page_text_spans(
    state: State<'_, AppState>,
    file_path: String,
    page: u16,
    source_mode: Option<String>, // "auto" | "native" | "ocr"
) -> AppResult<Vec<PdfTextSpan>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let mode = source_mode.as_deref().unwrap_or("auto");

    if mode == "ocr" {
        return Ok(read_ocr_page_spans(&vault_root, &rel, page).unwrap_or_default());
    }

    let custom_lib = VaultConfig::load(&vault_root)
        .ok()
        .map(|c| c.pdf.pdfium_lib_path)
        .filter(|s| !s.is_empty());
    let native_spans = state
        .pdf
        .get_page_text_spans(abs, page.saturating_sub(1), custom_lib)
        .await?;

    if !native_spans.is_empty() || mode == "native" {
        return Ok(native_spans);
    }

    Ok(read_ocr_page_spans(&vault_root, &rel, page).unwrap_or_default())
}

#[tauri::command]
pub async fn check_pdf_ocr_env(
    state: State<'_, AppState>,
    python_path: Option<String>,
) -> AppResult<PdfOcrEnvStatus> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let mut pdf_cfg = VaultConfig::load(&vault_root)?.pdf;
    if let Some(p) = python_path {
        pdf_cfg.python_path = p;
    }
    Ok(check_ocr_environment(&vault_root, &pdf_cfg).await)
}

#[tauri::command]
pub async fn start_pdf_ocr(
    app: AppHandle,
    state: State<'_, AppState>,
    file_path: String,
    engine: Option<String>,
    force: Option<bool>,
) -> AppResult<PdfOcrManifest> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, abs) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let cfg = VaultConfig::load(&vault_root)?;
    let chosen_engine = engine
        .filter(|e| !e.trim().is_empty())
        .unwrap_or_else(|| cfg.pdf.ocr_engine.clone());
    let chosen_engine = if chosen_engine == "marker" {
        "marker".to_string()
    } else {
        "paddleocr".to_string()
    };

    state
        .pdf_ocr
        .start_job(
            app,
            vault_root,
            state.pdf.clone(),
            rel,
            abs,
            cfg.pdf,
            chosen_engine,
            force.unwrap_or(false),
        )
        .await
}

#[tauri::command]
pub async fn cancel_pdf_ocr(state: State<'_, AppState>, file_path: String) -> AppResult<()> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, _) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    state.pdf_ocr.cancel(&rel).await
}

#[tauri::command]
pub async fn get_pdf_ocr_status(
    state: State<'_, AppState>,
    file_path: String,
) -> AppResult<Option<PdfOcrManifest>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, _) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let mut manifest = read_ocr_manifest(&vault_root, &rel);
    if let Some(ref mut m) = manifest {
        if m.status == "running" && !state.pdf_ocr.is_running(&rel).await {
            m.status = if m.pages_completed > 0 {
                "partial".to_string()
            } else {
                "error".to_string()
            };
        }
    }
    Ok(manifest)
}

#[tauri::command]
pub async fn export_pdf_ocr_note(
    state: State<'_, AppState>,
    file_path: String,
) -> AppResult<NoteSummary> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let (rel, _) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let md_src = ocr_cache_dir(&vault_root, &rel).join("ocr_output.md");
    if !md_src.exists() {
        return Err(AppError::Runner(
            "No OCR Markdown output found. Run full-PDF OCR first.".into(),
        ));
    }
    let body = std::fs::read_to_string(&md_src)?;

    let pdf_path = Path::new(&rel);
    let stem = pdf_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Document");
    let parent = pdf_path
        .parent()
        .map(|p| normalize_rel_path(&p.to_string_lossy()))
        .unwrap_or_default();

    let mut candidate_rel = if parent.is_empty() {
        format!("{stem} (OCR).md")
    } else {
        format!("{parent}/{stem} (OCR).md")
    };
    let mut suffix = 2usize;
    while resolve_safe_vault_path(&vault_root, &candidate_rel)?.exists() {
        candidate_rel = if parent.is_empty() {
            format!("{stem} (OCR {suffix}).md")
        } else {
            format!("{parent}/{stem} (OCR {suffix}).md")
        };
        suffix += 1;
    }

    let full = resolve_safe_vault_path(&vault_root, &candidate_rel)?;
    let note_id = ensure_hierarchical_note_id(&vault_root, &candidate_rel, None)?;
    let content = format!(
        "---\nid: {note_id}\ntags: [ocr]\n---\n\n# {stem} (OCR)\n\nSource: [[{rel}]]\n\n{body}"
    );
    echo_guard.record(&candidate_rel, &content);
    atomic_write(&full, content.as_bytes())?;

    let parsed = parse_note(&candidate_rel, &content, &note_id);
    let mtime = file_mtime_secs(&full);
    let tags = parsed.tags.clone();
    let final_title = parsed.title.clone();

    db.upsert_note(UpsertNotePayload {
        note_id: note_id.clone(),
        file_path: candidate_rel.clone(),
        mtime,
        parsed,
    })
    .await?;

    Ok(NoteSummary {
        note_id,
        parent_note_id: None,
        icon: None,
        cover: None,
        sync_group: None,
        sync_primary: false,
        file_path: candidate_rel,
        title: final_title,
        mtime,
        tags,
    })
}

// --- PDF Annotations (Highlights & Text Boxes) & Lightweight Detached Tab Windows ---

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct PdfAnnotation {
    pub id: String,
    pub kind: String, // "highlight" | "textbox"
    pub page: u16,
    #[serde(default)]
    pub rect: Option<[f32; 4]>, // for highlight [x1, y1, x2, y2]
    #[serde(default)]
    pub x: Option<f32>, // for textbox
    #[serde(default)]
    pub y: Option<f32>,
    #[serde(default)]
    pub width: Option<f32>,
    #[serde(default)]
    pub text: Option<String>,
    pub color: String,
}

fn pdf_annotations_path(vault_root: &Path, pdf_rel: &str) -> PathBuf {
    let hash = &sha256_bytes(normalize_rel_path(pdf_rel).as_bytes())[..16];
    vault_root
        .join(".system/pdf_annotations")
        .join(format!("{hash}.json"))
}

#[tauri::command]
pub async fn get_pdf_annotations(
    state: State<'_, AppState>,
    file_path: String,
) -> AppResult<Vec<PdfAnnotation>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, _) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let path = pdf_annotations_path(&vault_root, &rel);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)?;
    let list: Vec<PdfAnnotation> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(list)
}

#[tauri::command]
pub async fn save_pdf_annotations(
    state: State<'_, AppState>,
    file_path: String,
    annotations: Vec<PdfAnnotation>,
) -> AppResult<()> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let (rel, _) = resolve_pdf_path_in_vault(&vault_root, &file_path)?;
    let path = pdf_annotations_path(&vault_root, &rel);
    let json = serde_json::to_string_pretty(&annotations)
        .map_err(|e| AppError::Runner(format!("Failed to serialize annotations: {e}")))?;
    atomic_write(&path, json.as_bytes())?;
    Ok(())
}

/// Opens a lightweight dedicated window solely for reading/editing a single tab (note or PDF).
/// Shares the exact same single Rust backend/AppState — not a separate app instance.
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct TagGraphConfig {
    #[serde(default)]
    pub custom_tags: Vec<String>,
    #[serde(default)]
    pub tag_colors: std::collections::HashMap<String, String>,
    #[serde(default = "default_line_style")]
    pub line_style: String, // "solid" | "dashed" | "curved"
    #[serde(default = "default_link_distance")]
    pub link_distance: f64,
    #[serde(default = "default_charge_strength")]
    pub charge_strength: f64,
}

fn default_line_style() -> String {
    "solid".to_string()
}

fn default_link_distance() -> f64 {
    115.0
}

fn default_charge_strength() -> f64 {
    -280.0
}

impl Default for TagGraphConfig {
    fn default() -> Self {
        Self {
            custom_tags: Vec::new(),
            tag_colors: std::collections::HashMap::new(),
            line_style: default_line_style(),
            link_distance: default_link_distance(),
            charge_strength: default_charge_strength(),
        }
    }
}

fn load_tag_graph_config(vault_root: &Path) -> AppResult<TagGraphConfig> {
    let path = vault_root.join(".system/tag_config.json");
    if !path.exists() {
        return Ok(TagGraphConfig::default());
    }
    let raw = std::fs::read_to_string(&path)?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn write_tag_graph_config(vault_root: &Path, cfg: &TagGraphConfig) -> AppResult<()> {
    let path = vault_root.join(".system/tag_config.json");
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| AppError::Runner(format!("Failed to serialize tag_config.json: {e}")))?;
    atomic_write(&path, json.as_bytes())
}

#[tauri::command]
pub async fn get_tag_graph_config(state: State<'_, AppState>) -> AppResult<TagGraphConfig> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    load_tag_graph_config(&vault_root)
}

#[tauri::command]
pub async fn save_tag_graph_config(
    state: State<'_, AppState>,
    config: TagGraphConfig,
) -> AppResult<TagGraphConfig> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    write_tag_graph_config(&vault_root, &config)?;
    Ok(config)
}

#[tauri::command]
pub async fn delete_tag(
    state: State<'_, AppState>,
    tag_path: String,
) -> AppResult<TagGraphConfig> {
    let (vault_root, db, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.db.clone(), s.echo_guard.clone())
    };
    let clean = tag_path
        .trim()
        .trim_start_matches('#')
        .trim_matches('/')
        .to_lowercase();
    if clean.is_empty() {
        return Err(AppError::InvalidPath("Tag cannot be empty".into()));
    }

    let mut cfg = load_tag_graph_config(&vault_root)?;
    let matches_target = |t: &str| t == clean || t.starts_with(&format!("{clean}/"));
    cfg.custom_tags.retain(|t| !matches_target(&t.to_lowercase()));
    cfg.tag_colors.retain(|k, _| !matches_target(&k.to_lowercase()));
    write_tag_graph_config(&vault_root, &cfg)?;

    // Also strip this tag (and its subtags) from any notes currently carrying it
    let tagged_notes = db.list_notes(Some(clean.clone())).await?;
    for n in tagged_notes {
        if let Ok(full) = resolve_safe_vault_path(&vault_root, &n.file_path) {
            if let Ok(raw) = std::fs::read_to_string(&full) {
                let next_tags: Vec<String> = n
                    .tags
                    .into_iter()
                    .filter(|t| !matches_target(&t.to_lowercase()))
                    .collect();
                let updated = update_frontmatter_tags(&raw, &next_tags);
                echo_guard.record(&n.file_path, &updated);
                let _ = atomic_write(&full, updated.as_bytes());
                let parsed = parse_note(&n.file_path, &updated, &n.note_id);
                let _ = db
                    .upsert_note(UpsertNotePayload {
                        note_id: n.note_id,
                        file_path: n.file_path,
                        mtime: file_mtime_secs(&full),
                        parsed,
                    })
                    .await;
            }
        }
    }

    Ok(cfg)
}

#[tauri::command]
pub async fn create_tag(
    state: State<'_, AppState>,
    tag_path: String,
    color: Option<String>,
) -> AppResult<TagGraphConfig> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let clean = tag_path
        .trim()
        .trim_start_matches('#')
        .trim_matches('/')
        .to_lowercase();
    if clean.is_empty() {
        return Err(AppError::InvalidPath("Tag name cannot be empty".into()));
    }
    let mut cfg = load_tag_graph_config(&vault_root)?;
    if !cfg.custom_tags.contains(&clean) {
        cfg.custom_tags.push(clean.clone());
        cfg.custom_tags.sort();
    }
    if let Some(c) = color.filter(|s| !s.trim().is_empty()) {
        cfg.tag_colors.insert(clean, c.trim().to_string());
    }
    write_tag_graph_config(&vault_root, &cfg)?;
    Ok(cfg)
}

#[tauri::command]
pub async fn detach_tab_window(
    app: AppHandle,
    kind: String, // "note" | "pdf"
    file_path: String,
    title: String,
    page: Option<u16>,
) -> AppResult<()> {
    let label = format!("detached-{}", &Uuid::now_v7().simple().to_string()[..10]);
    let encoded_path: String = file_path
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect();
    let page_q = page.map(|p| format!("&page={p}")).unwrap_or_default();
    let url = format!("index.html?detached=1&kind={kind}&path={encoded_path}{page_q}");

    tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App(url.into()))
        .title(format!("{title} — Atenas"))
        .inner_size(920.0, 740.0)
        .min_inner_size(480.0, 400.0)
        .build()
        .map_err(|e| AppError::Runner(format!("Failed to open detached window: {e}")))?;
    Ok(())
}

#[tauri::command]
pub async fn list_canvases(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let mut out = Vec::new();
    for entry in walkdir::WalkDir::new(&vault_root)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            if e.depth() == 0 {
                return true;
            }
            !matches!(name.as_ref(), ".system" | ".aux" | ".trash" | ".git")
                && !name.starts_with('.')
        })
        .flatten()
    {
        if entry.file_type().is_file() {
            let is_canvas = entry
                .path()
                .extension()
                .and_then(|s| s.to_str())
                .map(|ext| ext.eq_ignore_ascii_case("canvas"))
                .unwrap_or(false);
            if is_canvas {
                if let Ok(rel) = entry.path().strip_prefix(&vault_root) {
                    out.push(normalize_rel_path(&rel.to_string_lossy()));
                }
            }
        }
    }
    out.sort();
    Ok(out)
}

#[tauri::command]
pub async fn create_canvas(
    state: State<'_, AppState>,
    rel_path: String,
) -> AppResult<String> {
    let (vault_root, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.echo_guard.clone())
    };
    let mut clean = normalize_rel_path(&rel_path);
    if clean.is_empty() {
        return Err(AppError::InvalidPath("Canvas path cannot be empty".into()));
    }
    if !clean.to_lowercase().ends_with(".canvas") {
        clean.push_str(".canvas");
    }
    let full = resolve_safe_vault_path(&vault_root, &clean)?;
    if full.exists() {
        return Err(AppError::InvalidPath(format!("Canvas already exists: {clean}")));
    }
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let initial = "{\n  \"nodes\": [],\n  \"edges\": []\n}\n";
    echo_guard.record(&clean, initial);
    atomic_write(&full, initial.as_bytes())?;
    Ok(clean)
}

#[tauri::command]
pub async fn read_canvas(
    state: State<'_, AppState>,
    file_path: String,
) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let clean = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &clean)?;
    if !full.exists() {
        return Err(AppError::InvalidPath(format!("Canvas not found: {clean}")));
    }
    let raw = std::fs::read_to_string(&full)?;
    if raw.trim().is_empty() {
        return Ok("{\"nodes\":[],\"edges\":[]}".to_string());
    }
    Ok(raw)
}

#[tauri::command]
pub async fn save_canvas(
    state: State<'_, AppState>,
    file_path: String,
    content: String,
) -> AppResult<()> {
    let (vault_root, echo_guard) = {
        let guard = state.session.lock().await;
        let s = guard.as_ref().ok_or(AppError::NoVaultOpen)?;
        (s.vault_root.clone(), s.echo_guard.clone())
    };
    let clean = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &clean)?;
    // Validate JSON Canvas payload before writing
    let _: serde_json::Value = serde_json::from_str(&content)
        .map_err(|e| AppError::InvalidPath(format!("Invalid JSON Canvas data: {e}")))?;
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent)?;
    }
    echo_guard.record(&clean, &content);
    atomic_write(&full, content.as_bytes())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_canvas(
    state: State<'_, AppState>,
    file_path: String,
) -> AppResult<()> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let clean = normalize_rel_path(&file_path);
    let full = resolve_safe_vault_path(&vault_root, &clean)?;
    if !full.exists() {
        return Ok(());
    }
    let trash_dir = vault_root.join(".trash");
    std::fs::create_dir_all(&trash_dir)?;
    let fname = full
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "canvas.canvas".to_string());
    let dest = trash_dir.join(format!("{}_{fname}", Uuid::now_v7().simple()));
    std::fs::rename(&full, &dest)?;
    Ok(())
}

// =========================================================================
// AI Review Agents, Hidden Note Reviews & AI-Backed Card Evaluation
// =========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiAgent {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HiddenAiReview {
    pub id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub provider: String,
    pub model: String,
    pub instructions: String,
    pub output_md: String,
    pub created_at: i64,
}

fn default_ai_agents(default_provider: &str, default_model: &str) -> Vec<AiAgent> {
    let prov = if default_provider.trim().is_empty() {
        "openai"
    } else {
        default_provider.trim()
    };
    let mdl = if default_model.trim().is_empty() {
        "gpt-4o-mini"
    } else {
        default_model.trim()
    };
    vec![
        AiAgent {
            id: "clarity_rigor".to_string(),
            name: "Proof & Clarity Reviewer".to_string(),
            provider: prov.to_string(),
            model: mdl.to_string(),
            prompt: "Review this study note for mathematical/conceptual rigor, missing steps, edge cases, and clarity. Suggest concrete improvements in clean Markdown + $LaTeX$.".to_string(),
        },
        AiAgent {
            id: "active_recall_coach".to_string(),
            name: "Exam & Recall Coach".to_string(),
            provider: prov.to_string(),
            model: mdl.to_string(),
            prompt: "Summarize the key ideas of this note, identify likely blind spots, and propose 3-5 challenging self-test questions using Markdown + $LaTeX$.".to_string(),
        },
    ]
}

fn load_ai_agents_file(vault_root: &Path, cfg: &VaultConfig) -> AppResult<Vec<AiAgent>> {
    let path = vault_root.join(".system/ai_agents.json");
    if !path.exists() {
        let defaults = default_ai_agents(&cfg.ai.provider, &cfg.ai.model);
        let body = serde_json::to_string_pretty(&defaults)
            .map_err(|e| AppError::Runner(format!("Serialize agents failed: {e}")))?;
        atomic_write(&path, body.as_bytes())?;
        return Ok(defaults);
    }
    let raw = std::fs::read_to_string(&path)?;
    let list: Vec<AiAgent> = serde_json::from_str(&raw)
        .map_err(|e| AppError::Runner(format!("Invalid ai_agents.json: {e}")))?;
    Ok(list)
}

fn save_ai_agents_file(vault_root: &Path, agents: &[AiAgent]) -> AppResult<()> {
    let path = vault_root.join(".system/ai_agents.json");
    let body = serde_json::to_string_pretty(agents)
        .map_err(|e| AppError::Runner(format!("Serialize agents failed: {e}")))?;
    atomic_write(&path, body.as_bytes())
}

fn load_hidden_reviews_file(vault_root: &Path, note_id: &str) -> AppResult<Vec<HiddenAiReview>> {
    let path = vault_root
        .join(".system/aux")
        .join(note_id)
        .join("ai_reviews.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path)?;
    let list: Vec<HiddenAiReview> = serde_json::from_str(&raw)
        .map_err(|e| AppError::Runner(format!("Invalid ai_reviews.json: {e}")))?;
    Ok(list)
}

fn save_hidden_reviews_file(
    vault_root: &Path,
    note_id: &str,
    reviews: &[HiddenAiReview],
) -> AppResult<()> {
    let path = vault_root
        .join(".system/aux")
        .join(note_id)
        .join("ai_reviews.json");
    let body = serde_json::to_string_pretty(reviews)
        .map_err(|e| AppError::Runner(format!("Serialize ai_reviews.json: {e}")))?;
    atomic_write(&path, body.as_bytes())
}

#[tauri::command]
pub async fn list_ai_agents(state: State<'_, AppState>) -> AppResult<Vec<AiAgent>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    load_ai_agents_file(&vault_root, &cfg)
}

#[tauri::command]
pub async fn save_ai_agent(
    state: State<'_, AppState>,
    agent: AiAgent,
) -> AppResult<Vec<AiAgent>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let mut agents = load_ai_agents_file(&vault_root, &cfg)?;
    let mut clean = agent;
    if clean.id.trim().is_empty() {
        clean.id = Uuid::now_v7().simple().to_string()[..10].to_string();
    }
    if clean.name.trim().is_empty() {
        return Err(AppError::InvalidPath("Agent name cannot be empty".into()));
    }
    if clean.model.trim().is_empty() {
        return Err(AppError::InvalidPath("Agent model cannot be empty".into()));
    }
    if let Some(pos) = agents.iter().position(|a| a.id == clean.id) {
        agents[pos] = clean;
    } else {
        agents.push(clean);
    }
    save_ai_agents_file(&vault_root, &agents)?;
    Ok(agents)
}

#[tauri::command]
pub async fn delete_ai_agent(
    state: State<'_, AppState>,
    agent_id: String,
) -> AppResult<Vec<AiAgent>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let mut agents = load_ai_agents_file(&vault_root, &cfg)?;
    agents.retain(|a| a.id != agent_id);
    save_ai_agents_file(&vault_root, &agents)?;
    Ok(agents)
}

#[tauri::command]
pub async fn list_hidden_ai_reviews(
    state: State<'_, AppState>,
    note_id: String,
) -> AppResult<Vec<HiddenAiReview>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    load_hidden_reviews_file(&vault_root, &note_id)
}

#[tauri::command]
pub async fn delete_hidden_ai_review(
    state: State<'_, AppState>,
    note_id: String,
    review_id: String,
) -> AppResult<Vec<HiddenAiReview>> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let mut reviews = load_hidden_reviews_file(&vault_root, &note_id)?;
    reviews.retain(|r| r.id != review_id);
    save_hidden_reviews_file(&vault_root, &note_id, &reviews)?;
    Ok(reviews)
}

#[tauri::command]
pub async fn run_ai_note_review(
    state: State<'_, AppState>,
    note_id: String,
    file_path: String,
    agent_id: String,
    instructions: String,
    excerpt: Option<String>,
) -> AppResult<HiddenAiReview> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let agents = load_ai_agents_file(&vault_root, &cfg)?;
    let agent = agents
        .into_iter()
        .find(|a| a.id == agent_id)
        .ok_or_else(|| AppError::InvalidPath(format!("AI agent not found: {agent_id}")))?;

    let target_text = match excerpt.filter(|s| !s.trim().is_empty()) {
        Some(ex) => ex,
        None => {
            let clean_rel = normalize_rel_path(&file_path);
            let full = resolve_safe_vault_path(&vault_root, &clean_rel)?;
            std::fs::read_to_string(&full)?
        }
    };

    let extra = instructions.trim();
    let user_prompt = if extra.is_empty() {
        format!("Review the following note:\n\n---\n{target_text}\n---")
    } else {
        format!(
            "Additional review instructions: {extra}\n\nNote content:\n---\n{target_text}\n---"
        )
    };

    let base_url = if agent.provider.eq_ignore_ascii_case(&cfg.ai.provider) {
        cfg.ai.base_url.as_str()
    } else {
        ""
    };
    let output_md = ai::request_chat_completion(
        &agent.provider,
        &agent.model,
        base_url,
        &agent.prompt,
        &user_prompt,
        0.2,
    )
    .await?;

    let entry = HiddenAiReview {
        id: Uuid::now_v7().simple().to_string()[..12].to_string(),
        agent_id: agent.id,
        agent_name: agent.name,
        provider: agent.provider,
        model: agent.model,
        instructions: extra.to_string(),
        output_md,
        created_at: now_unix_secs(),
    };

    let mut reviews = load_hidden_reviews_file(&vault_root, &note_id)?;
    reviews.insert(0, entry.clone());
    save_hidden_reviews_file(&vault_root, &note_id, &reviews)?;
    Ok(entry)
}

#[tauri::command]
pub async fn run_ai_prompt(
    state: State<'_, AppState>,
    provider: String,
    model: String,
    prompt: String,
    system_prompt: Option<String>,
) -> AppResult<String> {
    let vault_root = {
        let guard = state.session.lock().await;
        guard.as_ref().ok_or(AppError::NoVaultOpen)?.vault_root.clone()
    };
    let cfg = VaultConfig::load(&vault_root)?;
    let prov = if provider.trim().is_empty() {
        cfg.ai.provider.clone()
    } else {
        provider.trim().to_string()
    };
    let mdl = if model.trim().is_empty() {
        cfg.ai.model.clone()
    } else {
        model.trim().to_string()
    };
    let base_url = if prov.eq_ignore_ascii_case(&cfg.ai.provider) {
        cfg.ai.base_url.as_str()
    } else {
        ""
    };
    let sys = system_prompt.unwrap_or_else(|| {
        "Respond clearly and concisely in Markdown + $LaTeX$ where appropriate.".to_string()
    });
    ai::request_chat_completion(&prov, &mdl, base_url, &sys, &prompt, 0.2).await
}
