import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";
import { api } from "../api";
import { mountCardBlockView } from "../components/CardBlockView";
import { mountCodeBlockView } from "../components/CodeBlockView";
import { mountGalleryBlockView } from "../components/GalleryBlockView";
import type { PdfDeepLinkTarget } from "../types";
import {
  TableWidget,
  isTableSeparatorLine,
  parseMarkdownTableLines,
} from "./tableWidget";

export const darkEditorTheme = EditorView.theme(
  {
    "&": {
      color: "var(--text)",
      backgroundColor: "transparent",
      fontFamily: "var(--font-editor)",
      fontSize: "var(--editor-font-size, 15px)",
    },
    ".cm-content": {
      caretColor: "var(--accent)",
      padding: "8px 0 120px 24px",
      fontFamily: "var(--font-editor)",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeft: "2px solid var(--accent)",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
      backgroundColor: "var(--accent-dim)",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(128, 128, 128, 0.06)",
      borderRadius: "4px",
    },
    ".cm-gutters": {
      display: "none",
    },
  },
  { dark: true }
);

// --- Collapsible Headings & Lists Fold State ---

export const toggleFoldLineEffect = StateEffect.define<number>();

export const foldedLinesField = StateField.define<Set<number>>({
  create: () => new Set<number>(),
  update(folded, tr) {
    let next = folded;
    if (tr.docChanged && folded.size > 0) {
      const remapped = new Set<number>();
      for (const oldLine of folded) {
        if (oldLine >= 1 && oldLine <= tr.startState.doc.lines) {
          const oldPos = tr.startState.doc.line(oldLine).from;
          const newPos = tr.changes.mapPos(oldPos, 1);
          remapped.add(tr.state.doc.lineAt(newPos).number);
        }
      }
      next = remapped;
    }
    for (const eff of tr.effects) {
      if (eff.is(toggleFoldLineEffect)) {
        const copy = new Set(next);
        if (copy.has(eff.value)) {
          copy.delete(eff.value);
        } else {
          copy.add(eff.value);
        }
        next = copy;
      }
    }
    return next;
  },
});

class FoldToggleWidget extends WidgetType {
  constructor(
    readonly lineNum: number,
    readonly collapsed: boolean
  ) {
    super();
  }

  eq(other: FoldToggleWidget): boolean {
    return this.lineNum === other.lineNum && this.collapsed === other.collapsed;
  }

  toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `cm-fold-toggle ${this.collapsed ? "collapsed" : ""}`;
    btn.textContent = this.collapsed ? "▸" : "▾";
    btn.title = this.collapsed ? "Expand section" : "Collapse section";
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({ effects: toggleFoldLineEffect.of(this.lineNum) });
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class FoldedSummaryWidget extends WidgetType {
  constructor(
    readonly lineNum: number,
    readonly hiddenLines: number
  ) {
    super();
  }

  eq(other: FoldedSummaryWidget): boolean {
    return this.lineNum === other.lineNum && this.hiddenLines === other.hiddenLines;
  }

  toDOM(view: EditorView): HTMLElement {
    const pill = document.createElement("span");
    pill.className = "cm-folded-pill";
    pill.textContent = `⋯ ${this.hiddenLines} ${this.hiddenLines === 1 ? "line" : "lines"}`;
    pill.title = "Click to expand";
    pill.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({ effects: toggleFoldLineEffect.of(this.lineNum) });
    });
    return pill;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly charPos: number
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked && this.charPos === other.charPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-live-checkbox";
    input.checked = this.checked;
    input.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({
        changes: {
          from: this.charPos,
          to: this.charPos + 1,
          insert: this.checked ? " " : "x",
        },
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly fromPos: number
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return (
      this.tex === other.tex &&
      this.displayMode === other.displayMode &&
      this.fromPos === other.fromPos
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.displayMode ? "div" : "span");
    el.className = this.displayMode ? "cm-math-block" : "cm-math-inline";
    const renderedTex = this.tex.replace(/\*\*([^*\n]+?)\*\*/g, (_, inner: string) =>
      /^\\[a-zA-Z]+/.test(inner.trim())
        ? `\\boldsymbol{${inner}}`
        : `\\textbf{${inner}}`
    );
    try {
      katex.render(renderedTex, el, {
        displayMode: this.displayMode,
        throwOnError: false,
      });
    } catch {
      el.textContent = this.tex;
    }
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const offset = this.displayMode ? 2 : 1;
      const targetPos = Math.min(view.state.doc.length, this.fromPos + offset);
      view.dispatch({
        selection: { anchor: targetPos },
      });
      view.focus();
    });
    return el;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ExternalImageWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly alt: string,
    readonly fromPos: number
  ) {
    super();
  }

  eq(other: ExternalImageWidget): boolean {
    return (
      this.url === other.url &&
      this.alt === other.alt &&
      this.fromPos === other.fromPos
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-live-image-wrap";
    const img = document.createElement("img");
    img.src = this.url;
    img.alt = this.alt || "Image";
    img.className = "cm-live-image";
    img.loading = "lazy";
    img.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const targetPos = Math.min(view.state.doc.length, this.fromPos + 2);
      view.dispatch({ selection: { anchor: targetPos } });
      view.focus();
    });
    img.addEventListener("error", () => {
      img.style.display = "none";
      const err = document.createElement("span");
      err.className = "cm-live-image-error";
      err.textContent = `🖼 Failed to load image: ${this.url}`;
      wrap.appendChild(err);
    });
    wrap.appendChild(img);
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class CitationWidget extends WidgetType {
  constructor(
    readonly targets: string[],
    readonly onOpen: (target: string) => void
  ) {
    super();
  }

  eq(other: CitationWidget): boolean {
    return (
      this.targets.length === other.targets.length &&
      this.targets.every((t, i) => t === other.targets[i])
    );
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-cite-group";
    this.targets.forEach((target, idx) => {
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "cm-cite-badge";
      badge.textContent = `[${idx + 1}: ${target}]`;
      badge.title = `Open cited source: ${target}`;
      badge.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.onOpen(target);
      });
      wrap.appendChild(badge);
    });
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  constructor(readonly level: number = 0) {
    super();
  }

  eq(other: BulletWidget): boolean {
    return this.level === other.level;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = `cm-live-bullet cm-live-bullet-lvl-${this.level % 3}`;
    const glyphs = ["•", "◦", "▪"];
    span.textContent = `${glyphs[this.level % 3]} `;
    return span;
  }
}

class HrWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const hr = document.createElement("hr");
    hr.className = "cm-live-hr";
    return hr;
  }
}

class WikiLinkWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly label: string,
    readonly onOpenLink: (target: string) => void
  ) {
    super();
  }

  eq(other: WikiLinkWidget): boolean {
    return this.target === other.target && this.label === other.label;
  }

  toDOM(): HTMLElement {
    const a = document.createElement("span");
    a.className = "cm-wiki-link";
    a.textContent = this.label;
    a.title = `Open "${this.target}"`;
    a.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpenLink(this.target);
    });
    return a;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function parseDirectiveMeta(
  meta: string,
  target: string
): { lang: string; mode: string; flags: string } {
  let lang = "";
  let mode = "terminal";
  let flags = "";

  const langMatch = meta.match(/lang\s*=\s*([^\s,]+)/i);
  if (langMatch) lang = langMatch[1].trim();

  const modeMatch = meta.match(/mode\s*=\s*([^\s,]+)/i);
  if (modeMatch) mode = modeMatch[1].trim();

  const flagsQuoted = meta.match(/flags\s*=\s*"([^"]*)"/i);
  if (flagsQuoted) {
    flags = flagsQuoted[1];
  } else {
    const flagsBare = meta.match(/flags\s*=\s*([^\s,]+)/i);
    if (flagsBare) flags = flagsBare[1];
  }

  if (!lang) {
    const ext = target.split(".").pop()?.toLowerCase() ?? "python";
    lang = ext === "py" ? "python" : ext === "js" ? "javascript" : ext;
  }
  return { lang, mode, flags };
}

