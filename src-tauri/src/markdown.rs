use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BlockType {
    NoteRoot,
    Prose,
    Heading,
    CodeAux,
    CardAux,
    PdfClip,
    Image,
}

impl BlockType {
    pub fn as_str(&self) -> &'static str {
        match self {
            BlockType::NoteRoot => "note_root",
            BlockType::Prose => "prose",
            BlockType::Heading => "heading",
            BlockType::CodeAux => "code_aux",
            BlockType::CardAux => "card_aux",
            BlockType::PdfClip => "pdf_clip",
            BlockType::Image => "image",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedBlock {
    pub block_id: String,
    pub parent_block_id: Option<String>,
    pub block_type: BlockType,
    pub sort_order: i64,
    pub aux_rel_path: Option<String>,
    pub content_hash: String,
    pub raw_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedEdge {
    pub source_block_id: String,
    pub target_ref: String,
    pub edge_type: String, // "wiki_link" | "transclusion"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedNote {
    pub note_id: Option<String>,
    pub parent_note_id: Option<String>,
    pub icon: Option<String>,
    pub cover: Option<String>,
    pub sync_group: Option<String>,
    pub sync_primary: bool,
    pub title: String,
    pub tags: Vec<String>,
    pub content_hash: String,
    pub blocks: Vec<ParsedBlock>,
    pub edges: Vec<ExtractedEdge>,
    pub referenced_aux_paths: Vec<String>,
}

#[derive(Debug, Deserialize, Default)]
struct Frontmatter {
    id: Option<String>,
    parent: Option<String>,
    icon: Option<String>,
    cover: Option<String>,
    sync_group: Option<String>,
    #[serde(default)]
    sync_primary: bool,
    #[serde(default)]
    tags: Vec<String>,
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

fn wiki_link_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(!)?\[\[([^\]\r\n]+)\]\]").expect("valid regex"))
}

/// Splits YAML frontmatter (`--- ... ---` at start of file) from the Markdown body.
pub fn split_frontmatter(raw: &str) -> (Option<&str>, &str) {
    let normalized = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    if !normalized.starts_with("---\n") && !normalized.starts_with("---\r\n") {
        return (None, raw);
    }
    let after_open = if normalized.starts_with("---\r\n") { 5 } else { 4 };
    let rest = &normalized[after_open..];
    if let Some(end_idx) = rest.find("\n---") {
        let yaml_str = &rest[..end_idx];
        let after_close = after_open + end_idx + 4;
        let body = normalized[after_close..]
            .strip_prefix("\r\n")
            .or_else(|| normalized[after_close..].strip_prefix('\n'))
            .unwrap_or(&normalized[after_close..]);
        (Some(yaml_str), body)
    } else {
        (None, raw)
    }
}

/// Ensures the note's YAML frontmatter contains `id: <note_id>`.
pub fn ensure_frontmatter_id(raw: &str, note_id: &str) -> String {
    let (yaml_opt, body) = split_frontmatter(raw);
    match yaml_opt {
        Some(yaml_str) => {
            let mut lines: Vec<String> = yaml_str.lines().map(|l| l.to_string()).collect();
            let mut replaced = false;
            for line in &mut lines {
                let trimmed = line.trim_start();
                if trimmed.starts_with("id:") {
                    *line = format!("id: {note_id}");
                    replaced = true;
                    break;
                }
            }
            if !replaced {
                lines.insert(0, format!("id: {note_id}"));
            }
            format!("---\n{}\n---\n{}", lines.join("\n"), body)
        }
        None => {
            let trimmed_raw = raw.trim_start_matches('\u{feff}');
            if trimmed_raw.is_empty() {
                format!("---\nid: {note_id}\ntags: []\n---\n")
            } else {
                format!("---\nid: {note_id}\ntags: []\n---\n\n{trimmed_raw}")
            }
        }
    }
}

/// Parses a Markdown note into frontmatter metadata, AST blocks, graph edges, and aux references.
pub fn parse_note(rel_path: &str, raw: &str, resolved_note_id: &str) -> ParsedNote {
    let (yaml_opt, body) = split_frontmatter(raw);

    let mut fm = Frontmatter::default();
    if let Some(yaml_str) = yaml_opt {
        if let Ok(parsed) = serde_yaml::from_str::<Frontmatter>(yaml_str) {
            fm = parsed;
        }
    }

    let mut tag_set = BTreeSet::new();
    for t in fm.tags {
        let cleaned = t.trim().trim_start_matches('#').to_lowercase();
        if !cleaned.is_empty() {
            tag_set.insert(cleaned);
        }
    }
    let tags: Vec<String> = tag_set.into_iter().collect();

    let root_block_id = format!("{resolved_note_id}::root");
    let mut blocks = Vec::new();
    let mut edges = Vec::new();
    let mut aux_refs = BTreeSet::new();

    let mut title: Option<String> = None;
    let mut sort_order: i64 = 1;

    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);

    let parser = Parser::new_ext(body, options).into_offset_iter();
    let mut depth: usize = 0;
    let mut current_start: Option<usize> = None;
    let mut current_type = BlockType::Prose;
    let mut in_first_h1 = false;
    let mut h1_buf = String::new();

    for (event, range) in parser {
        match event {
            Event::Start(tag) => {
                if depth == 0 {
                    current_start = Some(range.start);
                    current_type = match &tag {
                        Tag::Heading { level, .. } => {
                            if title.is_none() && *level == pulldown_cmark::HeadingLevel::H1 {
                                in_first_h1 = true;
                                h1_buf.clear();
                            }
                            BlockType::Heading
                        }
                        _ => BlockType::Prose,
                    };
                }
                depth += 1;
            }
            Event::End(tag_end) => {
                depth = depth.saturating_sub(1);
                if matches!(tag_end, TagEnd::Heading(_)) && in_first_h1 {
                    let candidate = h1_buf.trim().to_string();
                    if !candidate.is_empty() && title.is_none() {
                        title = Some(candidate);
                    }
                    in_first_h1 = false;
                }
                if depth == 0 {
                    if let Some(start) = current_start.take() {
                        let raw_block = body[start..range.end].trim().to_string();
                        if !raw_block.is_empty() {
                            let (block_type, aux_rel_path) =
                                classify_block(&raw_block, current_type.clone());
                            if let Some(ref aux) = aux_rel_path {
                                aux_refs.insert(aux.clone());
                            }
                            let content_hash = sha256_hex(&raw_block);
                            let block_id =
                                format!("{resolved_note_id}::b{sort_order}::{}", &content_hash[..12]);

                            extract_edges_from_block(&block_id, &raw_block, &mut edges);

                            blocks.push(ParsedBlock {
                                block_id,
                                parent_block_id: Some(root_block_id.clone()),
                                block_type,
                                sort_order,
                                aux_rel_path,
                                content_hash,
                                raw_text: raw_block,
                            });
                            sort_order += 1;
                        }
                    }
                }
            }
            Event::Text(t) | Event::Code(t) => {
                if in_first_h1 {
                    h1_buf.push_str(&t);
                }
            }
            _ => {}
        }
    }

    let fallback_title = Path::new(rel_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled")
        .to_string();
    let final_title = title.unwrap_or(fallback_title);

    // Insert note_root block at index 0
    blocks.insert(
        0,
        ParsedBlock {
            block_id: root_block_id,
            parent_block_id: None,
            block_type: BlockType::NoteRoot,
            sort_order: 0,
            aux_rel_path: None,
            content_hash: sha256_hex(raw),
            raw_text: final_title.clone(),
        },
    );

    ParsedNote {
        note_id: fm.id.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        parent_note_id: fm
            .parent
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        icon: fm
            .icon
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        cover: fm
            .cover
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        sync_group: fm
            .sync_group
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        sync_primary: fm.sync_primary,
        title: final_title,
        tags,
        content_hash: sha256_hex(raw),
        blocks,
        edges,
        referenced_aux_paths: aux_refs.into_iter().collect(),
    }
}

/// Generic YAML frontmatter scalar key updater (sets `key: value` or removes if `None`).
pub fn update_frontmatter_key(raw: &str, key: &str, value: Option<&str>) -> String {
    let cleaned = value.map(|s| s.trim()).filter(|s| !s.is_empty());
    let (yaml_opt, body) = split_frontmatter(raw);
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;
    let prefix = format!("{key}:");

    if let Some(yaml_str) = yaml_opt {
        for line in yaml_str.lines() {
            if line.trim_start().starts_with(&prefix) {
                if let Some(val) = cleaned {
                    out_lines.push(format!("{key}: {val}"));
                    replaced = true;
                }
                continue;
            }
            out_lines.push(line.to_string());
        }
    }
    if !replaced {
        if let Some(val) = cleaned {
            out_lines.push(format!("{key}: {val}"));
        }
    }

    let trimmed_body = body.trim_start_matches(['\r', '\n']);
    if out_lines.is_empty() {
        trimmed_body.to_string()
    } else {
        format!("---\n{}\n---\n\n{}", out_lines.join("\n"), trimmed_body)
    }
}

/// Splits a note into `(frontmatter + optional leading H1 line, remaining body)`
/// so synchronized mirror notes can share body edits while keeping their own ID/parent/title.
pub fn split_header_and_sync_body(raw: &str) -> (String, String) {
    let (_, body) = split_frontmatter(raw);
    let fm_len = raw.len() - body.len();
    let fm_part = &raw[..fm_len];
    let trimmed = body.trim_start_matches(['\r', '\n']);
    let leading_ws_len = body.len() - trimmed.len();
    if let Some(nl_idx) = trimmed.find('\n') {
        let first_line = &trimmed[..nl_idx];
        if first_line.trim_start().starts_with("# ") {
            let header_end = fm_len + leading_ws_len + nl_idx + 1;
            return (
                raw[..header_end].to_string(),
                raw[header_end..].trim_start_matches(['\r', '\n']).to_string(),
            );
        }
    } else if trimmed.trim_start().starts_with("# ") {
        return (raw.to_string(), String::new());
    }
    (fm_part.to_string(), trimmed.to_string())
}

/// Sets or removes `parent:` in YAML frontmatter cleanly while preserving other keys and body.
pub fn update_frontmatter_parent(raw: &str, parent_note_id: Option<&str>) -> String {
    let cleaned = parent_note_id.map(|s| s.trim()).filter(|s| !s.is_empty());
    let (yaml_opt, body) = split_frontmatter(raw);
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;

    if let Some(yaml_str) = yaml_opt {
        for line in yaml_str.lines() {
            if line.trim_start().starts_with("parent:") {
                if let Some(pid) = cleaned {
                    out_lines.push(format!("parent: {pid}"));
                    replaced = true;
                }
                continue;
            }
            out_lines.push(line.to_string());
        }
    }
    if !replaced {
        if let Some(pid) = cleaned {
            out_lines.push(format!("parent: {pid}"));
        }
    }

    let trimmed_body = body.trim_start_matches(['\r', '\n']);
    if out_lines.is_empty() {
        trimmed_body.to_string()
    } else {
        format!("---\n{}\n---\n\n{}", out_lines.join("\n"), trimmed_body)
    }
}

/// Sets or removes `cover:` in YAML frontmatter cleanly while preserving other keys and body.
pub fn update_frontmatter_cover(raw: &str, cover: Option<&str>) -> String {
    let cleaned = cover.map(|s| s.trim()).filter(|s| !s.is_empty());
    let (yaml_opt, body) = split_frontmatter(raw);
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;

    if let Some(yaml_str) = yaml_opt {
        for line in yaml_str.lines() {
            if line.trim_start().starts_with("cover:") {
                if let Some(cv) = cleaned {
                    out_lines.push(format!("cover: \"{cv}\""));
                    replaced = true;
                }
                continue;
            }
            out_lines.push(line.to_string());
        }
    }
    if !replaced {
        if let Some(cv) = cleaned {
            out_lines.push(format!("cover: \"{cv}\""));
        }
    }
    format!("---\n{}\n---\n{}", out_lines.join("\n"), body)
}

/// Sets or removes `icon:` in YAML frontmatter cleanly while preserving other keys and body.
pub fn update_frontmatter_icon(raw: &str, icon: Option<&str>) -> String {
    let cleaned = icon.map(|s| s.trim()).filter(|s| !s.is_empty());
    let (yaml_opt, body) = split_frontmatter(raw);
    let mut out_lines: Vec<String> = Vec::new();
    let mut replaced = false;

    if let Some(yaml_str) = yaml_opt {
        for line in yaml_str.lines() {
            if line.trim_start().starts_with("icon:") {
                if let Some(ic) = cleaned {
                    out_lines.push(format!("icon: \"{ic}\""));
                    replaced = true;
                }
                continue;
            }
            out_lines.push(line.to_string());
        }
    }
    if !replaced {
        if let Some(ic) = cleaned {
            out_lines.push(format!("icon: \"{ic}\""));
        }
    }
    format!("---\n{}\n---\n{}", out_lines.join("\n"), body)
}

/// Replaces the `tags:` section in YAML frontmatter cleanly while preserving other keys and body.
pub fn update_frontmatter_tags(raw: &str, new_tags: &[String]) -> String {
    let mut normalized: Vec<String> = new_tags
        .iter()
        .map(|t| t.trim().trim_start_matches('#').to_lowercase())
        .filter(|t| !t.is_empty())
        .collect();
    normalized.sort();
    normalized.dedup();

    let (yaml_opt, body) = split_frontmatter(raw);
    let mut out_lines: Vec<String> = Vec::new();
    if let Some(yaml_str) = yaml_opt {
        let mut skipping_tag_items = false;
        for line in yaml_str.lines() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("tags:") {
                skipping_tag_items = true;
                continue;
            }
            if skipping_tag_items {
                if line.starts_with(' ') || line.starts_with('\t') || trimmed.starts_with('-') {
                    continue;
                }
                skipping_tag_items = false;
            }
            out_lines.push(line.to_string());
        }
    }

    if normalized.is_empty() {
        out_lines.push("tags: []".to_string());
    } else {
        out_lines.push("tags:".to_string());
        for t in normalized {
            out_lines.push(format!("  - {t}"));
        }
    }

    format!("---\n{}\n---\n{}", out_lines.join("\n"), body)
}

fn classify_block(raw_block: &str, default_type: BlockType) -> (BlockType, Option<String>) {
    let trimmed = raw_block.trim();
    if let Some(inner) = trimmed
        .strip_prefix("![[")
        .and_then(|s| s.strip_suffix("]]"))
    {
        let target = inner.split('|').next().unwrap_or("").trim();
        if let Some(rest) = target.strip_prefix("code:") {
            return (BlockType::CodeAux, Some(rest.trim().to_string()));
        }
        if let Some(rest) = target.strip_prefix("card:") {
            return (BlockType::CardAux, Some(rest.trim().to_string()));
        }
        if target.starts_with("pdf:") {
            return (BlockType::PdfClip, None);
        }
        if let Some(rest) = target.strip_prefix("asset:") {
            return (BlockType::Image, Some(rest.trim().to_string()));
        }
    }
    (default_type, None)
}

fn extract_edges_from_block(source_block_id: &str, raw_block: &str, edges: &mut Vec<ExtractedEdge>) {
    for cap in wiki_link_re().captures_iter(raw_block) {
        let is_embed = cap.get(1).is_some();
        let inner = cap.get(2).map(|m| m.as_str()).unwrap_or("");
        let target_raw = inner.split('|').next().unwrap_or("").trim();
        if target_raw.is_empty() {
            continue;
        }
        // Skip directive prefixes like code:, card:, asset: for note-graph edges
        if is_embed
            && (target_raw.starts_with("code:")
                || target_raw.starts_with("card:")
                || target_raw.starts_with("asset:"))
        {
            continue;
        }
        let target_ref = if let Some(pdf_part) = target_raw.strip_prefix("pdf:") {
            pdf_part.split('#').next().unwrap_or(pdf_part).trim().to_string()
        } else {
            target_raw.split('#').next().unwrap_or(target_raw).trim().to_string()
        };
        if !target_ref.is_empty() {
            edges.push(ExtractedEdge {
                source_block_id: source_block_id.to_string(),
                target_ref,
                edge_type: if is_embed {
                    "transclusion".to_string()
                } else {
                    "wiki_link".to_string()
                },
            });
        }
    }

    // Extract inline fragment citations: ==text==^[Page A | Page B]
    static CITE_RE: OnceLock<Regex> = OnceLock::new();
    let cite_re = CITE_RE.get_or_init(|| {
        Regex::new(r"\^\[([^\]\r\n]+)\]").expect("valid cite regex")
    });
    for cap in cite_re.captures_iter(raw_block) {
        let list = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        for part in list.split('|') {
            let target_ref = part.split('#').next().unwrap_or(part).trim().to_string();
            if !target_ref.is_empty() {
                edges.push(ExtractedEdge {
                    source_block_id: source_block_id.to_string(),
                    target_ref,
                    edge_type: "wiki_link".to_string(),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_frontmatter_tags_blocks_and_links() {
        let md = "---\nid: 019a1b2c-3d4e-7f00-8000-1a2b3c4d5e6f\ntags:\n  - Math/Optimization/Constrained\n  - cs/numerical\n---\n\n# Lagrange Multipliers\n\nSee [[Convex Sets|convex]] and [[Future Idea]].\n\n![[code:code_c4a2.py | lang=python]]\n\n![[asset:assets/img_01.webp]]\n";
        let parsed = parse_note(
            "10-Zettelkasten/lagrange.md",
            md,
            "019a1b2c-3d4e-7f00-8000-1a2b3c4d5e6f",
        );
        assert_eq!(parsed.title, "Lagrange Multipliers");
        assert_eq!(
            parsed.tags,
            vec!["cs/numerical", "math/optimization/constrained"]
        );
        assert_eq!(
            parsed.referenced_aux_paths,
            vec!["assets/img_01.webp", "code_c4a2.py"]
        );
        assert_eq!(parsed.edges.len(), 2);
        assert_eq!(parsed.edges[0].target_ref, "Convex Sets");
        assert_eq!(parsed.edges[1].target_ref, "Future Idea");
    }

    #[test]
    fn injects_frontmatter_id_without_losing_body() {
        let raw = "# Hello\n\nBody text.\n";
        let updated = ensure_frontmatter_id(raw, "019a-test");
        assert!(updated.starts_with("---\nid: 019a-test\n"));
        assert!(updated.contains("# Hello\n\nBody text.\n"));
    }
}
