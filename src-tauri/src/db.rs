use crate::error::{AppError, AppResult};
use crate::fsrs::retrievability;
use crate::markdown::ParsedNote;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSummary {
    pub note_id: String,
    pub parent_note_id: Option<String>,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub sync_group: Option<String>,
    pub sync_primary: bool,
    pub file_path: String,
    pub title: String,
    pub mtime: i64,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub note_id: String,
    pub file_path: String,
    pub title: String,
    pub block_id: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagCount {
    pub tag_path: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteLinks {
    pub outgoing: Vec<LinkItem>,
    pub backlinks: Vec<LinkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkItem {
    pub note_id: Option<String>,
    pub file_path: Option<String>,
    pub title: String,
    pub edge_type: String,
    pub resolved: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CardRecord {
    pub card_id: String,
    pub note_id: Option<String>,
    pub source_block_id: Option<String>,
    pub local_key: String,
    pub prompt_hash: String,
    pub front_md: String,
    pub back_md: String,
    pub state: i64,
    pub due_timestamp: i64,
    pub last_review_timestamp: Option<i64>,
    pub stability: f64,
    pub difficulty: f64,
    pub elapsed_days: i64,
    pub scheduled_days: i64,
    pub reps: i64,
    pub lapses: i64,
    pub suspended: bool,
    #[serde(default)]
    pub is_ai: bool,
    pub orphaned_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevlogRecord {
    pub rev_id: String,
    pub card_id: String,
    pub review_time: i64,
    pub rating: i64,
    pub duration_ms: i64,
    pub prev_state: i64,
    pub elapsed_days: i64,
    pub scheduled_days: i64,
    pub prev_stability: f64,
    pub prev_difficulty: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DueCardView {
    pub card: CardRecord,
    pub note_title: String,
    pub file_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub file_path: Option<String>,
    pub resolved: bool,
    pub primary_tag: Option<String>,
    pub tags: Vec<String>,
    pub avg_retrievability: Option<f64>,
    pub card_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub edge_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone)]
pub struct UpsertNotePayload {
    pub note_id: String,
    pub file_path: String,
    pub mtime: i64,
    pub parsed: ParsedNote,
}

enum DbCommand {
    UpsertNote {
        payload: UpsertNotePayload,
        reply: oneshot::Sender<AppResult<()>>,
    },
    DeleteNote {
        file_path: String,
        reply: oneshot::Sender<AppResult<()>>,
    },
    ResetDerivedIndex {
        reply: oneshot::Sender<AppResult<()>>,
    },
    ListNotes {
        tag_prefix: Option<String>,
        reply: oneshot::Sender<AppResult<Vec<NoteSummary>>>,
    },
    ListTags {
        reply: oneshot::Sender<AppResult<Vec<TagCount>>>,
    },
    SearchBlocks {
        query: String,
        reply: oneshot::Sender<AppResult<Vec<SearchHit>>>,
    },
    GetNoteLinks {
        note_id: String,
        reply: oneshot::Sender<AppResult<NoteLinks>>,
    },
    HydrateSrs {
        cards: Vec<CardRecord>,
        revlogs: Vec<RevlogRecord>,
        reply: oneshot::Sender<AppResult<()>>,
    },
    UpsertCard {
        card: CardRecord,
        reply: oneshot::Sender<AppResult<()>>,
    },
    InsertRevlog {
        revlog: RevlogRecord,
        reply: oneshot::Sender<AppResult<()>>,
    },
    GetCard {
        card_id: String,
        reply: oneshot::Sender<AppResult<Option<CardRecord>>>,
    },
    GetDueCards {
        tag_prefix: Option<String>,
        now_secs: i64,
        reply: oneshot::Sender<AppResult<Vec<DueCardView>>>,
    },
    ListAllCards {
        tag_prefix: Option<String>,
        reply: oneshot::Sender<AppResult<Vec<DueCardView>>>,
    },
    GetSrsStats {
        tag_prefix: Option<String>,
        now_secs: i64,
        reply: oneshot::Sender<AppResult<SrsStats>>,
    },
    GetGraphData {
        now_secs: i64,
        reply: oneshot::Sender<AppResult<GraphData>>,
    },
}

#[derive(Clone)]
pub struct DbHandle {
    tx: mpsc::Sender<DbCommand>,
}

impl DbHandle {
    /// Spawns the single-writer SQLite actor thread and initializes schema + PRAGMAs.
    pub fn open(db_path: &Path) -> AppResult<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(db_path)?;
        init_schema(&conn)?;

        let (tx, mut rx) = mpsc::channel::<DbCommand>(256);
        std::thread::Builder::new()
            .name("atenas-sqlite-writer".to_string())
            .spawn(move || {
                while let Some(cmd) = rx.blocking_recv() {
                    match cmd {
                        DbCommand::UpsertNote { payload, reply } => {
                            let _ = reply.send(handle_upsert_note(&conn, payload));
                        }
                        DbCommand::DeleteNote { file_path, reply } => {
                            let _ = reply.send(handle_delete_note(&conn, &file_path));
                        }
                        DbCommand::ResetDerivedIndex { reply } => {
                            let _ = reply.send(handle_reset_derived(&conn));
                        }
                        DbCommand::ListNotes { tag_prefix, reply } => {
                            let _ = reply.send(handle_list_notes(&conn, tag_prefix.as_deref()));
                        }
                        DbCommand::ListTags { reply } => {
                            let _ = reply.send(handle_list_tags(&conn));
                        }
                        DbCommand::SearchBlocks { query, reply } => {
                            let _ = reply.send(handle_search_blocks(&conn, &query));
                        }
                        DbCommand::GetNoteLinks { note_id, reply } => {
                            let _ = reply.send(handle_get_note_links(&conn, &note_id));
                        }
                        DbCommand::HydrateSrs {
                            cards,
                            revlogs,
                            reply,
                        } => {
                            let _ = reply.send(handle_hydrate_srs(&conn, cards, revlogs));
                        }
                        DbCommand::UpsertCard { card, reply } => {
                            let _ = reply.send(handle_upsert_card(&conn, &card));
                        }
                        DbCommand::InsertRevlog { revlog, reply } => {
                            let _ = reply.send(handle_insert_revlog(&conn, &revlog));
                        }
                        DbCommand::GetCard { card_id, reply } => {
                            let _ = reply.send(handle_get_card(&conn, &card_id));
                        }
                        DbCommand::GetDueCards {
                            tag_prefix,
                            now_secs,
                            reply,
                        } => {
                            let _ = reply.send(handle_get_due_cards(
                                &conn,
                                tag_prefix.as_deref(),
                                now_secs,
                            ));
                        }
                        DbCommand::ListAllCards { tag_prefix, reply } => {
                            let _ = reply.send(handle_list_all_cards(&conn, tag_prefix.as_deref()));
                        }
                        DbCommand::GetSrsStats {
                            tag_prefix,
                            now_secs,
                            reply,
                        } => {
                            let _ = reply.send(handle_get_srs_stats(
                                &conn,
                                tag_prefix.as_deref(),
                                now_secs,
                            ));
                        }
                        DbCommand::GetGraphData { now_secs, reply } => {
                            let _ = reply.send(handle_get_graph_data(&conn, now_secs));
                        }
                    }
                }
            })?;

        Ok(Self { tx })
    }

    pub async fn upsert_note(&self, payload: UpsertNotePayload) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::UpsertNote { payload, reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn delete_note(&self, file_path: String) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::DeleteNote {
                file_path,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn reset_derived_index(&self) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::ResetDerivedIndex { reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn list_notes(&self, tag_prefix: Option<String>) -> AppResult<Vec<NoteSummary>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::ListNotes {
                tag_prefix,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn list_tags(&self) -> AppResult<Vec<TagCount>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::ListTags { reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn search_blocks(&self, query: String) -> AppResult<Vec<SearchHit>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::SearchBlocks { query, reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn get_note_links(&self, note_id: String) -> AppResult<NoteLinks> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::GetNoteLinks { note_id, reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn hydrate_srs(
        &self,
        cards: Vec<CardRecord>,
        revlogs: Vec<RevlogRecord>,
    ) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::HydrateSrs {
                cards,
                revlogs,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn upsert_card(&self, card: CardRecord) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::UpsertCard { card, reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn insert_revlog(&self, revlog: RevlogRecord) -> AppResult<()> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::InsertRevlog { revlog, reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn get_card(&self, card_id: String) -> AppResult<Option<CardRecord>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::GetCard { card_id, reply: tx })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn get_due_cards(
        &self,
        tag_prefix: Option<String>,
        now_secs: i64,
    ) -> AppResult<Vec<DueCardView>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::GetDueCards {
                tag_prefix,
                now_secs,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn list_all_cards(
        &self,
        tag_prefix: Option<String>,
    ) -> AppResult<Vec<DueCardView>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::ListAllCards {
                tag_prefix,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn get_srs_stats(
        &self,
        tag_prefix: Option<String>,
        now_secs: i64,
    ) -> AppResult<SrsStats> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::GetSrsStats {
                tag_prefix,
                now_secs,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn get_graph_data(&self, now_secs: i64) -> AppResult<GraphData> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(DbCommand::GetGraphData {
                now_secs,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }
}

fn init_schema(conn: &Connection) -> AppResult<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version > 0 && version < 5 {
        // Derived index schema upgrade: drop rebuildable tables while preserving durable cards/revlog
        conn.execute_batch(
            r#"
            DROP TABLE IF EXISTS blocks_fts;
            DROP TABLE IF EXISTS edges;
            DROP TABLE IF EXISTS note_tags;
            DROP TABLE IF EXISTS blocks;
            DROP TABLE IF EXISTS notes;
            "#,
        )?;
    }

    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        PRAGMA user_version = 5;

        CREATE TABLE IF NOT EXISTS notes (
            note_id        TEXT PRIMARY KEY,
            parent_note_id TEXT,
            icon           TEXT,
            cover          TEXT,
            sync_group     TEXT,
            sync_primary   INTEGER NOT NULL DEFAULT 0,
            file_path      TEXT UNIQUE NOT NULL,
            title          TEXT NOT NULL,
            mtime          INTEGER NOT NULL,
            content_hash   TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS blocks (
            block_id        TEXT PRIMARY KEY,
            note_id         TEXT NOT NULL REFERENCES notes(note_id) ON DELETE CASCADE,
            parent_block_id TEXT REFERENCES blocks(block_id) ON DELETE CASCADE,
            block_type      TEXT NOT NULL CHECK (block_type IN (
                                'note_root', 'prose', 'heading', 'code_aux', 'card_aux', 'pdf_clip', 'image'
                            )),
            sort_order      INTEGER NOT NULL,
            aux_rel_path    TEXT,
            content_hash    TEXT NOT NULL,
            raw_text        TEXT
        );

        CREATE VIRTUAL TABLE IF NOT EXISTS blocks_fts USING fts5(
            block_id UNINDEXED,
            note_id UNINDEXED,
            title,
            raw_text,
            tokenize = 'unicode61'
        );

        CREATE TABLE IF NOT EXISTS edges (
            edge_id               INTEGER PRIMARY KEY AUTOINCREMENT,
            source_block_id       TEXT NOT NULL REFERENCES blocks(block_id) ON DELETE CASCADE,
            target_block_id       TEXT REFERENCES blocks(block_id) ON DELETE SET NULL,
            target_unresolved_ref TEXT,
            edge_type             TEXT NOT NULL CHECK (edge_type IN (
                                      'wiki_link', 'transclusion', 'hierarchy', 'card_source'
                                  )),
            CHECK (target_block_id IS NOT NULL OR target_unresolved_ref IS NOT NULL)
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_edges_resolved
            ON edges(source_block_id, target_block_id, edge_type)
            WHERE target_block_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_edges_unresolved
            ON edges(source_block_id, target_unresolved_ref, edge_type)
            WHERE target_block_id IS NULL;

        CREATE TABLE IF NOT EXISTS note_tags (
            note_id   TEXT NOT NULL REFERENCES notes(note_id) ON DELETE CASCADE,
            tag_path  TEXT NOT NULL,
            PRIMARY KEY (note_id, tag_path)
        );
        CREATE INDEX IF NOT EXISTS idx_tags_prefix ON note_tags(tag_path);

        CREATE TABLE IF NOT EXISTS cards (
            card_id               TEXT PRIMARY KEY,
            note_id               TEXT,
            source_block_id       TEXT REFERENCES blocks(block_id) ON DELETE SET NULL,
            local_key             TEXT NOT NULL,
            prompt_hash           TEXT NOT NULL,
            front_md              TEXT NOT NULL,
            back_md               TEXT NOT NULL,
            state                 INTEGER NOT NULL DEFAULT 0,
            due_timestamp         INTEGER NOT NULL,
            last_review_timestamp INTEGER,
            stability             REAL NOT NULL DEFAULT 0.0,
            difficulty            REAL NOT NULL DEFAULT 0.0,
            elapsed_days          INTEGER NOT NULL DEFAULT 0,
            scheduled_days        INTEGER NOT NULL DEFAULT 0,
            reps                  INTEGER NOT NULL DEFAULT 0,
            lapses                INTEGER NOT NULL DEFAULT 0,
            suspended             INTEGER NOT NULL DEFAULT 0,
            is_ai                 INTEGER NOT NULL DEFAULT 0,
            orphaned_at           INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_cards_due ON cards(due_timestamp)
            WHERE suspended = 0 AND orphaned_at IS NULL;

        CREATE TABLE IF NOT EXISTS revlog (
            rev_id          TEXT PRIMARY KEY,
            card_id         TEXT NOT NULL REFERENCES cards(card_id),
            review_time     INTEGER NOT NULL,
            rating          INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
            duration_ms     INTEGER NOT NULL,
            prev_state      INTEGER NOT NULL,
            elapsed_days    INTEGER NOT NULL,
            scheduled_days  INTEGER NOT NULL,
            prev_stability  REAL NOT NULL,
            prev_difficulty REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_revlog_card_time ON revlog(card_id, review_time);
        "#,
    )?;
    let _ = conn.execute(
        "ALTER TABLE cards ADD COLUMN is_ai INTEGER NOT NULL DEFAULT 0",
        [],
    );
    Ok(())
}

fn resolve_target_root_block(conn: &Connection, target_ref: &str) -> AppResult<Option<String>> {
    let normalized_ref = target_ref.trim();
    let with_md = if normalized_ref.ends_with(".md") {
        normalized_ref.to_string()
    } else {
        format!("{normalized_ref}.md")
    };

    let note_id: Option<String> = conn
        .query_row(
            r#"
            SELECT note_id FROM notes
            WHERE lower(title) = lower(?1)
               OR lower(file_path) = lower(?1)
               OR lower(file_path) = lower(?2)
               OR lower(replace(file_path, '\', '/')) LIKE '%/' || lower(?2)
            LIMIT 1
            "#,
            params![normalized_ref, with_md],
            |row| row.get(0),
        )
        .optional()?;

    Ok(note_id.map(|id| format!("{id}::root")))
}

fn handle_upsert_note(conn: &Connection, payload: UpsertNotePayload) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;

    // Clean old FTS and blocks for this note (or any stale path collision)
    tx.execute(
        "DELETE FROM blocks_fts WHERE note_id = ?1",
        params![payload.note_id],
    )?;
    tx.execute(
        "DELETE FROM notes WHERE note_id = ?1 OR file_path = ?2",
        params![payload.note_id, payload.file_path],
    )?;

    tx.execute(
        "INSERT INTO notes (note_id, parent_note_id, icon, cover, sync_group, sync_primary, file_path, title, mtime, content_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            payload.note_id,
            payload.parsed.parent_note_id,
            payload.parsed.icon,
            payload.parsed.cover,
            payload.parsed.sync_group,
            if payload.parsed.sync_primary { 1 } else { 0 },
            payload.file_path,
            payload.parsed.title,
            payload.mtime,
            payload.parsed.content_hash
        ],
    )?;

    for block in &payload.parsed.blocks {
        tx.execute(
            r#"
            INSERT INTO blocks (block_id, note_id, parent_block_id, block_type, sort_order, aux_rel_path, content_hash, raw_text)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            "#,
            params![
                block.block_id,
                payload.note_id,
                block.parent_block_id,
                block.block_type.as_str(),
                block.sort_order,
                block.aux_rel_path,
                block.content_hash,
                block.raw_text,
            ],
        )?;
        tx.execute(
            "INSERT INTO blocks_fts (block_id, note_id, title, raw_text) VALUES (?1, ?2, ?3, ?4)",
            params![
                block.block_id,
                payload.note_id,
                payload.parsed.title,
                block.raw_text,
            ],
        )?;
    }

    for tag in &payload.parsed.tags {
        tx.execute(
            "INSERT OR IGNORE INTO note_tags (note_id, tag_path) VALUES (?1, ?2)",
            params![payload.note_id, tag],
        )?;
    }

    for edge in &payload.parsed.edges {
        let target_block = resolve_target_root_block(&tx, &edge.target_ref)?;
        match target_block {
            Some(tb) => {
                tx.execute(
                    r#"
                    INSERT OR IGNORE INTO edges (source_block_id, target_block_id, target_unresolved_ref, edge_type)
                    VALUES (?1, ?2, NULL, ?3)
                    "#,
                    params![edge.source_block_id, tb, edge.edge_type],
                )?;
            }
            None => {
                tx.execute(
                    r#"
                    INSERT OR IGNORE INTO edges (source_block_id, target_block_id, target_unresolved_ref, edge_type)
                    VALUES (?1, NULL, ?2, ?3)
                    "#,
                    params![edge.source_block_id, edge.target_ref, edge.edge_type],
                )?;
            }
        }
    }

    // Re-resolve any previously unresolved edges that now point to this note
    let root_block_id = format!("{}::root", payload.note_id);
    let stem = Path::new(&payload.file_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    tx.execute(
        r#"
        UPDATE OR IGNORE edges
        SET target_block_id = ?1, target_unresolved_ref = NULL
        WHERE target_block_id IS NULL
          AND (
              lower(target_unresolved_ref) = lower(?2)
              OR lower(target_unresolved_ref) = lower(?3)
              OR lower(target_unresolved_ref) = lower(?4)
          )
        "#,
        params![root_block_id, payload.parsed.title, payload.file_path, stem],
    )?;

    tx.commit()?;
    Ok(())
}

fn handle_delete_note(conn: &Connection, file_path: &str) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    let note_id: Option<String> = tx
        .query_row(
            "SELECT note_id FROM notes WHERE file_path = ?1",
            params![file_path],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = note_id {
        tx.execute("DELETE FROM blocks_fts WHERE note_id = ?1", params![id])?;
        tx.execute("DELETE FROM notes WHERE note_id = ?1", params![id])?;
    }
    tx.commit()?;
    Ok(())
}

fn handle_reset_derived(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        r#"
        DELETE FROM blocks_fts;
        DELETE FROM edges;
        DELETE FROM note_tags;
        DELETE FROM blocks;
        DELETE FROM notes;
        "#,
    )?;
    let _ = conn.execute(
        "ALTER TABLE cards ADD COLUMN is_ai INTEGER NOT NULL DEFAULT 0",
        [],
    );
    Ok(())
}

fn handle_list_notes(conn: &Connection, tag_prefix: Option<&str>) -> AppResult<Vec<NoteSummary>> {
    let mut notes = Vec::new();
    let sql = if tag_prefix.is_some() {
        r#"
        SELECT DISTINCT n.note_id, n.parent_note_id, n.icon, n.cover, n.sync_group, n.sync_primary, n.file_path, n.title, n.mtime
        FROM notes n
        JOIN note_tags t ON n.note_id = t.note_id
        WHERE t.tag_path = ?1 OR t.tag_path GLOB ?2
        ORDER BY n.file_path ASC
        "#
    } else {
        r#"
        SELECT n.note_id, n.parent_note_id, n.icon, n.cover, n.sync_group, n.sync_primary, n.file_path, n.title, n.mtime
        FROM notes n
        ORDER BY n.file_path ASC
        "#
    };

    let mut stmt = conn.prepare(sql)?;
    let rows = if let Some(prefix) = tag_prefix {
        let lower = prefix.trim().to_lowercase();
        let glob_pattern = format!("{lower}/*");
        stmt.query_map(params![lower, glob_pattern], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)? != 0,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?
    } else {
        stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)? != 0,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?
    };

    let mut tag_stmt =
        conn.prepare("SELECT tag_path FROM note_tags WHERE note_id = ?1 ORDER BY tag_path ASC")?;
    for (note_id, parent_note_id, icon, cover, sync_group, sync_primary, file_path, title, mtime) in
        rows
    {
        let tags = tag_stmt
            .query_map(params![note_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        notes.push(NoteSummary {
            note_id,
            parent_note_id,
            icon,
            cover,
            sync_group,
            sync_primary,
            file_path,
            title,
            mtime,
            tags,
        });
    }

    Ok(notes)
}

fn handle_list_tags(conn: &Connection) -> AppResult<Vec<TagCount>> {
    let mut stmt = conn.prepare(
        "SELECT tag_path, COUNT(*) as cnt FROM note_tags GROUP BY tag_path ORDER BY tag_path ASC",
    )?;
    let tags = stmt
        .query_map([], |row| {
            Ok(TagCount {
                tag_path: row.get(0)?,
                count: row.get(1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(tags)
}

fn handle_search_blocks(conn: &Connection, query: &str) -> AppResult<Vec<SearchHit>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let fts_query = trimmed
        .split_whitespace()
        .map(|w| format!("\"{}\"*", w.replace('"', "")))
        .collect::<Vec<_>>()
        .join(" ");

    let mut stmt = conn.prepare(
        r#"
        SELECT n.note_id, n.file_path, n.title, f.block_id,
               snippet(blocks_fts, 3, '<<', '>>', '...', 12) as snip
        FROM blocks_fts f
        JOIN notes n ON f.note_id = n.note_id
        WHERE blocks_fts MATCH ?1
        ORDER BY bm25(blocks_fts)
        LIMIT 30
        "#,
    )?;
    let hits = stmt
        .query_map(params![fts_query], |row| {
            Ok(SearchHit {
                note_id: row.get(0)?,
                file_path: row.get(1)?,
                title: row.get(2)?,
                block_id: row.get(3)?,
                snippet: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(hits)
}

fn handle_get_note_links(conn: &Connection, note_id: &str) -> AppResult<NoteLinks> {
    let mut out_stmt = conn.prepare(
        r#"
        SELECT DISTINCT tn.note_id, tn.file_path,
               COALESCE(tn.title, e.target_unresolved_ref) as title,
               e.edge_type,
               (e.target_block_id IS NOT NULL) as resolved
        FROM edges e
        JOIN blocks sb ON e.source_block_id = sb.block_id
        LEFT JOIN blocks tb ON e.target_block_id = tb.block_id
        LEFT JOIN notes tn ON tb.note_id = tn.note_id
        WHERE sb.note_id = ?1
        "#,
    )?;
    let outgoing = out_stmt
        .query_map(params![note_id], |row| {
            Ok(LinkItem {
                note_id: row.get(0)?,
                file_path: row.get(1)?,
                title: row.get(2)?,
                edge_type: row.get(3)?,
                resolved: row.get::<_, i64>(4)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut back_stmt = conn.prepare(
        r#"
        SELECT DISTINCT sn.note_id, sn.file_path, sn.title, e.edge_type
        FROM edges e
        JOIN blocks sb ON e.source_block_id = sb.block_id
        JOIN notes sn ON sb.note_id = sn.note_id
        JOIN blocks tb ON e.target_block_id = tb.block_id
        WHERE tb.note_id = ?1 AND sn.note_id != ?1
        "#,
    )?;
    let backlinks = back_stmt
        .query_map(params![note_id], |row| {
            Ok(LinkItem {
                note_id: row.get(0)?,
                file_path: row.get(1)?,
                title: row.get(2)?,
                edge_type: row.get(3)?,
                resolved: true,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(NoteLinks {
        outgoing,
        backlinks,
    })
}

fn handle_hydrate_srs(
    conn: &Connection,
    cards: Vec<CardRecord>,
    revlogs: Vec<RevlogRecord>,
) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM revlog", [])?;
    tx.execute("DELETE FROM cards", [])?;
    for c in &cards {
        insert_card_row(&tx, c)?;
    }
    for r in &revlogs {
        insert_revlog_row(&tx, r)?;
    }
    tx.commit()?;
    Ok(())
}

fn insert_card_row(conn: &Connection, c: &CardRecord) -> AppResult<()> {
    conn.execute(
        r#"
        INSERT OR REPLACE INTO cards (
            card_id, note_id, source_block_id, local_key, prompt_hash, front_md, back_md,
            state, due_timestamp, last_review_timestamp, stability, difficulty,
            elapsed_days, scheduled_days, reps, lapses, suspended, is_ai, orphaned_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
        "#,
        params![
            c.card_id,
            c.note_id,
            c.source_block_id,
            c.local_key,
            c.prompt_hash,
            c.front_md,
            c.back_md,
            c.state,
            c.due_timestamp,
            c.last_review_timestamp,
            c.stability,
            c.difficulty,
            c.elapsed_days,
            c.scheduled_days,
            c.reps,
            c.lapses,
            if c.suspended { 1 } else { 0 },
            if c.is_ai { 1 } else { 0 },
            c.orphaned_at,
        ],
    )?;
    Ok(())
}

fn insert_revlog_row(conn: &Connection, r: &RevlogRecord) -> AppResult<()> {
    conn.execute(
        r#"
        INSERT OR IGNORE INTO revlog (
            rev_id, card_id, review_time, rating, duration_ms,
            prev_state, elapsed_days, scheduled_days, prev_stability, prev_difficulty
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        "#,
        params![
            r.rev_id,
            r.card_id,
            r.review_time,
            r.rating,
            r.duration_ms,
            r.prev_state,
            r.elapsed_days,
            r.scheduled_days,
            r.prev_stability,
            r.prev_difficulty,
        ],
    )?;
    Ok(())
}

fn handle_upsert_card(conn: &Connection, card: &CardRecord) -> AppResult<()> {
    insert_card_row(conn, card)
}

fn handle_insert_revlog(conn: &Connection, revlog: &RevlogRecord) -> AppResult<()> {
    insert_revlog_row(conn, revlog)
}

fn row_to_card(row: &rusqlite::Row<'_>, offset: usize) -> rusqlite::Result<CardRecord> {
    Ok(CardRecord {
        card_id: row.get(offset)?,
        note_id: row.get(offset + 1)?,
        source_block_id: row.get(offset + 2)?,
        local_key: row.get(offset + 3)?,
        prompt_hash: row.get(offset + 4)?,
        front_md: row.get(offset + 5)?,
        back_md: row.get(offset + 6)?,
        state: row.get(offset + 7)?,
        due_timestamp: row.get(offset + 8)?,
        last_review_timestamp: row.get(offset + 9)?,
        stability: row.get(offset + 10)?,
        difficulty: row.get(offset + 11)?,
        elapsed_days: row.get(offset + 12)?,
        scheduled_days: row.get(offset + 13)?,
        reps: row.get(offset + 14)?,
        lapses: row.get(offset + 15)?,
        suspended: row.get::<_, i64>(offset + 16)? != 0,
        is_ai: row.get::<_, i64>(offset + 17)? != 0,
        orphaned_at: row.get(offset + 18)?,
    })
}

fn handle_get_card(conn: &Connection, card_id: &str) -> AppResult<Option<CardRecord>> {
    conn.query_row(
        r#"
        SELECT card_id, note_id, source_block_id, local_key, prompt_hash, front_md, back_md,
               state, due_timestamp, last_review_timestamp, stability, difficulty,
               elapsed_days, scheduled_days, reps, lapses, suspended, is_ai, orphaned_at
        FROM cards WHERE card_id = ?1
        "#,
        params![card_id],
        |row| row_to_card(row, 0),
    )
    .optional()
    .map_err(AppError::Db)
}

fn handle_get_due_cards(
    conn: &Connection,
    tag_prefix: Option<&str>,
    now_secs: i64,
) -> AppResult<Vec<DueCardView>> {
    let base_select = r#"
        SELECT DISTINCT
            c.card_id, c.note_id, c.source_block_id, c.local_key, c.prompt_hash, c.front_md, c.back_md,
            c.state, c.due_timestamp, c.last_review_timestamp, c.stability, c.difficulty,
            c.elapsed_days, c.scheduled_days, c.reps, c.lapses, c.suspended, c.is_ai, c.orphaned_at,
            n.title, n.file_path
        FROM cards c
        JOIN notes n ON c.note_id = n.note_id
    "#;

    if let Some(prefix) = tag_prefix {
        let lower = prefix.trim().to_lowercase();
        let glob = format!("{lower}/*");
        let sql = format!(
            "{base_select} JOIN note_tags t ON n.note_id = t.note_id \
             WHERE (t.tag_path = ?1 OR t.tag_path GLOB ?2) \
               AND c.suspended = 0 AND c.orphaned_at IS NULL \
               AND c.due_timestamp <= ?3 \
             ORDER BY c.due_timestamp ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![lower, glob, now_secs], |row| {
                Ok(DueCardView {
                    card: row_to_card(row, 0)?,
                    note_title: row.get(19)?,
                    file_path: row.get(20)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    } else {
        let sql = format!(
            "{base_select} WHERE c.suspended = 0 AND c.orphaned_at IS NULL \
               AND c.due_timestamp <= ?1 \
             ORDER BY c.due_timestamp ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![now_secs], |row| {
                Ok(DueCardView {
                    card: row_to_card(row, 0)?,
                    note_title: row.get(19)?,
                    file_path: row.get(20)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyCount {
    pub label: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct SrsStats {
    pub total_cards: u32,
    pub due_now: u32,
    pub new_count: u32,
    pub learning_count: u32,
    pub review_count: u32,
    pub relearning_count: u32,
    pub suspended_count: u32,
    pub total_reviews: u32,
    pub reviews_today: u32,
    pub retention_rate: f64,
    pub avg_stability_days: f64,
    pub avg_difficulty: f64,
    pub avg_duration_ms: u64,
    pub streak_days: u32,
    pub rating_counts: [u32; 4],
    pub daily_reviews: Vec<DailyCount>,
    pub upcoming_due: Vec<DailyCount>,
}

fn handle_list_all_cards(
    conn: &Connection,
    tag_prefix: Option<&str>,
) -> AppResult<Vec<DueCardView>> {
    let base_select = r#"
        SELECT DISTINCT
            c.card_id, c.note_id, c.source_block_id, c.local_key, c.prompt_hash, c.front_md, c.back_md,
            c.state, c.due_timestamp, c.last_review_timestamp, c.stability, c.difficulty,
            c.elapsed_days, c.scheduled_days, c.reps, c.lapses, c.suspended, c.is_ai, c.orphaned_at,
            n.title, n.file_path
        FROM cards c
        JOIN notes n ON c.note_id = n.note_id
    "#;

    if let Some(prefix) = tag_prefix.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let lower = prefix.to_lowercase();
        let glob = format!("{lower}/*");
        let sql = format!(
            "{base_select} JOIN note_tags t ON n.note_id = t.note_id \
             WHERE (t.tag_path = ?1 OR t.tag_path GLOB ?2) \
               AND c.orphaned_at IS NULL \
             ORDER BY c.suspended ASC, c.due_timestamp ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map(params![lower, glob], |row| {
                Ok(DueCardView {
                    card: row_to_card(row, 0)?,
                    note_title: row.get(19)?,
                    file_path: row.get(20)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    } else {
        let sql = format!(
            "{base_select} WHERE c.orphaned_at IS NULL \
             ORDER BY c.suspended ASC, c.due_timestamp ASC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(DueCardView {
                    card: row_to_card(row, 0)?,
                    note_title: row.get(19)?,
                    file_path: row.get(20)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }
}

fn handle_get_srs_stats(
    conn: &Connection,
    tag_prefix: Option<&str>,
    now_secs: i64,
) -> AppResult<SrsStats> {
    let cards = handle_list_all_cards(conn, tag_prefix)?;
    let card_ids: HashSet<String> = cards.iter().map(|c| c.card.card_id.clone()).collect();

    let mut due_now = 0u32;
    let mut new_count = 0u32;
    let mut learning_count = 0u32;
    let mut review_count = 0u32;
    let mut relearning_count = 0u32;
    let mut suspended_count = 0u32;
    let mut stab_sum = 0.0f64;
    let mut stab_n = 0u32;
    let mut diff_sum = 0.0f64;
    let mut diff_n = 0u32;

    let today_day = now_secs.div_euclid(86400);
    let mut upcoming_buckets = [0u32; 7];

    for item in &cards {
        let c = &item.card;
        if c.suspended {
            suspended_count += 1;
            continue;
        }
        match c.state {
            0 => new_count += 1,
            1 => learning_count += 1,
            2 => review_count += 1,
            _ => relearning_count += 1,
        }
        if c.due_timestamp <= now_secs {
            due_now += 1;
        }
        if c.stability > 0.0 {
            stab_sum += c.stability;
            stab_n += 1;
        }
        if c.difficulty > 0.0 {
            diff_sum += c.difficulty;
            diff_n += 1;
        }
        let due_day = c.due_timestamp.div_euclid(86400);
        let delta = due_day - today_day;
        if delta <= 0 {
            upcoming_buckets[0] += 1;
        } else if (delta as usize) < 7 {
            upcoming_buckets[delta as usize] += 1;
        }
    }

    let mut rating_counts = [0u32; 4];
    let mut total_reviews = 0u32;
    let mut reviews_today = 0u32;
    let mut pass_reviews = 0u32;
    let mut duration_sum = 0u64;
    let mut daily_buckets = [0u32; 14];
    let mut reviewed_days: HashSet<i64> = HashSet::new();

    {
        let mut stmt = conn.prepare(
            "SELECT card_id, review_time, rating, duration_ms FROM revlog ORDER BY review_time ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })?;

        for row in rows.flatten() {
            let (cid, rtime, rating, dur) = row;
            if tag_prefix.is_some() && !card_ids.contains(&cid) {
                continue;
            }
            total_reviews += 1;
            if (1..=4).contains(&rating) {
                rating_counts[(rating - 1) as usize] += 1;
                if rating >= 2 {
                    pass_reviews += 1;
                }
            }
            if dur > 0 {
                duration_sum += dur as u64;
            }
            let rday = rtime.div_euclid(86400);
            reviewed_days.insert(rday);
            if rday == today_day {
                reviews_today += 1;
            }
            let ago = today_day - rday;
            if (0..14).contains(&ago) {
                daily_buckets[(13 - ago) as usize] += 1;
            }
        }
    }

    // Compute current streak (consecutive days ending today or yesterday)
    let mut streak_days = 0u32;
    let mut cursor_day = if reviewed_days.contains(&today_day) {
        today_day
    } else if reviewed_days.contains(&(today_day - 1)) {
        today_day - 1
    } else {
        -1
    };
    while cursor_day >= 0 && reviewed_days.contains(&cursor_day) {
        streak_days += 1;
        cursor_day -= 1;
    }

    let daily_reviews = (0..14)
        .map(|i| {
            let days_ago = 13 - i;
            let label = if days_ago == 0 {
                "Today".to_string()
            } else {
                format!("-{days_ago}d")
            };
            DailyCount {
                label,
                count: daily_buckets[i],
            }
        })
        .collect();

    let upcoming_due = (0..7)
        .map(|i| {
            let label = if i == 0 {
                "Today".to_string()
            } else {
                format!("+{i}d")
            };
            DailyCount {
                label,
                count: upcoming_buckets[i],
            }
        })
        .collect();

    let retention_rate = if total_reviews > 0 {
        (pass_reviews as f64 / total_reviews as f64) * 100.0
    } else {
        0.0
    };

    Ok(SrsStats {
        total_cards: cards.len() as u32,
        due_now,
        new_count,
        learning_count,
        review_count,
        relearning_count,
        suspended_count,
        total_reviews,
        reviews_today,
        retention_rate,
        avg_stability_days: if stab_n > 0 { stab_sum / stab_n as f64 } else { 0.0 },
        avg_difficulty: if diff_n > 0 { diff_sum / diff_n as f64 } else { 0.0 },
        avg_duration_ms: if total_reviews > 0 {
            duration_sum / total_reviews as u64
        } else {
            0
        },
        streak_days,
        rating_counts,
        daily_reviews,
        upcoming_due,
    })
}

fn handle_get_graph_data(conn: &Connection, now_secs: i64) -> AppResult<GraphData> {
    let mut nodes: Vec<GraphNode> = Vec::new();
    let mut edges: Vec<GraphEdge> = Vec::new();

    // Precompute average FSRS retrievability per note
    let mut card_stats: HashMap<String, (f64, i64)> = HashMap::new();
    {
        let mut cstmt = conn.prepare(
            "SELECT note_id, stability, last_review_timestamp, state FROM cards WHERE suspended = 0 AND orphaned_at IS NULL AND note_id IS NOT NULL",
        )?;
        let rows = cstmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, f64>(1)?,
                row.get::<_, Option<i64>>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })?;
        for r in rows.flatten() {
            let (nid, stability, last_rev, state) = r;
            let ret = if state == 0 || stability <= 0.0 {
                0.5
            } else {
                let elapsed = match last_rev {
                    Some(ts) => (now_secs - ts).max(0) as f64 / 86_400.0,
                    None => 0.0,
                };
                retrievability(elapsed, stability)
            };
            let entry = card_stats.entry(nid).or_insert((0.0, 0));
            entry.0 += ret;
            entry.1 += 1;
        }
    }

    // Load real note nodes + tags, filtering out non-primary synchronized mirrors
    let mut tag_stmt =
        conn.prepare("SELECT tag_path FROM note_tags WHERE note_id = ?1 ORDER BY tag_path ASC")?;
    let mut nstmt = conn.prepare(
        "SELECT note_id, title, file_path, parent_note_id, sync_group, sync_primary, mtime FROM notes",
    )?;
    let raw_note_rows = nstmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)? != 0,
                row.get::<_, i64>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    // Determine the single primary note_id for each sync_group (manual `sync_primary` wins, else oldest mtime)
    let mut group_winners: HashMap<String, (String, bool, i64)> = HashMap::new();
    for (nid, _, _, _, sg, sp, mtime) in &raw_note_rows {
        if let Some(group) = sg {
            let entry = group_winners.get(group);
            let replace = match entry {
                None => true,
                Some((win_id, win_sp, win_mtime)) => {
                    if *sp && !*win_sp {
                        true
                    } else if !*sp && *win_sp {
                        false
                    } else {
                        (*mtime, nid.as_str()) < (*win_mtime, win_id.as_str())
                    }
                }
            };
            if replace {
                group_winners.insert(group.clone(), (nid.clone(), *sp, *mtime));
            }
        }
    }

    let mut included_ids: HashSet<String> = HashSet::new();
    for (note_id, title, file_path, parent_note_id, sg, _, _) in raw_note_rows {
        if let Some(ref group) = sg {
            if let Some((winner_id, _, _)) = group_winners.get(group) {
                if winner_id != &note_id {
                    continue;
                }
            }
        }
        included_ids.insert(note_id.clone());
        let tags = tag_stmt
            .query_map(params![note_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let primary_tag = tags
            .first()
            .map(|t| t.split('/').take(2).collect::<Vec<_>>().join("/"));
        let (avg_retrievability, card_count) = match card_stats.get(&note_id) {
            Some((sum, cnt)) if *cnt > 0 => (Some(*sum / *cnt as f64), *cnt),
            _ => (None, 0),
        };
        if let Some(pid) = parent_note_id {
            edges.push(GraphEdge {
                source: pid,
                target: note_id.clone(),
                edge_type: "hierarchy".to_string(),
            });
        }
        nodes.push(GraphNode {
            id: note_id,
            label: title,
            file_path: Some(file_path),
            resolved: true,
            primary_tag,
            tags,
            avg_retrievability,
            card_count,
        });
    }

    // Load resolved & unresolved wiki-link/transclusion edges
    let mut ghost_ids: HashMap<String, String> = HashMap::new();
    let mut estmt = conn.prepare(
        r#"
        SELECT DISTINCT sb.note_id, tb.note_id, e.target_unresolved_ref, e.edge_type
        FROM edges e
        JOIN blocks sb ON e.source_block_id = sb.block_id
        LEFT JOIN blocks tb ON e.target_block_id = tb.block_id
        "#,
    )?;
    let edge_rows = estmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    for (src_note, dst_note, unresolved, edge_type) in edge_rows {
        if !included_ids.contains(&src_note) {
            continue;
        }
        if let Some(dst) = dst_note {
            if src_note != dst && included_ids.contains(&dst) {
                edges.push(GraphEdge {
                    source: src_note,
                    target: dst,
                    edge_type,
                });
            }
        } else if let Some(ref_name) = unresolved {
            let key = ref_name.trim().to_lowercase();
            let ghost_id = ghost_ids.entry(key).or_insert_with(|| {
                let id = format!("ghost::{ref_name}");
                nodes.push(GraphNode {
                    id: id.clone(),
                    label: ref_name.clone(),
                    file_path: None,
                    resolved: false,
                    primary_tag: None,
                    tags: Vec::new(),
                    avg_retrievability: None,
                    card_count: 0,
                });
                id
            });
            edges.push(GraphEdge {
                source: src_note,
                target: ghost_id.clone(),
                edge_type,
            });
        }
    }

    Ok(GraphData { nodes, edges })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::markdown::parse_note;

    #[tokio::test]
    async fn indexes_notes_glob_tags_fts_and_unresolved_edges() {
        let dir = std::env::temp_dir().join(format!("atenas_db_test_{}", uuid::Uuid::now_v7()));
        let db = DbHandle::open(&dir.join("index.db")).expect("open db");

        let md = "---\nid: 019a0000-0000-7000-8000-000000000001\ntags:\n  - math/optimization/convex\n---\n\n# Convex Hull\n\nLinks to [[Lagrange Multipliers]].\n";
        let parsed = parse_note("convex.md", md, "019a0000-0000-7000-8000-000000000001");
        db.upsert_note(UpsertNotePayload {
            note_id: "019a0000-0000-7000-8000-000000000001".to_string(),
            file_path: "convex.md".to_string(),
            mtime: 100,
            parsed,
        })
        .await
        .expect("upsert");

        let tagged = db
            .list_notes(Some("math/optimization".to_string()))
            .await
            .expect("list");
        assert_eq!(tagged.len(), 1);

        let hits = db.search_blocks("Lagrange".to_string()).await.expect("fts");
        assert_eq!(hits.len(), 1);

        let links = db
            .get_note_links("019a0000-0000-7000-8000-000000000001".to_string())
            .await
            .expect("links");
        assert_eq!(links.outgoing.len(), 1);
        assert!(!links.outgoing[0].resolved);

        // Now add the target note and verify edge resolution
        let md2 = "---\nid: 019a0000-0000-7000-8000-000000000002\n---\n\n# Lagrange Multipliers\n\nBody.\n";
        let parsed2 = parse_note("lagrange.md", md2, "019a0000-0000-7000-8000-000000000002");
        db.upsert_note(UpsertNotePayload {
            note_id: "019a0000-0000-7000-8000-000000000002".to_string(),
            file_path: "lagrange.md".to_string(),
            mtime: 101,
            parsed: parsed2,
        })
        .await
        .expect("upsert 2");

        let links_after = db
            .get_note_links("019a0000-0000-7000-8000-000000000001".to_string())
            .await
            .expect("links after");
        assert!(links_after.outgoing[0].resolved);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