function parseGalleryMeta(meta: string): {
  cols: number;
  rows: number;
  showBase: boolean;
} {
  const cMatch = meta.match(/cols\s*=\s*(\d+)/i);
  const rMatch = meta.match(/rows\s*=\s*(\d+)/i);
  const bMatch = meta.match(/show_base\s*=\s*(true|false)/i);
  return {
    cols: cMatch ? Number(cMatch[1]) : 3,
    rows: rMatch ? Number(rMatch[1]) : 2,
    showBase: bMatch ? bMatch[1].toLowerCase() === "true" : false,
  };
}

function parsePdfTarget(target: string): PdfDeepLinkTarget | null {
  const [pathPart, hashPart] = target.split("#");
  if (!pathPart) return null;
  let page = 1;
  let highlightRect: [number, number, number, number] | undefined;
  if (hashPart) {
    const pMatch = hashPart.match(/p=(\d+)/i);
    if (pMatch) page = Math.max(1, Number(pMatch[1]));
    const rMatch = hashPart.match(/rect=([\d.]+),([\d.]+),([\d.]+),([\d.]+)/i);
    if (rMatch) {
      highlightRect = [
        Number(rMatch[1]),
        Number(rMatch[2]),
        Number(rMatch[3]),
        Number(rMatch[4]),
      ];
    }
  }
  return { filePath: pathPart.trim(), page, highlightRect };
}

class DirectiveWidget extends WidgetType {
  constructor(
    readonly kind: "code" | "card" | "pdf" | "asset" | "gallery",
    readonly target: string,
    readonly meta: string,
    readonly noteId: string,
    readonly tabId: string,
    readonly onOpenPdf: (target: PdfDeepLinkTarget) => void,
    readonly onOpenLink: (target: string) => void,
    readonly isSelected = false
  ) {
    super();
  }

  eq(other: DirectiveWidget): boolean {
    return (
      this.kind === other.kind &&
      this.target === other.target &&
      this.meta === other.meta &&
      this.noteId === other.noteId &&
      this.tabId === other.tabId &&
      this.isSelected === other.isSelected
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement("div");
    if (this.isSelected) {
      wrapper.classList.add("cm-directive-selected");
    }

    if (this.kind === "code") {
      wrapper.classList.add("cm-code-widget-wrap");
      const parsed = parseDirectiveMeta(this.meta, this.target);
      const dispose = mountCodeBlockView(wrapper, {
        tabId: this.tabId,
        noteId: this.noteId,
        relCodePath: this.target,
        lang: parsed.lang,
        mode: parsed.mode,
        flags: parsed.flags,
      });
      (wrapper as HTMLElement & { __dispose?: () => void }).__dispose = dispose;
      return wrapper;
    }

    if (this.kind === "card") {
      wrapper.classList.add("cm-code-widget-wrap");
      const dispose = mountCardBlockView(wrapper, {
        noteId: this.noteId,
        filePath: this.tabId,
        groupId: this.target,
      });
      (wrapper as HTMLElement & { __dispose?: () => void }).__dispose = dispose;
      return wrapper;
    }

    if (this.kind === "gallery") {
      wrapper.className = "cm-code-widget-wrap";
      const { cols, rows, showBase } = parseGalleryMeta(this.meta);
      const rawPrefix = `![[gallery:${this.target}`;
      const dispose = mountGalleryBlockView(wrapper, {
        noteId: this.noteId,
        source: this.target,
        initialCols: cols,
        initialRows: rows,
        initialShowBase: showBase,
        onOpenNote: (fp) => this.onOpenLink(fp),
        onUpdateDirective: (newSource, nextCols, nextRows, nextShowBase) => {
          const doc = view.state.doc;
          for (let i = 1; i <= doc.lines; i++) {
            const line = doc.line(i);
            if (line.text.trim().startsWith(rawPrefix) && line.text.trim().endsWith("]]")) {
              const replacement = `![[gallery:${newSource} | cols=${nextCols}, rows=${nextRows}, show_base=${nextShowBase}]]`;
              if (line.text !== replacement) {
                view.dispatch({
                  changes: { from: line.from, to: line.to, insert: replacement },
                });
              }
              break;
            }
          }
        },
      });
      (wrapper as HTMLElement & { __dispose?: () => void }).__dispose = dispose;
      return wrapper;
    }

    if (this.kind === "pdf") {
      wrapper.className = "cm-pdf-clip-card";
      const parsed = parsePdfTarget(this.target);
      if (parsed) {
        if (parsed.highlightRect) {
          const img = document.createElement("img");
          img.className = "cm-asset-image";
          img.alt = `${parsed.filePath} p.${parsed.page}`;
          wrapper.appendChild(img);
          void api
            .resolvePdfCropUrl(
              this.noteId,
              parsed.filePath,
              parsed.page,
              parsed.highlightRect
            )
            .then((url) => {
              img.src = url;
            });
        }
        const caption = document.createElement("div");
        caption.className = "cm-pdf-clip-caption";
        caption.textContent = `📑 ${parsed.filePath} · p.${parsed.page} (click to open)`;
        wrapper.appendChild(caption);
        wrapper.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.onOpenPdf(parsed);
        });
      }
      return wrapper;
    }

