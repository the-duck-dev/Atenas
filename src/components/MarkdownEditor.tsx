import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
} from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { selectNextOccurrence } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { createEffect, onCleanup, onMount } from "solid-js";
import {
  createImagePasteHandler,
  createLivePreviewExtension,
  darkEditorTheme,
  foldedLinesField,
  splitFrontmatterText,
} from "../editor/extensions";
import { createIntelligentTextChecker } from "../editor/textChecker";
import type { PdfDeepLinkTarget } from "../types";

export interface EditorActions {
  insertAtCursor: (snippet: string) => void;
  replaceSelection: (snippet: string) => void;
  getSelectedText: () => string;
  applyFix: (from: number, to: number, replacement: string) => void;
}

interface Props {
  noteId: string;
  filePath: string;
  content: string;
  sourceMode: boolean;
  hideDocTitle?: boolean;
  onChange: (newFullContent: string) => void;
  onOpenLink: (target: string) => void;
  onOpenPdf: (target: PdfDeepLinkTarget) => void;
  onContextMenu?: (e: MouseEvent) => void;
  onRegisterActions?: (actions: EditorActions | null) => void;
}

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.65em", fontWeight: "700", color: "var(--text)" },
  { tag: tags.heading2, fontSize: "1.35em", fontWeight: "600", color: "var(--text)" },
  { tag: tags.heading3, fontSize: "1.15em", fontWeight: "600", color: "var(--text)" },
  { tag: tags.strong, fontWeight: "700", color: "var(--text)" },
  { tag: tags.emphasis, fontStyle: "italic", color: "var(--text)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono)", color: "var(--accent-soft)" },
  { tag: tags.link, color: "var(--accent)", textDecoration: "underline" },
  { tag: tags.meta, color: "var(--muted)" },
]);

function wrapSelection(view: EditorView, marker: string): boolean {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  if (from === to) {
    const insert = `${marker}${marker}`;
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + marker.length },
    });
    return true;
  }
  if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= marker.length * 2) {
    const unwrapped = selected.slice(marker.length, selected.length - marker.length);
    view.dispatch({
      changes: { from, to, insert: unwrapped },
      selection: { anchor: from, head: from + unwrapped.length },
    });
    return true;
  }
  const wrapped = `${marker}${selected}${marker}`;
  view.dispatch({
    changes: { from, to, insert: wrapped },
    selection: { anchor: from + marker.length, head: from + marker.length + selected.length },
  });
  return true;
}

function handleListEnter(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const line = view.state.doc.lineAt(sel.head);
  // Match unordered (-, *, +), task (- [ ] / - [x]), or ordered (1.) list items
  const listMatch = line.text.match(
    /^([ \t]*)([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|(\d+)\.\s+)(.*)$/
  );
  if (!listMatch) return false;

  const indent = listMatch[1];
  const fullMarker = listMatch[2];
  const numStr = listMatch[3];
  const rest = listMatch[4];
  const markerEndPos = line.from + indent.length + fullMarker.length;

  // Only intercept when cursor is at or after the marker
  if (sel.head < markerEndPos) return false;

  // Empty list item: outdent one level, or exit list if at root level
  if (rest.trim().length === 0) {
    if (indent.length > 0) {
      const nextIndent = indent.endsWith("\t")
        ? indent.slice(0, -1)
        : indent.length >= 4
          ? indent.slice(0, -4)
          : "";
      const nextLine = `${nextIndent}${fullMarker}`;
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: nextLine },
        selection: { anchor: line.from + nextLine.length },
      });
    } else {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
      });
    }
    return true;
  }

  // Non-empty list item: continue list with matching indent & marker
  const nextMarker = numStr
    ? `${Number(numStr) + 1}. `
    : fullMarker.replace(/\[[xX]\]/, "[ ]");
  const insert = `\n${indent}${nextMarker}`;
  view.dispatch({
    changes: { from: sel.head, to: sel.head, insert },
    selection: { anchor: sel.head + insert.length },
  });
  return true;
}

