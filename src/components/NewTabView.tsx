import { createMemo, createSignal, For, Show } from "solid-js";
import type { NoteSummary } from "../types";
import { AtenasIcon, UserIcon } from "./AtenasIcon";

interface Props {
  notes: NoteSummary[];
  pdfs: string[];
  onOpenNote: (filePath: string) => void;
  onOpenPdf: (filePath: string) => void;
  onCreateNote: () => void;
  onCreateFolder: () => void;
  onOpenReview: () => void;
  onOpenGraph: () => void;
  onOpenHome: () => void;
}

export function NewTabView(props: Props) {
  const [filter, setFilter] = createSignal("");

  const filteredNotes = createMemo(() => {
    const q = filter().trim().toLowerCase();
    const sorted = [...props.notes].sort((a, b) => b.mtime - a.mtime);
    if (!q) return sorted.slice(0, 8);
    return sorted
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.file_path.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 12);
  });

  const filteredPdfs = createMemo(() => {
    const q = filter().trim().toLowerCase();
    if (!q) return props.pdfs.slice(0, 8);
    return props.pdfs
      .filter((p) => p.toLowerCase().includes(q))
      .slice(0, 12);
  });

  return (
    <div class="newtab-view">
      <div class="newtab-container">
        <div class="newtab-header">
          <div class="newtab-badge"><AtenasIcon name="owl" size={15} /> New Tab</div>
          <h2 class="newtab-title">What would you like to open?</h2>
          <input
            class="newtab-search"
            type="text"
            autofocus
            placeholder="Filter notes, tags, or PDFs..."
            value={filter()}
            onInput={(e) => setFilter(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const firstNote = filteredNotes()[0];
                if (firstNote) {
                  props.onOpenNote(firstNote.file_path);
                  return;
                }
                const firstPdf = filteredPdfs()[0];
                if (firstPdf) {
                  props.onOpenPdf(firstPdf);
                }
              }
            }}
          />
        </div>

        <div class="newtab-quick-grid">
          <button class="newtab-action-card primary" onClick={props.onCreateNote}>
            <span class="newtab-action-icon"><AtenasIcon name="edit" size={18} /></span>
            <div>
              <div class="newtab-action-label">New Page</div>
              <div class="newtab-action-sub">Create a blank Markdown note</div>
            </div>
          </button>
          <button class="newtab-action-card" onClick={props.onCreateFolder}>
            <span class="newtab-action-icon"><AtenasIcon name="folder" size={18} /></span>
            <div>
              <div class="newtab-action-label">New Folder</div>
              <div class="newtab-action-sub">Organize notes &amp; PDFs</div>
            </div>
          </button>
          <button class="newtab-action-card" onClick={props.onOpenReview}>
            <span class="newtab-action-icon"><AtenasIcon name="review" size={18} /></span>
            <div>
              <div class="newtab-action-label">Review Cards</div>
              <div class="newtab-action-sub">FSRS-5 spaced repetition</div>
            </div>
          </button>
          <button class="newtab-action-card" onClick={props.onOpenGraph}>
            <span class="newtab-action-icon"><AtenasIcon name="graph" size={18} /></span>
            <div>
              <div class="newtab-action-label">Knowledge Graph</div>
              <div class="newtab-action-sub">Tag &amp; page Zettelkasten</div>
            </div>
          </button>
          <button class="newtab-action-card" onClick={props.onOpenHome}>
            <span class="newtab-action-icon"><AtenasIcon name="home" size={18} /></span>
            <div>
              <div class="newtab-action-label">Home Dashboard</div>
              <div class="newtab-action-sub">Workspace overview &amp; galleries</div>
            </div>
          </button>
        </div>

        <div class="newtab-lists">
          <section class="newtab-list-col">
            <div class="newtab-section-title">
              {filter().trim() ? "Matching Notes" : "Recent Notes"}
            </div>
            <Show
              when={filteredNotes().length > 0}
              fallback={<div class="newtab-empty">No matching notes found.</div>}
            >
              <div class="newtab-items">
                <For each={filteredNotes()}>
                  {(note) => (
                    <button
                      class="newtab-item"
                      onClick={() => props.onOpenNote(note.file_path)}
                    >
                      <span class="newtab-item-icon"><UserIcon icon={note.icon} fallback="note" size={15} /></span>
                      <div class="newtab-item-meta">
                        <span class="newtab-item-title">{note.title}</span>
                        <span class="newtab-item-path">{note.file_path}</span>
                      </div>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </section>

          <section class="newtab-list-col">
            <div class="newtab-section-title">
              {filter().trim() ? "Matching PDFs" : "PDF Library"}
            </div>
            <Show
              when={filteredPdfs().length > 0}
              fallback={
                <div class="newtab-empty">
                  No PDFs found. Drop a <code>.pdf</code> file into your vault folder.
                </div>
              }
            >
              <div class="newtab-items">
                <For each={filteredPdfs()}>
                  {(pdfPath) => {
                    const name = pdfPath.split("/").pop() || pdfPath;
                    return (
                      <button
                        class="newtab-item"
                        onClick={() => props.onOpenPdf(pdfPath)}
                      >
                        <span class="newtab-item-icon"><AtenasIcon name="pdf" size={15} /></span>
                        <div class="newtab-item-meta">
                          <span class="newtab-item-title">{name}</span>
                          <span class="newtab-item-path">{pdfPath}</span>
                        </div>
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
          </section>
        </div>

        <div class="newtab-footer-hints">
          <span><kbd>Ctrl+T</kbd> New tab</span>
          <span><kbd>Ctrl+W</kbd> Close tab</span>
          <span><kbd>Ctrl+1–9</kbd> Jump to tab</span>
          <span><kbd>Ctrl+0</kbd> Last tab</span>
        </div>
      </div>
    </div>
  );
}