    wrapper.className = `cm-directive-widget cm-directive-${this.kind}`;
    const img = document.createElement("img");
    img.className = "cm-asset-image";
    img.alt = this.target;
    wrapper.appendChild(img);
    void api.resolveAuxAssetUrl(this.noteId, this.target).then((url) => {
      img.src = url;
    });
    return wrapper;
  }

  destroy(dom: HTMLElement): void {
    const disposer = (dom as HTMLElement & { __dispose?: () => void }).__dispose;
    if (disposer) disposer();
  }

  ignoreEvent(): boolean {
    return (
      this.kind === "code" ||
      this.kind === "card" ||
      this.kind === "pdf" ||
      this.kind === "gallery"
    );
  }
}

function cursorOverlaps(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function cursorInsidePrefix(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.empty) {
      if (range.head >= from && range.head < to) return true;
    } else if (range.from < to && range.to > from) {
      return true;
    }
  }
  return false;
}

function indentWidth(lineText: string): number {
  let count = 0;
  for (const ch of lineText) {
    if (ch === " ") count += 1;
    else if (ch === "\t") count += 2;
    else break;
  }
  return count;
}

interface DecoItem {
  from: number;
  to: number;
  deco: Decoration;
  order: number; // 0 = line, 1 = before-widget, 2 = replace/mark
}

