import { createEffect, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { api } from "../api";
import type {
  PdfAnnotation,
  PdfBookmarkItem,
  PdfDocInfo,
  PdfOcrCompleteEvent,
  PdfOcrErrorEvent,
  PdfOcrManifest,
  PdfOcrProgressEvent,
  PdfTextSpan,
} from "../types";
import { AtenasIcon } from "./AtenasIcon";

type PdfTool = "select" | "crop" | "highlight" | "textbox";
type PdfViewMode = "continuous" | "single";

const MARKER_COLORS = [
  { name: "Amber", value: "#f59e0b" },
  { name: "Sage", value: "#4ade80" },
  { name: "Rose", value: "#fb7185" },
  { name: "Lavender", value: "#c084fc" },
];

const MAX_CACHED_PAGE_URLS = 14;

interface Props {
  filePath: string;
  initialPage?: number;
  highlightRect?: [number, number, number, number];
  activeNoteId?: string | null;
  onInsertIntoNote?: (snippet: string) => void;
  onPageChange?: (page: number) => void;
}

export function PdfViewerPane(props: Props) {
  let scrollEl: HTMLDivElement | undefined;

  const [docInfo, setDocInfo] = createSignal<PdfDocInfo | null>(null);
  const [viewMode, setViewMode] = createSignal<PdfViewMode>("continuous");
  const [showToc, setShowToc] = createSignal(false);
  const [currentPage, setCurrentPage] = createSignal(props.initialPage ?? 1);
  const [pageInput, setPageInput] = createSignal(String(props.initialPage ?? 1));
  const [zoom, setZoom] = createSignal(1.0);
  const [tool, setTool] = createSignal<PdfTool>("select");
  const [markerColor, setMarkerColor] = createSignal(MARKER_COLORS[0].value);
  const [status, setStatus] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [ocrEngine, setOcrEngine] = createSignal<"paddleocr" | "marker">("paddleocr");
  const [ocrManifest, setOcrManifest] = createSignal<PdfOcrManifest | null>(null);
  const [ocrProgress, setOcrProgress] = createSignal<PdfOcrProgressEvent | null>(null);
  const [textSourceMode, setTextSourceMode] = createSignal<"auto" | "ocr" | "native">("auto");

  const [pageUrls, setPageUrls] = createSignal<Record<number, string>>({});
  const [pageTextSpans, setPageTextSpans] = createSignal<Record<number, PdfTextSpan[]>>({});
  const [annotations, setAnnotations] = createSignal<PdfAnnotation[]>([]);
  const [highlightTarget, setHighlightTarget] = createSignal<{
    page: number;
    rect: [number, number, number, number];
  } | null>(
    props.highlightRect
      ? { page: props.initialPage ?? 1, rect: props.highlightRect }
      : null
  );

  const [selection, setSelection] = createSignal<{
    page: number;
    rect: [number, number, number, number];
  } | null>(null);

  let dragState: {
    page: number;
    el: HTMLDivElement;
    startX: number;
    startY: number;
  } | null = null;

  const pageEls = new Map<number, HTMLDivElement>();
  const inFlight = new Set<number>();
  const renderQueue: number[] = [];
  let activeRenders = 0;
  const MAX_CONCURRENT_RENDERS = 2;
  const lruOrder: number[] = [];
  let observer: IntersectionObserver | undefined;
  let saveAnnotTimer: number | undefined;
  let loadedFile = "";
  let lastHandledInitialPage = props.initialPage ?? 1;

  const clearAllUrls = () => {
    const urls = pageUrls();
    for (const u of Object.values(urls)) {
      URL.revokeObjectURL(u);
    }
    setPageUrls({});
    setPageTextSpans({});
    lruOrder.length = 0;
    inFlight.clear();
    renderQueue.length = 0;
  };

  const touchLru = (pageNum: number) => {
    const idx = lruOrder.indexOf(pageNum);
    if (idx >= 0) lruOrder.splice(idx, 1);
    lruOrder.push(pageNum);
  };

  const evictIfNeeded = () => {
    while (lruOrder.length > MAX_CACHED_PAGE_URLS) {
      const oldest = lruOrder.shift();
      if (oldest === undefined) break;
      setPageUrls((prev) => {
        const url = prev[oldest];
        if (url) URL.revokeObjectURL(url);
        const next = { ...prev };
        delete next[oldest];
        return next;
      });
    }
  };

  function pumpRenderQueue() {
    while (activeRenders < MAX_CONCURRENT_RENDERS && renderQueue.length > 0) {
      const pageNum = renderQueue.shift()!;
      const info = docInfo();
      if (!info || pageUrls()[pageNum] || inFlight.has(pageNum)) continue;
      inFlight.add(pageNum);
      activeRenders += 1;
      const widthPx = Math.round(780 * zoom() * (window.devicePixelRatio || 1));
      const targetFile = info.file_path;
      void api
        .renderPdfPage(targetFile, pageNum, widthPx)
        .then((buf) => {
          if (loadedFile !== targetFile) return;
          const blobPart =
            buf instanceof ArrayBuffer ? buf : new Uint8Array(buf as unknown as number[]);
          const url = URL.createObjectURL(new Blob([blobPart], { type: "image/png" }));
          setPageUrls((prev) => {
            if (prev[pageNum]) URL.revokeObjectURL(prev[pageNum]);
            return { ...prev, [pageNum]: url };
          });
          touchLru(pageNum);
          evictIfNeeded();
        })
        .catch((e) => {
          const msg = String(e);
          if (!msg.includes("Stale tile dropped")) {
            setStatus(msg);
          }
        })
        .finally(() => {
          inFlight.delete(pageNum);
          activeRenders -= 1;
          pumpRenderQueue();
        });
    }
  }

  function ensurePageTextLoaded(pageNum: number) {
    const info = docInfo();
    if (!info || pageTextSpans()[pageNum]) return;
    const targetFile = info.file_path;
    void api
      .getPdfPageTextSpans(targetFile, pageNum, textSourceMode())
      .then((spans) => {
        if (loadedFile !== targetFile) return;
        setPageTextSpans((prev) => ({ ...prev, [pageNum]: spans }));
      })
      .catch(() => {
        // ignore text layer failure on image-only PDFs
      });
  }

  function ensurePageRendered(pageNum: number) {
    const info = docInfo();
    if (!info || pageNum < 1 || pageNum > info.page_count) return;
    ensurePageTextLoaded(pageNum);
    if (pageUrls()[pageNum]) {
      touchLru(pageNum);
      return;
    }
    if (!inFlight.has(pageNum) && !renderQueue.includes(pageNum)) {
      renderQueue.push(pageNum);
      pumpRenderQueue();
    }
  }

  function setupObserver() {
    observer?.disconnect();
    if (!scrollEl || viewMode() !== "continuous") return;
    observer = new IntersectionObserver(
      (entries) => {
        let bestPage: number | null = null;
        let bestRatio = 0;
        for (const entry of entries) {
          const p = Number((entry.target as HTMLElement).dataset.page);
          if (!p) continue;
          if (entry.isIntersecting) {
            void ensurePageRendered(p);
            if (entry.intersectionRatio > bestRatio) {
              bestRatio = entry.intersectionRatio;
              bestPage = p;
            }
          }
        }
        if (bestPage !== null && bestPage !== currentPage()) {
          lastHandledInitialPage = bestPage;
          setCurrentPage(bestPage);
          setPageInput(String(bestPage));
          props.onPageChange?.(bestPage);
        }
      },
      { root: scrollEl, rootMargin: "500px 0px", threshold: [0, 0.25, 0.6] }
    );
    for (const el of pageEls.values()) {
      observer.observe(el);
    }
  }

  function goToPage(targetPage: number, smooth = false, notifyParent = true) {
    const info = docInfo();
    if (!info) return;
    const clamped = Math.max(1, Math.min(info.page_count, targetPage));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    if (notifyParent) {
      props.onPageChange?.(clamped);
    }
    void ensurePageRendered(clamped);
    if (viewMode() === "continuous") {
      if (clamped > 1) void ensurePageRendered(clamped - 1);
      if (clamped < info.page_count) void ensurePageRendered(clamped + 1);
      const el = pageEls.get(clamped);
      if (el) {
        el.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
      }
    }
  }

  async function loadDocument(filePath: string, jumpPage: number) {
    loadedFile = filePath;
    setStatus("Loading PDF...");
    clearAllUrls();
    pageEls.clear();
    try {
      const [info, annots, ocrStatus] = await Promise.all([
        api.openPdf(filePath),
        api.getPdfAnnotations(filePath),
        api.getPdfOcrStatus(filePath).catch(() => null),
      ]);
      // Abort if user switched to another PDF while loading
      if (loadedFile !== filePath) return;
      setDocInfo(info);
      setAnnotations(annots);
      setOcrManifest(ocrStatus);
      setOcrProgress(null);
      setStatus("");
      requestAnimationFrame(() => {
        if (viewMode() === "continuous") {
          setupObserver();
        }
        goToPage(jumpPage, false, false);
      });
    } catch (e) {
      setStatus(String(e));
    }
  }

  function persistAnnotations(next: PdfAnnotation[]) {
    setAnnotations(next);
    const info = docInfo();
    if (!info) return;
    window.clearTimeout(saveAnnotTimer);
    saveAnnotTimer = window.setTimeout(() => {
      void api.savePdfAnnotations(info.file_path, next);
    }, 200);
  }

  createEffect(() => {
    const fp = props.filePath;
    const targetPage = props.initialPage ?? 1;
    const hl = props.highlightRect;

    if (fp && fp !== loadedFile) {
      lastHandledInitialPage = targetPage;
      setHighlightTarget(hl ? { page: targetPage, rect: hl } : null);
      void loadDocument(fp, targetPage);
    } else if (fp && fp === loadedFile && targetPage !== lastHandledInitialPage) {
      lastHandledInitialPage = targetPage;
      setHighlightTarget(hl ? { page: targetPage, rect: hl } : null);
      goToPage(targetPage, true, false);
    }
  });

  const unlisteners: UnlistenFn[] = [];

  onMount(() => {
    void api
      .getSettings()
      .then((s) => {
        if (s.pdf?.ocr_engine === "marker" || s.pdf?.ocr_engine === "paddleocr") {
          setOcrEngine(s.pdf.ocr_engine);
        }
      })
      .catch(() => {});

    void Promise.all([
      listen<PdfOcrProgressEvent>("pdf-ocr-progress", (ev) => {
        if (ev.payload.file_path !== loadedFile) return;
        setOcrProgress(ev.payload);
        setStatus(`${ev.payload.message} (${ev.payload.percent}%)`);
      }),
      listen<PdfOcrCompleteEvent>("pdf-ocr-complete", (ev) => {
        if (ev.payload.file_path !== loadedFile) return;
        setOcrProgress(null);
        void api.getPdfOcrStatus(ev.payload.file_path).then((m) => setOcrManifest(m));
        setPageTextSpans({});
        ensurePageTextLoaded(currentPage());
        setStatus(`Full-PDF OCR complete (${ev.payload.engine}).`);
      }),
      listen<PdfOcrErrorEvent>("pdf-ocr-error", (ev) => {
        if (ev.payload.file_path !== loadedFile) return;
        setOcrProgress(null);
        void api.getPdfOcrStatus(ev.payload.file_path).then((m) => setOcrManifest(m));
        setStatus(
          ev.payload.error.includes("Cancelled")
            ? "OCR cancelled."
            : `OCR error: ${ev.payload.error}`
        );
      }),
    ]).then((fns) => unlisteners.push(...fns));
  });

  onCleanup(() => {
    for (const u of unlisteners) u();
    observer?.disconnect();
    window.clearTimeout(saveAnnotTimer);
    clearAllUrls();
  });

  const toNorm = (e: PointerEvent, el: HTMLDivElement) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };

  const onPagePointerDown = (pageNum: number, el: HTMLDivElement, e: PointerEvent) => {
    if (e.button !== 0) return;
    if (tool() === "select") return;
    if ((e.target as HTMLElement).closest(".pdf-textbox-node, .pdf-annot-del")) return;

    const pt = toNorm(e, el);
    if (tool() === "textbox") {
      const id = `tb_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const next: PdfAnnotation[] = [
        ...annotations(),
        {
          id,
          kind: "textbox",
          page: pageNum,
          x: Math.min(0.75, pt.x),
          y: pt.y,
          width: 0.24,
          text: "",
          color: markerColor(),
        },
      ];
      persistAnnotations(next);
      return;
    }

    dragState = { page: pageNum, el, startX: pt.x, startY: pt.y };
    setSelection({ page: pageNum, rect: [pt.x, pt.y, pt.x, pt.y] });
    const onWinMove = (ev: PointerEvent) => onPagePointerMove(ev);
    const onWinUp = () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinUp);
      onPagePointerUp();
    };
    window.addEventListener("pointermove", onWinMove);
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinUp);
  };

  const onPagePointerMove = (e: PointerEvent) => {
    if (!dragState) return;
    const pt = toNorm(e, dragState.el);
    setSelection({
      page: dragState.page,
      rect: [
        Math.min(dragState.startX, pt.x),
        Math.min(dragState.startY, pt.y),
        Math.max(dragState.startX, pt.x),
        Math.max(dragState.startY, pt.y),
      ],
    });
  };

  const onPagePointerUp = () => {
    if (!dragState) return;
    const curSel = selection();
    dragState = null;
    if (!curSel) return;
    const [x1, y1, x2, y2] = curSel.rect;
    if (x2 - x1 < 0.01 || y2 - y1 < 0.008) {
      setSelection(null);
      return;
    }

    if (tool() === "highlight") {
      const id = `hl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      persistAnnotations([
        ...annotations(),
        {
          id,
          kind: "highlight",
          page: curSel.page,
          rect: curSel.rect,
          color: markerColor(),
        },
      ]);
      setSelection(null);
    }
  };

  const deleteAnnotation = (id: string) => {
    persistAnnotations(annotations().filter((a) => a.id !== id));
  };

  const updateTextboxText = (id: string, text: string) => {
    persistAnnotations(annotations().map((a) => (a.id === id ? { ...a, text } : a)));
  };

  const startTextboxDrag = (
    tb: PdfAnnotation,
    el: HTMLDivElement,
    e: PointerEvent
  ) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".pdf-annot-del")) return;
    e.preventDefault();
    e.stopPropagation();
    const startPt = toNorm(e, el);
    const origX = tb.x ?? 0.1;
    const origY = tb.y ?? 0.1;
    const w = tb.width ?? 0.24;

    const onMove = (ev: PointerEvent) => {
      const pt = toNorm(ev, el);
      const nx = Math.max(0, Math.min(1 - w, origX + (pt.x - startPt.x)));
      const ny = Math.max(0, Math.min(0.92, origY + (pt.y - startPt.y)));
      setAnnotations((prev) =>
        prev.map((a) => (a.id === tb.id ? { ...a, x: nx, y: ny } : a))
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      persistAnnotations(annotations());
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  async function handleClipToNote() {
    const sel = selection();
    const info = docInfo();
    if (!sel || !info) return;
    if (!props.activeNoteId || !props.onInsertIntoNote) {
      setStatus("Open a note in the workspace to insert a PDF clip.");
      return;
    }
    setBusy(true);
    try {
      const res = await api.cropPdfRegion(
        props.activeNoteId,
        info.file_path,
        sel.page,
        sel.rect
      );
      props.onInsertIntoNote(`\n\n${res.directive}\n`);
      setStatus("Clip inserted into active note.");
      setSelection(null);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleOcr(mode: "text" | "latex") {
    const sel = selection();
    const info = docInfo();
    if (!sel || !info) return;
    setBusy(true);
    setStatus(mode === "latex" ? "Running LaTeX OCR..." : "Extracting text...");
    try {
      const res = await api.ocrPdfRegion(info.file_path, sel.page, sel.rect, mode);
      if (props.onInsertIntoNote) {
        props.onInsertIntoNote(`\n\n${res.text}\n`);
        setStatus(`Inserted via ${res.source}`);
      } else {
        await navigator.clipboard.writeText(res.text);
        setStatus(`Copied to clipboard (${res.source})`);
      }
      setSelection(null);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function handleStartFullOcr() {
    const info = docInfo();
    if (!info) return;
    try {
      const m = await api.startPdfOcr(info.file_path, ocrEngine(), false);
      setOcrManifest(m);
      setStatus(`Starting ${ocrEngine()} OCR on ${info.page_count} pages...`);
    } catch (e) {
      setStatus(String(e));
    }
  }

  async function handleCancelFullOcr() {
    const info = docInfo();
    if (!info) return;
    try {
      await api.cancelPdfOcr(info.file_path);
      setStatus("Cancelling OCR...");
    } catch (e) {
      setStatus(String(e));
    }
  }

  async function handleExportOcrNote() {
    const info = docInfo();
    if (!info) return;
    setBusy(true);
    try {
      const note = await api.exportPdfOcrNote(info.file_path);
      setStatus(`Exported OCR note: ${note.file_path}`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setBusy(false);
    }
  }

  function cycleTextSourceMode() {
    const next = textSourceMode() === "auto" ? "ocr" : "auto";
    setTextSourceMode(next);
    setPageTextSpans({});
    ensurePageTextLoaded(currentPage());
    setStatus(next === "ocr" ? "Text layer: OCR cache" : "Text layer: Auto (Native + OCR)");
  }

  function handleChangeZoom(delta: number) {
    const next = Math.min(2.2, Math.max(0.6, +(zoom() + delta).toFixed(2)));
    setZoom(next);
    clearAllUrls();
    requestAnimationFrame(() => {
      if (viewMode() === "continuous") {
        setupObserver();
      }
      void ensurePageRendered(currentPage());
    });
  }

  function switchViewMode(mode: PdfViewMode) {
    setViewMode(mode);
    if (mode === "continuous") {
      requestAnimationFrame(() => {
        setupObserver();
        goToPage(currentPage(), false, false);
      });
    } else {
      observer?.disconnect();
      void ensurePageRendered(currentPage());
    }
  }

  const boxStyle = (r: [number, number, number, number]) => ({
    left: `${r[0] * 100}%`,
    top: `${r[1] * 100}%`,
    width: `${(r[2] - r[0]) * 100}%`,
    height: `${(r[3] - r[1]) * 100}%`,
  });

  const renderPageSlot = (pageNum: number, width: number, height: number) => {
    let slotEl!: HTMLDivElement;
    const pageAnnots = () => annotations().filter((a) => a.page === pageNum);
    const displayW = () => Math.round(760 * zoom());
    const displayH = () => Math.max(200, Math.round(displayW() * (height / Math.max(1, width))));

    return (
      <div
        class={`pdf-page-slot tool-${tool()}`}
        data-page={pageNum}
        ref={(el) => {
          slotEl = el;
          pageEls.set(pageNum, el);
          if (viewMode() === "continuous") {
            observer?.observe(el);
          }
        }}
        style={{
          width: `${displayW()}px`,
          height: `${displayH()}px`,
        }}
        onPointerDown={(e) => onPagePointerDown(pageNum, slotEl, e)}
      >
        <Show
          when={pageUrls()[pageNum]}
          fallback={<div class="pdf-page-placeholder">Rendering page {pageNum}...</div>}
        >
          {(url) => <img class="pdf-page-img" src={url()} draggable={false} />}
        </Show>

        <Show when={tool() === "select" && (pageTextSpans()[pageNum]?.length ?? 0) > 0}>
          <div class="pdf-text-layer">
            <For each={pageTextSpans()[pageNum]}>
              {(span) => {
                const hPx = Math.max(8, (span.rect[3] - span.rect[1]) * displayH());
                return (
                  <span
                    class="pdf-text-span"
                    style={{
                      left: `${span.rect[0] * 100}%`,
                      top: `${span.rect[1] * 100}%`,
                      width: `${Math.max(0.5, (span.rect[2] - span.rect[0]) * 100)}%`,
                      height: `${Math.max(0.8, (span.rect[3] - span.rect[1]) * 100)}%`,
                      "font-size": `${Math.max(7, hPx * 0.82)}px`,
                    }}
                  >
                    {span.text}
                  </span>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={tool() === "select"}>
          <For each={docInfo()?.pages[pageNum - 1]?.links ?? []}>
            {(lnk) => (
              <button
                type="button"
                class="pdf-internal-link"
                style={boxStyle(lnk.rect)}
                title={`Jump to page ${lnk.target_page}`}
                onClick={(e) => {
                  e.stopPropagation();
                  goToPage(lnk.target_page, true);
                }}
              />
            )}
          </For>
        </Show>

        <Show when={highlightTarget() && highlightTarget()!.page === pageNum}>
          <div class="pdf-highlight-box" style={boxStyle(highlightTarget()!.rect)} />
        </Show>

        <For each={pageAnnots().filter((a) => a.kind === "highlight" && a.rect)}>
          {(hl) => (
            <div
              class="pdf-marker-rect"
              style={{
                ...boxStyle(hl.rect!),
                background: hl.color,
              }}
            >
              <button
                class="pdf-annot-del"
                title="Delete highlight"
                onClick={(e) => {
                  e.stopPropagation();
                  deleteAnnotation(hl.id);
                }}
              >
                ×
              </button>
            </div>
          )}
        </For>

        <For each={pageAnnots().filter((a) => a.kind === "textbox")}>
          {(tb) => (
            <div
              class="pdf-textbox-node"
              style={{
                left: `${(tb.x ?? 0.1) * 100}%`,
                top: `${(tb.y ?? 0.1) * 100}%`,
                width: `${(tb.width ?? 0.24) * 100}%`,
                "border-color": tb.color,
              }}
            >
              <div
                class="pdf-textbox-head"
                style={{ background: tb.color, cursor: "move" }}
                title="Drag to move note"
                onPointerDown={(e) => startTextboxDrag(tb, slotEl, e)}
              >
                <span>Note</span>
                <button
                  class="pdf-annot-del"
                  title="Delete text box"
                  onClick={() => deleteAnnotation(tb.id)}
                >
                  ×
                </button>
              </div>
              <textarea
                class="pdf-textbox-input"
                placeholder="Write on PDF..."
                rows={2}
                value={tb.text ?? ""}
                onInput={(e) => updateTextboxText(tb.id, e.currentTarget.value)}
              />
            </div>
          )}
        </For>

        <Show when={selection() && selection()!.page === pageNum}>
          <div
            class="pdf-selection-box"
            style={{
              ...boxStyle(selection()!.rect),
              "border-color": tool() === "highlight" ? markerColor() : undefined,
            }}
          />
        </Show>

        <div class="pdf-page-num-badge">{pageNum}</div>
      </div>
    );
  };

  return (
    <div
      class="pdf-tab-container"
      onPointerMove={onPagePointerMove}
      onPointerUp={onPagePointerUp}
    >
      <div class="pdf-toolbar">
        <div class="pdf-tool-group">
          <button
            class={`code-btn ${tool() === "select" ? "code-btn-active" : ""}`}
            onClick={() => {
              setTool("select");
              setSelection(null);
            }}
            title="Select and copy text directly from PDF"
          >
            <AtenasIcon name="cursor" size={13} /> Select Text
          </button>
          <button
            class={`code-btn ${tool() === "crop" ? "code-btn-active" : ""}`}
            onClick={() => {
              setTool("crop");
              setSelection(null);
            }}
            title="Select region to clip or OCR"
          >
            <AtenasIcon name="scissors" size={13} /> Crop / OCR
          </button>
          <button
            class={`code-btn ${tool() === "highlight" ? "code-btn-active" : ""}`}
            onClick={() => {
              setTool("highlight");
              setSelection(null);
            }}
            title="Drag to highlight text"
          >
            <AtenasIcon name="highlight" size={13} /> Highlight
          </button>
          <button
            class={`code-btn ${tool() === "textbox" ? "code-btn-active" : ""}`}
            onClick={() => {
              setTool("textbox");
              setSelection(null);
            }}
            title="Click anywhere on a page to place a text box"
          >
            <AtenasIcon name="text-box" size={13} /> Text Box
          </button>

          <Show when={tool() === "highlight" || tool() === "textbox"}>
            <div class="marker-palette">
              <For each={MARKER_COLORS}>
                {(c) => (
                  <button
                    class={`marker-dot ${markerColor() === c.value ? "selected" : ""}`}
                    style={{ background: c.value }}
                    title={c.name}
                    onClick={() => setMarkerColor(c.value)}
                  />
                )}
              </For>
            </div>
          </Show>
        </div>

        <div class="pdf-nav">
          <button
            class={`code-btn ${showToc() ? "code-btn-active" : ""}`}
            title="Toggle PDF Table of Contents / Index"
            onClick={() => setShowToc((v) => !v)}
          >
            <AtenasIcon name="pdf" size={13} /> Index
          </button>
          <div class="segmented-control" style={{ "margin-right": "4px" }}>
            <button
              class={viewMode() === "continuous" ? "active" : ""}
              onClick={() => switchViewMode("continuous")}
              title="Continuous vertical scrolling"
            >
              Scroll
            </button>
            <button
              class={viewMode() === "single" ? "active" : ""}
              onClick={() => switchViewMode("single")}
              title="Single page-by-page view"
            >
              Page
            </button>
          </div>

          <button
            class="code-btn"
            disabled={!docInfo() || currentPage() <= 1}
            onClick={() => goToPage(currentPage() - 1, true)}
          >
            ◀
          </button>
          <form
            class="pdf-page-form"
            onSubmit={(e) => {
              e.preventDefault();
              const num = Number(pageInput());
              if (Number.isFinite(num)) goToPage(num, true);
            }}
          >
            <input
              class="pdf-page-input"
              type="text"
              value={pageInput()}
              onInput={(e) => setPageInput(e.currentTarget.value)}
            />
            <span class="pdf-page-indicator">/ {docInfo()?.page_count ?? 0}</span>
          </form>
          <button
            class="code-btn"
            disabled={!docInfo() || currentPage() >= (docInfo()?.page_count ?? 1)}
            onClick={() => goToPage(currentPage() + 1, true)}
          >
            ▶
          </button>

          <button class="code-btn" onClick={() => handleChangeZoom(-0.15)}>
            −
          </button>
          <span class="pdf-page-indicator">{Math.round(zoom() * 100)}%</span>
          <button class="code-btn" onClick={() => handleChangeZoom(0.15)}>
            +
          </button>
          <button
            class="code-btn"
            title="Copy page deep-link directive for notes"
            onClick={() => {
              const info = docInfo();
              if (!info) return;
              const link = `![[pdf:${info.file_path}#p=${currentPage()}]]`;
              if (props.onInsertIntoNote) {
                props.onInsertIntoNote(`\n\n${link}\n`);
                setStatus(`Inserted link to page ${currentPage()}`);
              } else {
                void navigator.clipboard.writeText(link);
                setStatus(`Copied link to page ${currentPage()}`);
              }
            }}
          >
            <AtenasIcon name="link" size={13} /> Link p.{currentPage()}
          </button>

          <div class="pdf-ocr-controls" style={{ display: "inline-flex", gap: "4px", "align-items": "center" }}>
            <select
              class="code-btn"
              value={ocrEngine()}
              disabled={ocrManifest()?.status === "running" || Boolean(ocrProgress())}
              onChange={(e) =>
                setOcrEngine(e.currentTarget.value === "marker" ? "marker" : "paddleocr")
              }
              title="Select local full-PDF OCR engine"
            >
              <option value="paddleocr">PaddleOCR</option>
              <option value="marker">Marker</option>
            </select>

            <Show
              when={ocrManifest()?.status === "running" || Boolean(ocrProgress())}
              fallback={
                <button
                  class="code-btn"
                  disabled={!docInfo() || busy()}
                  onClick={() => void handleStartFullOcr()}
                  title="Run full-PDF OCR locally with the selected engine"
                >
                  OCR PDF
                </button>
              }
            >
              <button
                class="code-btn"
                onClick={() => void handleCancelFullOcr()}
                title="Cancel running OCR job"
              >
                Cancel OCR
              </button>
            </Show>

            <Show when={ocrManifest()?.markdown_path}>
              <button
                class="code-btn"
                disabled={busy()}
                onClick={() => void handleExportOcrNote()}
                title="Export full-PDF OCR Markdown as a vault note"
              >
                Export Note
              </button>
            </Show>

            <Show when={(ocrManifest()?.pages_completed ?? 0) > 0}>
              <button
                class={`code-btn ${textSourceMode() === "ocr" ? "code-btn-active" : ""}`}
                onClick={() => cycleTextSourceMode()}
                title="Toggle between Auto (Native + OCR fallback) and OCR-only text layer"
              >
                {textSourceMode() === "ocr" ? "Text: OCR" : "Text: Auto"}
              </button>
            </Show>
          </div>
        </div>
      </div>

      <Show when={selection() && tool() === "crop"}>
        <div class="pdf-crop-bar">
          <span>Region on page {selection()!.page}</span>
          <div class="pdf-crop-actions">
            <Show when={props.onInsertIntoNote}>
              <button
                class="code-btn code-btn-run"
                disabled={busy()}
                onClick={() => void handleClipToNote()}
              >
                Clip to Note
              </button>
            </Show>
            <button
              class="code-btn"
              disabled={busy()}
              onClick={() => void handleOcr("text")}
            >
              Extract Text
            </button>
            <button
              class="code-btn"
              disabled={busy()}
              onClick={() => void handleOcr("latex")}
            >
              OCR → $LaTeX$
            </button>
            <button class="code-btn" onClick={() => setSelection(null)}>
              Cancel
            </button>
          </div>
        </div>
      </Show>

      <Show when={status()}>
        <div class="pdf-status-bar">{status()}</div>
      </Show>

      <div class="pdf-body-row">
        <Show when={showToc()}>
          <aside class="pdf-toc-sidebar">
            <div class="pdf-toc-header">
              <span>Table of Contents</span>
              <button class="tab-close" onClick={() => setShowToc(false)}>
                ×
              </button>
            </div>
            <div class="pdf-toc-list">
              <Show
                when={(docInfo()?.bookmarks?.length ?? 0) > 0}
                fallback={
                  <div class="pdf-toc-empty">
                    No embedded table of contents found in this PDF.
                  </div>
                }
              >
                {(() => {
                  const renderItems = (
                    items: PdfBookmarkItem[],
                    depth: number
                  ): JSX.Element => (
                    <For each={items}>
                      {(item) => (
                        <>
                          <button
                            type="button"
                            class={`pdf-toc-item ${
                              item.page && item.page === currentPage() ? "active" : ""
                            }`}
                            style={{ "padding-left": `${10 + depth * 12}px` }}
                            disabled={!item.page}
                            onClick={() => {
                              if (item.page) goToPage(item.page, true);
                            }}
                          >
                            <span class="pdf-toc-title">{item.title}</span>
                            <Show when={item.page}>
                              <span class="pdf-toc-page">p.{item.page}</span>
                            </Show>
                          </button>
                          <Show when={item.children.length > 0}>
                            {renderItems(item.children, depth + 1)}
                          </Show>
                        </>
                      )}
                    </For>
                  );
                  return renderItems(docInfo()?.bookmarks ?? [], 0);
                })()}
              </Show>
            </div>
          </aside>
        </Show>

        <div
          class="pdf-scroll-area"
          ref={scrollEl}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              handleChangeZoom(e.deltaY < 0 ? 0.15 : -0.15);
            }
          }}
        >
          <div
            class="pdf-pages-column"
            style={{ width: `${Math.round(760 * zoom())}px` }}
          >
            <Show
              when={viewMode() === "continuous"}
              fallback={
                <Show when={docInfo()?.pages[currentPage() - 1]}>
                  {(dim) => renderPageSlot(currentPage(), dim().width, dim().height)}
                </Show>
              }
            >
              <For each={docInfo()?.pages ?? []}>
                {(dim, idx) => renderPageSlot(idx() + 1, dim.width, dim.height)}
              </For>
            </Show>
          </div>
        </div>
      </div>
    </div>
  );
}
