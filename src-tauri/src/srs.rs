use crate::config::FsrsConfig;
use crate::db::{CardRecord, DbHandle, RevlogRecord};
use crate::error::{AppError, AppResult};
use crate::fsrs::{schedule_review, FsrsState};
use crate::vault::atomic_write;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardItemFile {
    pub card_id: String,
    pub local_key: String,
    pub front_md: String,
    pub back_md: String,
    #[serde(default)]
    pub suspended: bool,
    #[serde(default)]
    pub is_ai: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardGroupFile {
    pub group_id: String,
    pub prompt_hash: String,
    #[serde(default)]
    pub source_excerpt: String,
    #[serde(default)]
    pub cards: Vec<CardItemFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct NoteCardsFile {
    #[serde(default)]
    pub groups: Vec<CardGroupFile>,
}

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn get_or_create_device_id(vault_root: &Path) -> AppResult<String> {
    let path = vault_root.join(".system/local/device_id");
    if path.exists() {
        let id = std::fs::read_to_string(&path)?.trim().to_string();
        if !id.is_empty() {
            return Ok(id);
        }
    }
    let id = Uuid::now_v7().simple().to_string()[..12].to_string();
    atomic_write(&path, id.as_bytes())?;
    Ok(id)
}

pub fn load_note_cards_file(vault_root: &Path, note_id: &str) -> AppResult<NoteCardsFile> {
    let path = vault_root.join(".system/aux").join(note_id).join("cards.json");
    if !path.exists() {
        return Ok(NoteCardsFile::default());
    }
    let raw = std::fs::read_to_string(&path)?;
    let parsed: NoteCardsFile = serde_json::from_str(&raw)
        .map_err(|e| AppError::Runner(format!("Invalid cards.json for {note_id}: {e}")))?;
    Ok(parsed)
}

pub fn save_note_cards_file(
    vault_root: &Path,
    note_id: &str,
    file: &NoteCardsFile,
) -> AppResult<()> {
    let path = vault_root.join(".system/aux").join(note_id).join("cards.json");
    let json = serde_json::to_string_pretty(file)
        .map_err(|e| AppError::Runner(format!("Failed to serialize cards.json: {e}")))?;
    atomic_write(&path, json.as_bytes())
}

pub fn append_revlog_jsonl(vault_root: &Path, entry: &RevlogRecord) -> AppResult<()> {
    let device_id = get_or_create_device_id(vault_root)?;
    let srs_dir = vault_root.join(".system/srs");
    std::fs::create_dir_all(&srs_dir)?;
    let log_path = srs_dir.join(format!("revlog-{device_id}.jsonl"));
    let line = serde_json::to_string(entry)
        .map_err(|e| AppError::Runner(format!("Failed to serialize revlog entry: {e}")))?;

    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)?;
    writeln!(file, "{line}")?;
    file.flush()?;
    Ok(())
}

/// Replays all durable `.system/aux/*/cards.json` and `.system/srs/revlog-*.jsonl` files
/// into SQLite deterministically without losing review history.
pub async fn replay_srs_into_db(
    vault_root: &Path,
    db: &DbHandle,
    fsrs_cfg: &FsrsConfig,
) -> AppResult<usize> {
    let existing_notes = db.list_notes(None).await?;
    let live_note_ids: HashSet<String> = existing_notes.into_iter().map(|n| n.note_id).collect();
    let now = now_unix_secs();

    // 1. Load all card definitions from `.system/aux/<note-id>/cards.json`
    let mut cards_map: HashMap<String, CardRecord> = HashMap::new();
    let aux_root = vault_root.join(".system/aux");
    if aux_root.exists() {
        for entry in WalkDir::new(&aux_root)
            .min_depth(2)
            .max_depth(2)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if entry.file_type().is_file() && entry.file_name() == "cards.json" {
                let Some(note_id) = entry
                    .path()
                    .parent()
                    .and_then(|p| p.file_name())
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_string())
                else {
                    continue;
                };
                if let Ok(file) = load_note_cards_file(vault_root, &note_id) {
                    let is_orphan = !live_note_ids.contains(&note_id);
                    for group in file.groups {
                        for c in group.cards {
                            let source_block_id = if is_orphan {
                                None
                            } else {
                                Some(format!("{note_id}::root"))
                            };
                            cards_map.insert(
                                c.card_id.clone(),
                                CardRecord {
                                    card_id: c.card_id,
                                    note_id: Some(note_id.clone()),
                                    source_block_id,
                                    local_key: c.local_key,
                                    prompt_hash: group.prompt_hash.clone(),
                                    front_md: c.front_md,
                                    back_md: c.back_md,
                                    state: 0,
                                    due_timestamp: now,
                                    last_review_timestamp: None,
                                    stability: 0.0,
                                    difficulty: 0.0,
                                    elapsed_days: 0,
                                    scheduled_days: 0,
                                    reps: 0,
                                    lapses: 0,
                                    suspended: c.suspended,
                                    is_ai: c.is_ai,
                                    orphaned_at: if is_orphan { Some(now) } else { None },
                                },
                            );
                        }
                    }
                }
            }
        }
    }

    // 2. Load all revlog-*.jsonl files and deduplicate by rev_id
    let mut revlogs_by_id: HashMap<String, RevlogRecord> = HashMap::new();
    let srs_dir = vault_root.join(".system/srs");
    if srs_dir.exists() {
        for entry in std::fs::read_dir(&srs_dir)? {
            let entry = entry?;
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("jsonl") {
                if let Ok(f) = std::fs::File::open(&path) {
                    let reader = BufReader::new(f);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(rec) = serde_json::from_str::<RevlogRecord>(trimmed) {
                            revlogs_by_id.insert(rec.rev_id.clone(), rec);
                        }
                    }
                }
            }
        }
    }

    let mut revlogs: Vec<RevlogRecord> = revlogs_by_id.into_values().collect();
    revlogs.sort_by_key(|r| (r.review_time, r.rev_id.clone()));

    // 3. Deterministic FSRS replay
    for rev in &revlogs {
        if let Some(card) = cards_map.get_mut(&rev.card_id) {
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
            let next = schedule_review(prev, rev.rating as u8, rev.review_time, fsrs_cfg);
            card.state = next.state;
            card.stability = next.stability;
            card.difficulty = next.difficulty;
            card.due_timestamp = next.due_timestamp;
            card.last_review_timestamp = next.last_review_timestamp;
            card.elapsed_days = next.elapsed_days;
            card.scheduled_days = next.scheduled_days;
            card.reps = next.reps;
            card.lapses = next.lapses;
        }
    }

    let cards: Vec<CardRecord> = cards_map.into_values().collect();
    let count = cards.len();
    db.hydrate_srs(cards, revlogs).await?;
    Ok(count)
}