function buildDecorations(
  state: EditorState,
  noteId: string,
  tabId: string,
  sourceMode: boolean,
  onOpenLink: (target: string) => void,
  onOpenPdf: (target: PdfDeepLinkTarget) => void
): DecorationSet {
  if (sourceMode) {
    return Decoration.none;
  }

  const folded = state.field(foldedLinesField, false) ?? new Set<number>();
  const items: DecoItem[] = [];
  const replacedSpans: Array<{ from: number; to: number }> = [];
  const doc = state.doc;
  const fullText = doc.toString();

  const overlapsReplaced = (from: number, to: number) =>
    replacedSpans.some((s) => from < s.to && to > s.from);

  // Track fenced code blocks
  const codeFenceRanges: Array<{ from: number; to: number }> = [];
  let inFence = false;
  let fenceStart = 0;
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    if (/^\s*```/.test(line.text)) {
      if (!inFence) {
        inFence = true;
        fenceStart = line.from;
      } else {
        codeFenceRanges.push({ from: fenceStart, to: line.to });
        inFence = false;
      }
    }
  }
  if (inFence) {
    codeFenceRanges.push({ from: fenceStart, to: doc.length });
  }
  const inCodeFence = (from: number, to: number) =>
    codeFenceRanges.some((r) => from < r.to && to > r.from);

  // 1. Line-level live preview + collapsible headings + collapsible lists + checkboxes
  let skipUntilLine = 0;
  for (let i = 1; i <= doc.lines; i++) {
    if (i <= skipUntilLine) continue;
    const line = doc.line(i);
    if (inCodeFence(line.from, line.to)) continue;

    // Transclusion directives: ![[kind:target | meta]] — stay interactive when selected like Notion
    const dirMatch = line.text.match(
      /^!\[\[(code|card|pdf|asset|gallery):([^|\]]+?)(?:\|([^\]]+))?\]\]$/
    );
    if (dirMatch) {
      const kind = dirMatch[1] as "code" | "card" | "pdf" | "asset" | "gallery";
      const target = dirMatch[2].trim();
      const meta = (dirMatch[3] ?? "").trim();
      const isSelected = cursorOverlaps(state, line.from, line.to);
      items.push({
        from: line.from,
        to: line.to,
        deco: Decoration.replace({
          widget: new DirectiveWidget(
            kind,
            target,
            meta,
            noteId,
            tabId,
            onOpenPdf,
            onOpenLink,
            isSelected
          ),
        }),
        order: 2,
      });
      replacedSpans.push({ from: line.from, to: line.to });
      continue;
    }

    // Horizontal rule
    if (
      /^\s*([-*_])\1{2,}\s*$/.test(line.text) &&
      !cursorOverlaps(state, line.from, line.to)
    ) {
      items.push({
        from: line.from,
        to: line.to,
        deco: Decoration.replace({ widget: new HrWidget() }),
        order: 2,
      });
      replacedSpans.push({ from: line.from, to: line.to });
      continue;
    }

    // GFM Markdown Table block
    if (
      line.text.includes("|") &&
      i + 1 <= doc.lines &&
      !inCodeFence(line.from, doc.line(i + 1).to) &&
      isTableSeparatorLine(doc.line(i + 1).text)
    ) {
      const tableLines: string[] = [line.text, doc.line(i + 1).text];
      let endLineNum = i + 1;
      while (endLineNum + 1 <= doc.lines) {
        const nextLine = doc.line(endLineNum + 1);
        if (
          inCodeFence(nextLine.from, nextLine.to) ||
          !nextLine.text.trim() ||
          !nextLine.text.includes("|")
        ) {
          break;
        }
        tableLines.push(nextLine.text);
        endLineNum += 1;
      }
      const parsed = parseMarkdownTableLines(tableLines);
      if (parsed) {
        const blockFrom = line.from;
        const blockTo = doc.line(endLineNum).to;
        const rawText = state.sliceDoc(blockFrom, blockTo);
        const isSelected = cursorOverlaps(state, blockFrom, blockTo);
        items.push({
          from: blockFrom,
          to: blockTo,
          deco: Decoration.replace({
            widget: new TableWidget(rawText, parsed, blockFrom, blockTo, isSelected),
          }),
          order: 2,
        });
        replacedSpans.push({ from: blockFrom, to: blockTo });
        skipUntilLine = endLineNum;
        continue;
      }
    }

    // Collapsible Headings: # Title .. ###### Title
    const headingMatch = line.text.match(/^(#{1,6})(\s+)/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const markerEnd = line.from + headingMatch[0].length;
      items.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: `cm-live-h cm-live-h${level}` }),
        order: 0,
      });

      // Find section end line (until next heading of <= level)
      let foldEndLine = i;
      for (let j = i + 1; j <= doc.lines; j++) {
        const nextLine = doc.line(j);
        const hm = nextLine.text.match(/^(#{1,6})\s+/);
        if (hm && hm[1].length <= level) break;
        foldEndLine = j;
      }

      const isFolded = folded.has(i) && foldEndLine > i;
      if (foldEndLine > i) {
        items.push({
          from: line.from,
          to: line.from,
          deco: Decoration.widget({
            widget: new FoldToggleWidget(i, isFolded),
            side: -1,
          }),
          order: 1,
        });
      }

      if (!cursorInsidePrefix(state, line.from, markerEnd)) {
        items.push({
          from: line.from,
          to: markerEnd,
          deco: Decoration.replace({}),
          order: 2,
        });
        replacedSpans.push({ from: line.from, to: markerEnd });
      }

      if (isFolded) {
        const endPos = doc.line(foldEndLine).to;
        items.push({
          from: line.to,
          to: endPos,
          deco: Decoration.replace({
            widget: new FoldedSummaryWidget(i, foldEndLine - i),
          }),
          order: 2,
        });
        replacedSpans.push({ from: line.to, to: endPos });
        skipUntilLine = foldEndLine;
      }
      continue;
    }

    // Blockquotes: > text
    const quoteMatch = line.text.match(/^(\s*>\s+)/);
    if (quoteMatch) {
      const markerEnd = line.from + quoteMatch[0].length;
      items.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: "cm-live-blockquote" }),
        order: 0,
      });
      if (!cursorInsidePrefix(state, line.from, markerEnd)) {
        items.push({
          from: line.from,
          to: markerEnd,
          deco: Decoration.replace({}),
          order: 2,
        });
        replacedSpans.push({ from: line.from, to: markerEnd });
      }
      continue;
    }

    // Check for nested collapsible list children
    const listMatch = line.text.match(/^(\s*)(?:([-*+])|(\d+\.))\s+/);
    let listFoldEnd = i;
    const baseIndent = listMatch ? indentWidth(listMatch[1]) : 0;
    const listLevel = baseIndent > 0 ? Math.ceil(baseIndent / 4) : 0;

    if (listMatch) {
      if (listLevel > 0) {
        items.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({
            attributes: { style: `padding-left: ${listLevel * 26}px;` },
          }),
          order: 0,
        });
      }
      for (let j = i + 1; j <= doc.lines; j++) {
        const nextText = doc.line(j).text;
        if (nextText.trim().length === 0) break;
        if (indentWidth(nextText) > baseIndent) {
          listFoldEnd = j;
        } else {
          break;
        }
      }
    }
    const isListFolded = listFoldEnd > i && folded.has(i);
    if (listFoldEnd > i && listMatch) {
      const markerStart = line.from + listMatch[1].length;
      items.push({
        from: markerStart,
        to: markerStart,
        deco: Decoration.widget({
          widget: new FoldToggleWidget(i, isListFolded),
          side: -1,
        }),
        order: 1,
      });
    }

    // Interactive Task Checkboxes: - [ ] or - [x]
    const taskMatch = line.text.match(/^(\s*)([-*+]\s+\[)([ xX])(\]\s+)/);
    if (taskMatch) {
      const checked = taskMatch[3].toLowerCase() === "x";
      const markerStart = line.from + taskMatch[1].length;
      const charPos = markerStart + taskMatch[2].length;
      const markerEnd = charPos + 1 + taskMatch[4].length;
      if (checked) {
        items.push({
          from: line.from,
          to: line.from,
          deco: Decoration.line({ class: "cm-live-task-done" }),
          order: 0,
        });
      }
      if (!cursorInsidePrefix(state, line.from, markerEnd)) {
        if (taskMatch[1].length > 0) {
          items.push({
            from: line.from,
            to: markerStart,
            deco: Decoration.replace({}),
            order: 2,
          });
          replacedSpans.push({ from: line.from, to: markerStart });
        }
        items.push({
          from: markerStart,
          to: markerEnd,
          deco: Decoration.replace({
            widget: new CheckboxWidget(checked, charPos),
          }),
          order: 2,
        });
        replacedSpans.push({ from: markerStart, to: markerEnd });
      }
    } else {
      // Standard unordered list bullets: - item or * item
      const bulletMatch = line.text.match(/^(\s*)([-*+]\s+)/);
      if (bulletMatch) {
        const markerStart = line.from + bulletMatch[1].length;
        const markerEnd = markerStart + bulletMatch[2].length;
        if (!cursorInsidePrefix(state, line.from, markerEnd)) {
          if (bulletMatch[1].length > 0) {
            items.push({
              from: line.from,
              to: markerStart,
              deco: Decoration.replace({}),
              order: 2,
            });
            replacedSpans.push({ from: line.from, to: markerStart });
          }
          items.push({
            from: markerStart,
            to: markerEnd,
            deco: Decoration.replace({ widget: new BulletWidget(listLevel) }),
            order: 2,
          });
          replacedSpans.push({ from: markerStart, to: markerEnd });
        }
      } else if (listMatch && listMatch[1].length > 0 && !cursorInsidePrefix(state, line.from, line.from + listMatch[1].length)) {
        // Ordered list (1. item): hide raw leading spaces since padding-left handles indentation
        const indentEnd = line.from + listMatch[1].length;
        items.push({
          from: line.from,
          to: indentEnd,
          deco: Decoration.replace({}),
          order: 2,
        });
        replacedSpans.push({ from: line.from, to: indentEnd });
      }
    }

    if (isListFolded) {
      const endPos = doc.line(listFoldEnd).to;
      items.push({
        from: line.to,
        to: endPos,
        deco: Decoration.replace({
          widget: new FoldedSummaryWidget(i, listFoldEnd - i),
        }),
        order: 2,
      });
      replacedSpans.push({ from: line.to, to: endPos });
      skipUntilLine = listFoldEnd;
    }
  }

  // 2. Display math $$...$$
  let m: RegExpExecArray | null;
  const blockMathRegex = /\$\$([\s\S]+?)\$\$/g;
  while ((m = blockMathRegex.exec(fullText)) !== null) {
    const from = m.index;
    const to = from + m[0].length;
    if (
      !inCodeFence(from, to) &&
      !overlapsReplaced(from, to) &&
      !cursorOverlaps(state, from, to)
    ) {
      items.push({
        from,
        to,
        deco: Decoration.replace({ widget: new MathWidget(m[1].trim(), true, from) }),
        order: 2,
      });
      replacedSpans.push({ from, to });
    }
  }

  // 3. Inline math $...$
  const inlineMathRegex = /(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g;
  while ((m = inlineMathRegex.exec(fullText)) !== null) {
    const from = m.index;
    const to = from + m[0].length;
    if (
      !inCodeFence(from, to) &&
      !overlapsReplaced(from, to) &&
      !cursorOverlaps(state, from, to)
    ) {
      items.push({
        from,
        to,
        deco: Decoration.replace({ widget: new MathWidget(m[1].trim(), false, from) }),
        order: 2,
      });
      replacedSpans.push({ from, to });
    }
  }

  // 4. Wiki-links [[Target]] or [[Target|Alias]]
  const wikiRegex = /(?<!!)\[\[([^\]\r\n]+)\]\]/g;
  while ((m = wikiRegex.exec(fullText)) !== null) {
    const from = m.index;
    const to = from + m[0].length;
    if (
      !inCodeFence(from, to) &&
      !overlapsReplaced(from, to) &&
      !cursorOverlaps(state, from, to)
    ) {
      const [rawTarget, rawAlias] = m[1].split("|");
      const target = rawTarget.trim();
      const label = (rawAlias ?? rawTarget).trim();
      if (target) {
        items.push({
          from,
          to,
          deco: Decoration.replace({
            widget: new WikiLinkWidget(target, label, onOpenLink),
          }),
          order: 2,
        });
        replacedSpans.push({ from, to });
      }
    }
  }

  // 4b. Inline citations ^[Page A | Page B] and highlighted fragments ==text==
  const citeRegex = /\^\[([^\]\r\n]+)\]/g;
  while ((m = citeRegex.exec(fullText)) !== null) {
    const from = m.index;
    const to = from + m[0].length;
    if (
      !inCodeFence(from, to) &&
      !overlapsReplaced(from, to) &&
      !cursorOverlaps(state, from, to)
    ) {
      const targets = m[1]
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      if (targets.length > 0) {
        items.push({
          from,
          to,
          deco: Decoration.replace({
            widget: new CitationWidget(targets, onOpenLink),
          }),
          order: 2,
        });
        replacedSpans.push({ from, to });
      }
    }
  }

  // 4c. External markdown images: ![alt](https://...)
  const extImgRegex = /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g;
  while ((m = extImgRegex.exec(fullText)) !== null) {
    const from = m.index;
    const to = from + m[0].length;
    if (
      !inCodeFence(from, to) &&
      !overlapsReplaced(from, to) &&
      !cursorOverlaps(state, from, to)
    ) {
      items.push({
        from,
        to,
        deco: Decoration.replace({
          widget: new ExternalImageWidget(m[2].trim(), m[1].trim(), from),
        }),
        order: 2,
      });
      replacedSpans.push({ from, to });
    }
  }

  // 5. Inline formatting: **bold**, ==highlight/citation==, ~~strike~~, `code`, *italic*
  const inlineFormats: Array<{ regex: RegExp; delimLen: number; cls: string }> = [
    { regex: /\*\*([^*\n]+?)\*\*/g, delimLen: 2, cls: "cm-live-strong" },
    { regex: /==([^=\n]+?)==/g, delimLen: 2, cls: "cm-cite-fragment" },
    { regex: /~~([^~\n]+?)~~/g, delimLen: 2, cls: "cm-live-strike" },
    { regex: /`([^`\n]+?)`/g, delimLen: 1, cls: "cm-live-code" },
    { regex: /(?<!\*)\*([^*\n]+?)\*(?!\*)/g, delimLen: 1, cls: "cm-live-em" },
  ];

  for (const fmt of inlineFormats) {
    while ((m = fmt.regex.exec(fullText)) !== null) {
      const from = m.index;
      const to = from + m[0].length;
      const innerFrom = from + fmt.delimLen;
      const innerTo = to - fmt.delimLen;
      const canWrap =
        fmt.cls === "cm-live-strong"
          ? !overlapsReplaced(from, innerFrom) && !overlapsReplaced(innerTo, to)
          : !overlapsReplaced(from, to);
      if (
        !inCodeFence(from, to) &&
        canWrap &&
        !cursorOverlaps(state, from, to)
      ) {
        items.push({ from, to: innerFrom, deco: Decoration.replace({}), order: 2 });
        items.push({
          from: innerFrom,
          to: innerTo,
          deco: Decoration.mark({ class: fmt.cls }),
          order: 2,
        });
        items.push({ from: innerTo, to, deco: Decoration.replace({}), order: 2 });
        replacedSpans.push({ from, to: innerFrom }, { from: innerTo, to });
      }
    }
  }

  // Sort strictly by (from, order, to) for RangeSetBuilder
  items.sort((a, b) => {
    if (a.from !== b.from) return a.from - b.from;
    if (a.order !== b.order) return a.order - b.order;
    return a.to - b.to;
  });

  const builder = new RangeSetBuilder<Decoration>();
  for (const item of items) {
    builder.add(item.from, item.to, item.deco);
  }
  return builder.finish();
}

export function createLivePreviewExtension(
  getNoteId: () => string,
  getTabId: () => string,
  getSourceMode: () => boolean,
  onOpenLink: (target: string) => void,
  onOpenPdf: (target: PdfDeepLinkTarget) => void
) {
  return StateField.define<DecorationSet>({
    create(state) {
      return buildDecorations(
        state,
        getNoteId(),
        getTabId(),
        getSourceMode(),
        onOpenLink,
        onOpenPdf
      );
    },
    update(deco, tr) {
      const foldChanged = tr.effects.some((e) => e.is(toggleFoldLineEffect));
      if (tr.docChanged || tr.selection || tr.reconfigured || foldChanged) {
        return buildDecorations(
          tr.state,
          getNoteId(),
          getTabId(),
          getSourceMode(),
          onOpenLink,
          onOpenPdf
        );
      }
      return deco;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

export function createImagePasteHandler(getNoteId: () => string) {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const items = event.clipboardData?.items;
      if (!items) return false;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (!file) continue;
          event.preventDefault();
          const noteId = getNoteId();
          void file.arrayBuffer().then(async (buf) => {
            const res = await api.pasteImage(noteId, new Uint8Array(buf));
            const pos = view.state.selection.main.head;
            const snippet = `![[asset:${res.rel_aux_path}]]`;
            view.dispatch({
              changes: { from: pos, to: pos, insert: snippet },
              selection: { anchor: pos + snippet.length },
            });
          });
          return true;
        }
      }
      return false;
    },
  });
}

/** Splits YAML frontmatter prefix from the visible Markdown body. */
export function splitFrontmatterText(raw: string): { prefix: string; body: string } {
  const match = raw.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
  if (!match) {
    return { prefix: "", body: raw };
  }
  const prefix = match[0];
  let body = raw.slice(prefix.length);
  if (body.startsWith("\r\n")) {
    return { prefix: prefix + "\r\n", body: body.slice(2) };
  }
  if (body.startsWith("\n")) {
    return { prefix: prefix + "\n", body: body.slice(1) };
  }
  return { prefix, body };
}