export function MarkdownEditor(props: Props) {
  let hostEl!: HTMLDivElement;
  let view: EditorView | undefined;
  const previewCompartment = new Compartment();

  let currentNoteId = props.noteId;
  let currentFilePath = props.filePath;
  let currentSourceMode = props.sourceMode;
  let frontmatterPrefix = "";
  let suppressOnChange = false;

  const getVisibleText = (fullContent: string, sourceMode: boolean) => {
    if (sourceMode) {
      frontmatterPrefix = "";
      return fullContent;
    }
    const { prefix, body } = splitFrontmatterText(fullContent);
    // In Live mode with dedicated Page Title header, hide the leading "# Title\n" line
    // so the document's unique title stays separate from common H1 headings in the body.
    if (props.hideDocTitle !== false) {
      const titleMatch = body.match(/^([ \t]*# [^\r\n]*(?:\r?\n){0,2})/);
      if (titleMatch) {
        frontmatterPrefix = prefix + titleMatch[1];
        return body.slice(titleMatch[1].length);
      }
    }
    frontmatterPrefix = prefix;
    return body;
  };

  onMount(() => {
    const initialDoc = getVisibleText(props.content, props.sourceMode);
    const state = EditorState.create({
      doc: initialDoc,
      extensions: [
        darkEditorTheme,
        EditorState.allowMultipleSelections.of(true),
        drawSelection(),
        EditorView.contentAttributes.of({
          spellcheck: "true",
          autocorrect: "on",
          autocapitalize: "sentences",
        }),
        indentUnit.of("    "),
        foldedLinesField,
        history(),
        keymap.of([
          {
            key: "Enter",
            run: handleListEnter,
          },
          {
            key: "Mod-d",
            run: selectNextOccurrence,
          },
          {
            key: "Mod-b",
            run: (v) => wrapSelection(v, "**"),
          },
          {
            key: "Mod-i",
            run: (v) => wrapSelection(v, "*"),
          },
          {
            key: "Tab",
            run: indentMore,
          },
          {
            key: "Shift-Tab",
            run: indentLess,
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.domEventHandlers({
          keydown(e, v) {
            // Wrap selected text with $...$ or "..." when pressing $ (Shift+4) or " (Shift+')
            if (
              (e.key === "$" || e.key === '"') &&
              !e.ctrlKey &&
              !e.metaKey &&
              !e.altKey
            ) {
              if (!v.state.selection.main.empty) {
                e.preventDefault();
                wrapSelection(v, e.key);
                return true;
              }
            }
            return false;
          },
        }),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(markdownHighlight),
        EditorView.lineWrapping,
        createIntelligentTextChecker(),
        previewCompartment.of(
          createLivePreviewExtension(
            () => currentNoteId,
            () => currentFilePath,
            () => currentSourceMode,
            (target) => props.onOpenLink(target),
            (target) => props.onOpenPdf(target)
          )
        ),
        createImagePasteHandler(() => currentNoteId),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !suppressOnChange) {
            const visible = update.state.doc.toString();
            const full = currentSourceMode ? visible : frontmatterPrefix + visible;
            props.onChange(full);
          }
        }),
      ],
    });

    view = new EditorView({
      state,
      parent: hostEl,
    });

    props.onRegisterActions?.({
      insertAtCursor: (snippet: string) => {
        if (!view) return;
        const pos = view.state.selection.main.head;
        view.dispatch({
          changes: { from: pos, to: pos, insert: snippet },
          selection: { anchor: pos + snippet.length },
        });
        view.focus();
      },
      replaceSelection: (snippet: string) => {
        if (!view) return;
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: snippet },
          selection: { anchor: from + snippet.length },
        });
        view.focus();
      },
      getSelectedText: () => {
        if (!view) return "";
        const { from, to } = view.state.selection.main;
        return view.state.sliceDoc(from, to);
      },
      applyFix: (from: number, to: number, replacement: string) => {
        if (!view) return;
        const len = view.state.doc.length;
        if (from < 0 || to > len || from > to) return;
        view.dispatch({
          changes: { from, to, insert: replacement },
          selection: { anchor: from + replacement.length },
        });
        view.focus();
      },
    });
  });

  // Sync when switching tabs, toggling source mode, or receiving external updates
  createEffect(() => {
    const nextNoteId = props.noteId;
    const nextPath = props.filePath;
    const nextContent = props.content;
    const nextSourceMode = props.sourceMode;
    const metaChanged =
      nextNoteId !== currentNoteId ||
      nextPath !== currentFilePath ||
      nextSourceMode !== currentSourceMode;

    currentNoteId = nextNoteId;
    currentFilePath = nextPath;
    currentSourceMode = nextSourceMode;

    if (!view) return;

    const targetVisible = getVisibleText(nextContent, nextSourceMode);
    const currentVisible = view.state.doc.toString();

    if (currentVisible !== targetVisible) {
      suppressOnChange = true;
      view.dispatch({
        changes: { from: 0, to: currentVisible.length, insert: targetVisible },
        effects: metaChanged
          ? previewCompartment.reconfigure(
              createLivePreviewExtension(
                () => currentNoteId,
                () => currentFilePath,
                () => currentSourceMode,
                (target) => props.onOpenLink(target),
                (target) => props.onOpenPdf(target)
              )
            )
          : undefined,
      });
      suppressOnChange = false;
    } else if (metaChanged) {
      view.dispatch({
        effects: previewCompartment.reconfigure(
          createLivePreviewExtension(
            () => currentNoteId,
            () => currentFilePath,
            () => currentSourceMode,
            (target) => props.onOpenLink(target),
            (target) => props.onOpenPdf(target)
          )
        ),
      });
    }
  });

  onCleanup(() => {
    props.onRegisterActions?.(null);
    view?.destroy();
  });

  return (
    <div
      class="cm-host"
      ref={hostEl}
      onContextMenu={(e) => props.onContextMenu?.(e)}
    />
  );
}
