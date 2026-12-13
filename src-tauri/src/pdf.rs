use crate::error::{AppError, AppResult};
use crate::vault::atomic_write;
use image::ImageFormat;
use lru::LruCache;
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::io::Cursor;
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfPageLink {
    pub rect: [f32; 4], // normalized [x1, y1, x2, y2] top-left origin
    pub target_page: u16, // 1-based page number
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfPageDim {
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub links: Vec<PdfPageLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfBookmarkItem {
    pub title: String,
    pub page: Option<u16>,
    pub children: Vec<PdfBookmarkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfDocInfo {
    pub file_path: String,
    pub page_count: u16,
    pub pages: Vec<PdfPageDim>,
    pub bookmarks: Vec<PdfBookmarkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfTextSpan {
    pub text: String,
    pub rect: [f32; 4], // normalized [x1, y1, x2, y2] top-left origin
}

enum PdfRequest {
    GetInfo {
        abs_path: PathBuf,
        rel_path: String,
        custom_lib: Option<String>,
        reply: oneshot::Sender<AppResult<PdfDocInfo>>,
    },
    RenderPage {
        abs_path: PathBuf,
        page_index: u16,
        width_px: u32,
        generation: u64,
        custom_lib: Option<String>,
        reply: oneshot::Sender<AppResult<Vec<u8>>>,
    },
    CropRegion {
        abs_path: PathBuf,
        page_index: u16,
        rect: [f32; 4], // normalized [x1, y1, x2, y2] in top-left origin
        out_webp: Option<PathBuf>,
        custom_lib: Option<String>,
        reply: oneshot::Sender<AppResult<Vec<u8>>>, // returns PNG bytes (for OCR) or WebP
    },
    ExtractText {
        abs_path: PathBuf,
        page_index: u16,
        rect: [f32; 4],
        custom_lib: Option<String>,
        reply: oneshot::Sender<AppResult<String>>,
    },
    GetPageTextSpans {
        abs_path: PathBuf,
        page_index: u16,
        custom_lib: Option<String>,
        reply: oneshot::Sender<AppResult<Vec<PdfTextSpan>>>,
    },
}

/// Thread-safe handle to the single-threaded PDFium OS thread actor.
#[derive(Clone)]
pub struct PdfActorHandle {
    tx: mpsc::Sender<PdfRequest>,
    generation: Arc<AtomicU64>,
}

impl Default for PdfActorHandle {
    fn default() -> Self {
        Self::spawn()
    }
}

impl PdfActorHandle {
    pub fn spawn() -> Self {
        let (tx, mut rx) = mpsc::channel::<PdfRequest>(128);
        let generation = Arc::new(AtomicU64::new(0));
        let gen_worker = Arc::clone(&generation);

        std::thread::Builder::new()
            .name("atenas-pdfium-actor".to_string())
            .spawn(move || {
                let mut pdfium_opt: Option<Pdfium> = None;
                let mut tile_cache: LruCache<(String, u16, u32), Vec<u8>> =
                    LruCache::new(NonZeroUsize::new(96).unwrap());
                let mut file_cache: LruCache<PathBuf, Vec<u8>> =
                    LruCache::new(NonZeroUsize::new(4).unwrap());

                while let Some(req) = rx.blocking_recv() {
                    match req {
                        PdfRequest::GetInfo {
                            abs_path,
                            rel_path,
                            custom_lib,
                            reply,
                        } => {
                            let res = ensure_pdfium(&mut pdfium_opt, custom_lib.as_deref())
                                .and_then(|pdfium| {
                                    let bytes = load_pdf_bytes(&mut file_cache, &abs_path)?;
                                    handle_get_info(pdfium, bytes, &rel_path)
                                });
                            let _ = reply.send(res);
                        }
                        PdfRequest::RenderPage {
                            abs_path,
                            page_index,
                            width_px,
                            generation: req_gen,
                            custom_lib,
                            reply,
                        } => {
                            let latest = gen_worker.load(Ordering::Acquire);
                            if req_gen > 0 && req_gen < latest {
                                let _ = reply.send(Err(AppError::Runner("Stale tile dropped".into())));
                                continue;
                            }
                            let cache_key = (
                                abs_path.to_string_lossy().to_string(),
                                page_index,
                                width_px,
                            );
                            if let Some(hit) = tile_cache.get(&cache_key) {
                                let _ = reply.send(Ok(hit.clone()));
                                continue;
                            }
                            let res = ensure_pdfium(&mut pdfium_opt, custom_lib.as_deref())
                                .and_then(|pdfium| {
                                    let bytes = load_pdf_bytes(&mut file_cache, &abs_path)?;
                                    handle_render_page(pdfium, bytes, page_index, width_px)
                                });
                            if let Ok(ref bytes) = res {
                                tile_cache.put(cache_key, bytes.clone());
                            }
                            let _ = reply.send(res);
                        }
                        PdfRequest::CropRegion {
                            abs_path,
                            page_index,
                            rect,
                            out_webp,
                            custom_lib,
                            reply,
                        } => {
                            let res = ensure_pdfium(&mut pdfium_opt, custom_lib.as_deref())
                                .and_then(|pdfium| {
                                    let bytes = load_pdf_bytes(&mut file_cache, &abs_path)?;
                                    handle_crop_region(
                                        pdfium,
                                        bytes,
                                        page_index,
                                        rect,
                                        out_webp.as_deref(),
                                    )
                                });
                            let _ = reply.send(res);
                        }
                        PdfRequest::ExtractText {
                            abs_path,
                            page_index,
                            rect,
                            custom_lib,
                            reply,
                        } => {
                            let res = ensure_pdfium(&mut pdfium_opt, custom_lib.as_deref())
                                .and_then(|pdfium| {
                                    let bytes = load_pdf_bytes(&mut file_cache, &abs_path)?;
                                    handle_extract_text(pdfium, bytes, page_index, rect)
                                });
                            let _ = reply.send(res);
                        }
                        PdfRequest::GetPageTextSpans {
                            abs_path,
                            page_index,
                            custom_lib,
                            reply,
                        } => {
                            let res = ensure_pdfium(&mut pdfium_opt, custom_lib.as_deref())
                                .and_then(|pdfium| {
                                    let bytes = load_pdf_bytes(&mut file_cache, &abs_path)?;
                                    handle_get_page_text_spans(pdfium, bytes, page_index)
                                });
                            let _ = reply.send(res);
                        }
                    }
                }
            })
            .expect("failed to spawn PDFium actor thread");

        Self { tx, generation }
    }

    pub fn bump_generation(&self) -> u64 {
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub async fn get_info(
        &self,
        abs_path: PathBuf,
        rel_path: String,
        custom_lib: Option<String>,
    ) -> AppResult<PdfDocInfo> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(PdfRequest::GetInfo {
                abs_path,
                rel_path,
                custom_lib,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn render_page_png(
        &self,
        abs_path: PathBuf,
        page_index: u16,
        width_px: u32,
        generation: u64,
        custom_lib: Option<String>,
    ) -> AppResult<Vec<u8>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(PdfRequest::RenderPage {
                abs_path,
                page_index,
                width_px,
                generation,
                custom_lib,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn crop_region(
        &self,
        abs_path: PathBuf,
        page_index: u16,
        rect: [f32; 4],
        out_webp: Option<PathBuf>,
        custom_lib: Option<String>,
    ) -> AppResult<Vec<u8>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(PdfRequest::CropRegion {
                abs_path,
                page_index,
                rect,
                out_webp,
                custom_lib,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn extract_text(
        &self,
        abs_path: PathBuf,
        page_index: u16,
        rect: [f32; 4],
        custom_lib: Option<String>,
    ) -> AppResult<String> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(PdfRequest::ExtractText {
                abs_path,
                page_index,
                rect,
                custom_lib,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }

    pub async fn get_page_text_spans(
        &self,
        abs_path: PathBuf,
        page_index: u16,
        custom_lib: Option<String>,
    ) -> AppResult<Vec<PdfTextSpan>> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(PdfRequest::GetPageTextSpans {
                abs_path,
                page_index,
                custom_lib,
                reply: tx,
            })
            .await
            .map_err(|_| AppError::ChannelClosed)?;
        rx.await.map_err(|_| AppError::ChannelClosed)?
    }
}

fn ensure_pdfium<'a>(
    slot: &'a mut Option<Pdfium>,
    custom_lib: Option<&str>,
) -> AppResult<&'a Pdfium> {
    if slot.is_none() {
        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Some(p) = custom_lib {
            if !p.trim().is_empty() {
                candidates.push(PathBuf::from(p.trim()));
            }
        }
        if let Ok(env_p) = std::env::var("PDFIUM_DYNAMIC_LIB_PATH") {
            if !env_p.trim().is_empty() {
                candidates.push(PathBuf::from(env_p));
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("pdfium.dll"));
                candidates.push(dir.join("resources/pdfium.dll"));
                candidates.push(dir.join("libpdfium.so"));
                candidates.push(dir.join("libpdfium.dylib"));
                // Dev mode: target/debug/atenas.exe -> ../../resources/pdfium.dll
                candidates.push(dir.join("../../resources/pdfium.dll"));
                candidates.push(dir.join("../../../src-tauri/resources/pdfium.dll"));
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("resources/pdfium.dll"));
            candidates.push(cwd.join("src-tauri/resources/pdfium.dll"));
            candidates.push(cwd.join("pdfium.dll"));
        }

        let mut bound = None;
        for cand in candidates {
            if cand.exists() {
                if let Ok(bindings) = Pdfium::bind_to_library(&cand) {
                    bound = Some(Pdfium::new(bindings));
                    break;
                }
            }
        }
        if bound.is_none() {
            if let Ok(bindings) = Pdfium::bind_to_system_library() {
                bound = Some(Pdfium::new(bindings));
            }
        }
        *slot = Some(bound.ok_or_else(|| {
            AppError::Runner(
                "Could not load pdfium.dll. Place pdfium.dll in src-tauri/resources/ or set pdf.pdfium_lib_path in .system/config.toml."
                    .into(),
            )
        })?);
    }
    Ok(slot.as_ref().unwrap())
}

/// Reads PDF bytes via Rust's Unicode-safe `std::fs::read` (fixes Windows non-ASCII paths in PDFium)
/// and caches recent PDFs in memory to avoid re-reading from disk on every page render.
fn load_pdf_bytes<'a>(
    file_cache: &'a mut LruCache<PathBuf, Vec<u8>>,
    abs_path: &Path,
) -> AppResult<&'a [u8]> {
    let key = abs_path.to_path_buf();
    if !file_cache.contains(&key) {
        let bytes = std::fs::read(abs_path)?;
        file_cache.put(key.clone(), bytes);
    }
    Ok(file_cache.get(&key).unwrap().as_slice())
}

fn resolve_destination_or_action_page(
    dest: Option<PdfDestination>,
    action: Option<PdfAction>,
) -> Option<u16> {
    if let Some(idx) = dest.and_then(|d| d.page_index().ok()) {
        return Some(idx.saturating_add(1));
    }
    if let Some(PdfAction::LocalDestination(local)) = action {
        if let Ok(d) = local.destination() {
            if let Ok(idx) = d.page_index() {
                return Some(idx.saturating_add(1));
            }
        }
    }
    None
}

fn collect_bookmark_siblings(start: Option<PdfBookmark>, depth: usize) -> Vec<PdfBookmarkItem> {
    if depth > 16 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut cur = start;
    while let Some(bm) = cur {
        let title = bm.title().unwrap_or_default().trim().to_string();
        let page = resolve_destination_or_action_page(bm.destination(), bm.action());
        let children = collect_bookmark_siblings(bm.first_child(), depth + 1);
        if !title.is_empty() || !children.is_empty() {
            out.push(PdfBookmarkItem {
                title: if title.is_empty() { "Untitled".to_string() } else { title },
                page,
                children,
            });
        }
        cur = bm.next_sibling();
    }
    out
}

fn handle_get_info(pdfium: &Pdfium, pdf_bytes: &[u8], rel_path: &str) -> AppResult<PdfDocInfo> {
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| AppError::Runner(format!("PDF load failed: {e}")))?;
    let mut pages = Vec::with_capacity(doc.pages().len() as usize);
    for page in doc.pages().iter() {
        let w = page.width().value;
        let h = page.height().value;
        let safe_w = if w > 1.0 { w } else { 595.0 };
        let safe_h = if h > 1.0 { h } else { 842.0 };
        let mut links = Vec::new();
        for link in page.links().iter() {
            let Some(target_page) =
                resolve_destination_or_action_page(link.destination(), link.action())
            else {
                continue;
            };
            if let Ok(r) = link.rect() {
                let x1 = (r.left().value / safe_w).clamp(0.0, 1.0);
                let x2 = (r.right().value / safe_w).clamp(0.0, 1.0);
                let y1 = (1.0 - r.top().value / safe_h).clamp(0.0, 1.0);
                let y2 = (1.0 - r.bottom().value / safe_h).clamp(0.0, 1.0);
                if x2 > x1 && y2 > y1 {
                    links.push(PdfPageLink {
                        rect: [x1, y1, x2, y2],
                        target_page,
                    });
                }
            }
        }
        pages.push(PdfPageDim {
            width: safe_w,
            height: safe_h,
            links,
        });
    }
    let bookmarks = collect_bookmark_siblings(doc.bookmarks().root(), 0);
    Ok(PdfDocInfo {
        file_path: rel_path.to_string(),
        page_count: pages.len() as u16,
        pages,
        bookmarks,
    })
}

fn handle_render_page(
    pdfium: &Pdfium,
    pdf_bytes: &[u8],
    page_index: u16,
    width_px: u32,
) -> AppResult<Vec<u8>> {
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| AppError::Runner(format!("PDF load failed: {e}")))?;
    let page = doc
        .pages()
        .get(page_index)
        .map_err(|e| AppError::Runner(format!("Invalid page {page_index}: {e}")))?;

    let render_cfg = PdfRenderConfig::new()
        .set_target_width(width_px.clamp(200, 3200) as i32)
        .render_form_data(true);

    let img = page
        .render_with_config(&render_cfg)
        .map_err(|e| AppError::Runner(format!("PDF render failed: {e}")))?
        .as_image();

    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, ImageFormat::Png)?;
    Ok(buf.into_inner())
}

fn handle_crop_region(
    pdfium: &Pdfium,
    pdf_bytes: &[u8],
    page_index: u16,
    rect: [f32; 4],
    out_webp: Option<&Path>,
) -> AppResult<Vec<u8>> {
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| AppError::Runner(format!("PDF load failed: {e}")))?;
    let page = doc
        .pages()
        .get(page_index)
        .map_err(|e| AppError::Runner(format!("Invalid page {page_index}: {e}")))?;

    // Render at high DPI for crisp crops & equation OCR
    let render_cfg = PdfRenderConfig::new().set_target_width(2200);
    let img = page
        .render_with_config(&render_cfg)
        .map_err(|e| AppError::Runner(format!("PDF render failed: {e}")))?
        .as_image();

    let w = img.width();
    let h = img.height();
    let x1 = (rect[0].min(rect[2]).clamp(0.0, 1.0) * w as f32).floor() as u32;
    let y1 = (rect[1].min(rect[3]).clamp(0.0, 1.0) * h as f32).floor() as u32;
    let x2 = (rect[0].max(rect[2]).clamp(0.0, 1.0) * w as f32).ceil() as u32;
    let y2 = (rect[1].max(rect[3]).clamp(0.0, 1.0) * h as f32).ceil() as u32;

    let crop_w = x2.saturating_sub(x1).max(4).min(w.saturating_sub(x1));
    let crop_h = y2.saturating_sub(y1).max(4).min(h.saturating_sub(y1));
    let cropped = img.crop_imm(x1, y1, crop_w, crop_h);

    if let Some(webp_path) = out_webp {
        let mut webp_buf = Cursor::new(Vec::new());
        cropped.write_to(&mut webp_buf, ImageFormat::WebP)?;
        atomic_write(webp_path, webp_buf.get_ref())?;
    }

    let mut png_buf = Cursor::new(Vec::new());
    cropped.write_to(&mut png_buf, ImageFormat::Png)?;
    Ok(png_buf.into_inner())
}

/// Native-first text extraction using PDFium's embedded text layer intersected with normalized [x1, y1, x2, y2].
fn handle_extract_text(
    pdfium: &Pdfium,
    pdf_bytes: &[u8],
    page_index: u16,
    rect: [f32; 4],
) -> AppResult<String> {
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| AppError::Runner(format!("PDF load failed: {e}")))?;
    let page = doc
        .pages()
        .get(page_index)
        .map_err(|e| AppError::Runner(format!("Invalid page {page_index}: {e}")))?;

    let pw = page.width().value;
    let ph = page.height().value;
    let left = rect[0].min(rect[2]).clamp(0.0, 1.0) * pw;
    let right = rect[0].max(rect[2]).clamp(0.0, 1.0) * pw;
    // Convert top-left normalized Y to PDFium bottom-left Y
    let top = (1.0 - rect[1].min(rect[3]).clamp(0.0, 1.0)) * ph;
    let bottom = (1.0 - rect[1].max(rect[3]).clamp(0.0, 1.0)) * ph;

    let text_page = page
        .text()
        .map_err(|e| AppError::Runner(format!("PDF text layer error: {e}")))?;
    let pdf_rect = PdfRect::new(
        PdfPoints::new(bottom),
        PdfPoints::new(left),
        PdfPoints::new(top),
        PdfPoints::new(right),
    );
    Ok(text_page.inside_rect(pdf_rect).trim().to_string())
}

/// Extracts line-grouped selectable text spans with normalized [x1, y1, x2, y2] bounds.
fn handle_get_page_text_spans(
    pdfium: &Pdfium,
    pdf_bytes: &[u8],
    page_index: u16,
) -> AppResult<Vec<PdfTextSpan>> {
    let doc = pdfium
        .load_pdf_from_byte_slice(pdf_bytes, None)
        .map_err(|e| AppError::Runner(format!("PDF load failed: {e}")))?;
    let page = doc
        .pages()
        .get(page_index)
        .map_err(|e| AppError::Runner(format!("Invalid page {page_index}: {e}")))?;

    let pw = page.width().value.max(1.0);
    let ph = page.height().value.max(1.0);
    let text_page = page
        .text()
        .map_err(|e| AppError::Runner(format!("PDF text layer error: {e}")))?;

    let mut spans: Vec<PdfTextSpan> = Vec::new();
    let mut cur_text = String::new();
    let mut cur_rect: [f32; 4] = [0.0; 4];
    let mut has_cur = false;
    let mut prev_mid_y = 0.0f32;
    let mut prev_right = 0.0f32;
    let mut prev_h = 0.0f32;

    for ch in text_page.chars().iter() {
        let Some(uc) = ch.unicode_char() else {
            continue;
        };
        if uc == '\r' || uc == '\n' {
            if has_cur && !cur_text.trim().is_empty() {
                spans.push(PdfTextSpan {
                    text: cur_text.clone(),
                    rect: cur_rect,
                });
            }
            cur_text.clear();
            has_cur = false;
            continue;
        }
        let Ok(bounds) = ch.loose_bounds() else {
            continue;
        };
        let x1 = (bounds.left().value / pw).clamp(0.0, 1.0);
        let x2 = (bounds.right().value / pw).clamp(0.0, 1.0);
        let y1 = (1.0 - (bounds.top().value / ph)).clamp(0.0, 1.0);
        let y2 = (1.0 - (bounds.bottom().value / ph)).clamp(0.0, 1.0);
        let min_x = x1.min(x2);
        let max_x = x1.max(x2);
        let min_y = y1.min(y2);
        let max_y = y1.max(y2);
        let h = (max_y - min_y).max(0.006);
        let mid_y = (min_y + max_y) * 0.5;

        let same_line = has_cur
            && (mid_y - prev_mid_y).abs() <= prev_h.max(h) * 0.65
            && (min_x - prev_right) <= 0.04
            && min_x >= prev_right - 0.015;

        if same_line {
            if min_x - prev_right > 0.004 && !cur_text.ends_with(' ') && uc != ' ' {
                cur_text.push(' ');
            }
            cur_text.push(uc);
            cur_rect[0] = cur_rect[0].min(min_x);
            cur_rect[1] = cur_rect[1].min(min_y);
            cur_rect[2] = cur_rect[2].max(max_x);
            cur_rect[3] = cur_rect[3].max(max_y);
        } else {
            if has_cur && !cur_text.trim().is_empty() {
                spans.push(PdfTextSpan {
                    text: cur_text.clone(),
                    rect: cur_rect,
                });
            }
            cur_text.clear();
            cur_text.push(uc);
            cur_rect = [min_x, min_y, max_x, max_y];
            has_cur = true;
        }
        prev_mid_y = mid_y;
        prev_right = max_x;
        prev_h = h;
    }

    if has_cur && !cur_text.trim().is_empty() {
        spans.push(PdfTextSpan {
            text: cur_text,
            rect: cur_rect,
        });
    }

    Ok(spans)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdfium_binds_and_renders_pdf() {
        let mut slot = None;
        let pdfium = ensure_pdfium(&mut slot, None).expect("pdfium.dll should load");
        // Test with accented Unicode filename (Portuguese) to verify Windows path safety
        let tmp = std::env::temp_dir().join(format!(
            "atenas_cálculo_test_{}.pdf",
            uuid::Uuid::now_v7()
        ));
        {
            let mut doc = pdfium.create_new_pdf().expect("create pdf");
            doc.pages_mut()
                .create_page_at_end(PdfPagePaperSize::a4())
                .expect("create page");
            doc.save_to_file(&tmp).expect("save pdf");
        }
        let bytes = std::fs::read(&tmp).expect("read bytes");
        let info = handle_get_info(pdfium, &bytes, "cálculo.pdf").expect("get_info");
        assert_eq!(info.page_count, 1);
        let png = handle_render_page(pdfium, &bytes, 0, 600).expect("render_page");
        assert!(png.len() > 100);
        let _ = std::fs::remove_file(&tmp);
    }
}
