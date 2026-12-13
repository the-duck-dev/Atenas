import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { api } from "./api";
import { AtenasIcon, UserIcon } from "./components/AtenasIcon";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { PdfViewerPane } from "./components/PdfViewerPane";
import { disposeTabTerminals } from "./editor/terminalStore";
import { applyAppearance, loadUiSettings } from "./uiSettings";
import type { NoteDocument } from "./types";

interface Props {
  kind: "note" | "pdf";
  filePath: string;
  initialPage?: number;
}

export function DetachedTabApp(props: Props) {
  const [doc, setDoc] = createSignal<NoteDocument | null>(null);
  const [sourceMode, setSourceMode] = createSignal(false);
  const [status, setStatus] = createSignal("Saved");
  let saveTimer: number | undefined;
  let dirty = false;

  onMount(async () => {
    applyAppearance(loadUiSettings().appearance);
    const onStorage = () => applyAppearance(loadUiSettings().appearance);
    window.addEventListener("storage", onStorage);
    onCleanup(() => window.removeEventListener("storage", onStorage));

    if (props.kind === "note") {
      const loaded = await api.readNote(props.filePath);
      setDoc(loaded);

      const unlisten = await api.onNoteUpdated(async ({ file_path }) => {
        if (file_path === props.filePath && !dirty) {
          const refreshed = await api.readNote(props.filePath);
          setDoc(refreshed);
        }
      });

      onCleanup(() => {
        unlisten();
        window.clearTimeout(saveTimer);
        disposeTabTerminals(props.filePath);
        void api.stopTabProcesses(props.filePath);
      });
    }
  });

  function handleChange(newContent: string) {
    const cur = doc();
    if (!cur) return;
    dirty = true;
    setDoc({ ...cur, content: newContent });
    setStatus("Editing...");

    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(async () => {
      const res = await api.saveNote(cur.file_path, newContent);
      dirty = false;
      setDoc((prev) => (prev ? { ...prev, note_id: res.note_id, title: res.title } : prev));
      setStatus("Saved");
    }, 250);
  }

  const pdfTitle = () => props.filePath.split("/").pop() || props.filePath;

  return (
    <div class="detached-shell">
      <header class="detached-topbar">
        <div class="detached-title">
          <span>
            {props.kind === "pdf" ? (
              <AtenasIcon name="pdf" size={15} />
            ) : (
              <UserIcon icon={doc()?.icon} fallback="note" size={15} />
            )}
          </span>
          <span>{props.kind === "pdf" ? pdfTitle() : doc()?.title || props.filePath}</span>
        </div>
        <Show when={props.kind === "note"}>
          <div class="topbar-utilities">
            <span class="status-pill">{status()}</span>
            <button class="btn-subtle" onClick={() => setSourceMode((v) => !v)}>
              {sourceMode() ? "Live" : "Source"}
            </button>
          </div>
        </Show>
      </header>

      <div class="detached-body">
        <Show
          when={props.kind === "pdf"}
          fallback={
            <Show
              when={doc()}
              fallback={<div class="empty-state">Loading note...</div>}
            >
              {(d) => (
                <MarkdownEditor
                  noteId={d().note_id}
                  filePath={d().file_path}
                  content={d().content}
                  sourceMode={sourceMode()}
                  onChange={handleChange}
                  onOpenLink={(target) => {
                    if (/\.pdf(#|$)/i.test(target)) {
                      const [p, hash] = target.split("#");
                      const pm = hash?.match(/p=(\d+)/i);
                      void api.detachTabWindow(
                        "pdf",
                        p.trim(),
                        p.trim().split("/").pop() || p.trim(),
                        pm ? Number(pm[1]) : 1
                      );
                    }
                  }}
                  onOpenPdf={(target) =>
                    void api.detachTabWindow(
                      "pdf",
                      target.filePath,
                      target.filePath.split("/").pop() || target.filePath,
                      target.page
                    )
                  }
                />
              )}
            </Show>
          }
        >
          <PdfViewerPane
            filePath={props.filePath}
            initialPage={props.initialPage ?? 1}
          />
        </Show>
      </div>
    </div>
  );
}
