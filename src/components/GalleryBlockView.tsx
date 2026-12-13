import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { api } from "../api";
import { presetCssForCover } from "../covers";
import type { NoteSummary } from "../types";
import { AtenasIcon, UserIcon } from "./AtenasIcon";

export type GalleryMode = "tag" | "manual" | "folder";

interface Props {
  noteId: string;
  source: string;
  initialCols: number;
  initialRows: number;
  initialShowBase?: boolean;
  onOpenNote: (filePath: string, newTab?: boolean) => void;
  onUpdateDirective?: (
    newSource: string,
    cols: number,
    rows: number,
    showBase: boolean
  ) => void;
}

function parseSource(raw: string): {
  mode: GalleryMode;
  tags: string[];
  manualIds: string[];
  folder: string;
} {
  const s = raw.trim();
  if (s.startsWith("tag=")) {
    const tags = s
      .slice(4)
      .split(",")
      .map((t) => t.trim().replace(/^#/, "").toLowerCase())
      .filter(Boolean);
    return { mode: "tag", tags, manualIds: [], folder: "" };
  }
  if (s.startsWith("manual=")) {
    const manualIds = s
      .slice(7)
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    return { mode: "manual", tags: [], manualIds, folder: "" };
  }
  if (s.startsWith("folder=")) {
    const folder = s.slice(7).trim().replace(/^\/+|\/+$/g, "");
    return { mode: "folder", tags: [], manualIds: [], folder };
  }
  return { mode: "tag", tags: [], manualIds: [], folder: "" };
}

function buildSourceString(
  mode: GalleryMode,
  tags: string[],
  manualIds: string[],
  folder: string
): string {
  if (mode === "tag") {
    return tags.length > 0 ? `tag=${tags.join(",")}` : "all";
  }
  if (mode === "manual") {
    return `manual=${manualIds.join(",")}`;
  }
  return folder ? `folder=${folder}` : "all";
}

export function mountGalleryBlockView(el: HTMLElement, props: Props): () => void {
  return render(() => <GalleryBlockView {...props} />, el);
}

export function GalleryBlockView(props: Props) {
  const initialParsed = parseSource(props.source);
  const [mode, setMode] = createSignal<GalleryMode>(initialParsed.mode);
  const [selectedTags, setSelectedTags] = createSignal<string[]>(initialParsed.tags);
  const [manualIds, setManualIds] = createSignal<string[]>(initialParsed.manualIds);
  const [selectedFolder, setSelectedFolder] = createSignal<string>(initialParsed.folder);

  const [allNotes, setAllNotes] = createSignal<NoteSummary[]>([]);
  const [allFolders, setAllFolders] = createSignal<string[]>([]);
  const [allTags, setAllTags] = createSignal<string[]>([]);
  const [coverUrls, setCoverUrls] = createSignal<Record<string, string>>({});
  const [cols, setCols] = createSignal(Math.min(4, Math.max(1, props.initialCols || 3)));
  const [rows, setRows] = createSignal(Math.min(4, Math.max(1, props.initialRows || 2)));
  const [showBase, setShowBase] = createSignal(Boolean(props.initialShowBase));
  const [pageIdx, setPageIdx] = createSignal(0);
  const [configuring, setConfiguring] = createSignal(false);
  const [manualFilter, setManualFilter] = createSignal("");

  const alphaCollator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });

  async function loadAllData() {
    const [noteList, folderList, tagList] = await Promise.all([
      api.listNotes(null),
      api.listFolders(),
      api.listTags(),
    ]);
    noteList.sort(
      (a, b) =>
        alphaCollator.compare(a.title, b.title) ||
        alphaCollator.compare(a.file_path, b.file_path)
    );
    setAllNotes(noteList);
    setAllFolders(folderList);
    setAllTags(tagList.map((t) => t.tag_path));

    for (const n of noteList) {
      if (n.cover && n.cover.startsWith("asset:")) {
        const rel = n.cover.slice(6);
        void api.resolveAuxAssetUrl(n.note_id, rel).then((url) => {
          setCoverUrls((prev) => ({ ...prev, [n.note_id]: url }));
        });
      }
    }
  }

  onMount(() => {
    void loadAllData();
  });

  function persistDirective(
    nextMode = mode(),
    nextTags = selectedTags(),
    nextManual = manualIds(),
    nextFolder = selectedFolder(),
    nextCols = cols(),
    nextRows = rows(),
    nextShowBase = showBase()
  ) {
    const src = buildSourceString(nextMode, nextTags, nextManual, nextFolder);
    props.onUpdateDirective?.(src, nextCols, nextRows, nextShowBase);
  }

  const notes = createMemo(() => {
    const list = allNotes();
    const raw = props.source.trim();
    const m = mode();
    const includeBase = showBase();

    if (m === "tag") {
      const tags = selectedTags();
      if (tags.length === 0) {
        if (raw === "subnotes") {
          return list.filter((n) => n.parent_note_id === props.noteId);
        }
        return list.filter(
          (n) => includeBase || (n.file_path !== "_index.md" && !n.file_path.endsWith("/_index.md"))
        );
      }
      return list.filter(
        (n) =>
          (includeBase || (n.file_path !== "_index.md" && !n.file_path.endsWith("/_index.md"))) &&
          n.tags.some((nt) => tags.some((t) => nt === t || nt.startsWith(`${t}/`)))
      );
    }

    if (m === "manual") {
      const idSet = new Set(manualIds());
      return list.filter((n) => idSet.has(n.note_id));
    }

    // Folder "Base" note mode
    const folder = selectedFolder().replace(/^\/+|\/+$/g, "");
    if (!folder) {
      return list.filter(
        (n) => includeBase || (n.file_path !== "_index.md" && !n.file_path.endsWith("/_index.md"))
      );
    }
    return list.filter(
      (n) =>
        n.file_path.startsWith(`${folder}/`) &&
        (includeBase || n.file_path !== `${folder}/_index.md`)
    );
  });

  const pageSize = () => cols() * rows();
  const totalPages = () => Math.max(1, Math.ceil(notes().length / pageSize()));
  const visibleNotes = createMemo(() => {
    const start = pageIdx() * pageSize();
    return notes().slice(start, start + pageSize());
  });

  const filteredManualCandidates = createMemo(() => {
    const q = manualFilter().trim().toLowerCase();
    const list = allNotes().filter((n) => n.note_id !== props.noteId);
    if (!q) return list.slice(0, 20);
    return list
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.file_path.toLowerCase().includes(q)
      )
      .slice(0, 20);
  });

  const modeBadgeLabel = () => {
    if (mode() === "manual") return `Manual (${manualIds().length})`;
    if (mode() === "folder") return selectedFolder() ? `Folder: ${selectedFolder()}` : "Folder";
    return selectedTags().length > 0
      ? `Tags: ${selectedTags().map((t) => `#${t}`).join(", ")}`
      : "All Pages";
  };

  return (
    <div class="gallery-widget-box">
      <div class="code-widget-toolbar">
        <div class="code-widget-meta">
          <span class="code-lang-badge">GALLERY</span>
          <span class="code-file-label">
            {modeBadgeLabel()} · {notes().length} pages
          </span>
        </div>
        <div class="code-widget-actions">
          <button
            type="button"
            class={`code-btn ${configuring() ? "code-btn-active" : ""}`}
            onClick={() => setConfiguring((v) => !v)}
          >
            <AtenasIcon name="settings" size={13} /> Configure
          </button>
          <span class="gallery-ctrl-label">Grid</span>
          <select
            class="gallery-ctrl-select"
            value={cols()}
            onChange={(e) => {
              const nextCols = Number(e.currentTarget.value);
              setCols(nextCols);
              setPageIdx(0);
              persistDirective(mode(), selectedTags(), manualIds(), selectedFolder(), nextCols, rows());
            }}
          >
            <option value={2}>2 cols</option>
            <option value={3}>3 cols</option>
            <option value={4}>4 cols</option>
          </select>
          <span class="gallery-ctrl-label">×</span>
          <select
            class="gallery-ctrl-select"
            value={rows()}
            onChange={(e) => {
              const nextRows = Number(e.currentTarget.value);
              setRows(nextRows);
              setPageIdx(0);
              persistDirective(mode(), selectedTags(), manualIds(), selectedFolder(), cols(), nextRows);
            }}
          >
            <option value={1}>1 row</option>
            <option value={2}>2 rows</option>
            <option value={3}>3 rows</option>
          </select>
          <Show when={totalPages() > 1}>
            <button
              type="button"
              class="code-btn"
              disabled={pageIdx() <= 0}
              onClick={() => setPageIdx((p) => Math.max(0, p - 1))}
            >
              ◀
            </button>
            <span class="pdf-page-indicator">
              {pageIdx() + 1}/{totalPages()}
            </span>
            <button
              type="button"
              class="code-btn"
              disabled={pageIdx() >= totalPages() - 1}
              onClick={() => setPageIdx((p) => Math.min(totalPages() - 1, p + 1))}
            >
              ▶
            </button>
          </Show>
        </div>
      </div>

      <Show when={configuring()}>
        <div class="gallery-config-panel">
          <div class="gallery-mode-tabs">
            <button
              type="button"
              class={mode() === "tag" ? "active" : ""}
              onClick={() => {
                setMode("tag");
                setPageIdx(0);
                persistDirective("tag", selectedTags(), manualIds(), selectedFolder());
              }}
            >
              <AtenasIcon name="tag" size={13} /> By Tag
            </button>
            <button
              type="button"
              class={mode() === "manual" ? "active" : ""}
              onClick={() => {
                setMode("manual");
                setPageIdx(0);
                persistDirective("manual", selectedTags(), manualIds(), selectedFolder());
              }}
            >
              <AtenasIcon name="checkbox-on" size={13} /> Manual Selection
            </button>
            <button
              type="button"
              class={mode() === "folder" ? "active" : ""}
              onClick={() => {
                setMode("folder");
                setPageIdx(0);
                persistDirective("folder", selectedTags(), manualIds(), selectedFolder());
              }}
            >
              <AtenasIcon name="folder" size={13} /> Folder Base
            </button>
          </div>

          <Show when={mode() === "tag"}>
            <div class="gallery-config-body">
              <div class="gallery-chip-pool">
                <Show
                  when={allTags().length > 0}
                  fallback={<span class="gallery-hint">No tags in vault yet.</span>}
                >
                  <For each={allTags()}>
                    {(tag) => {
                      const active = () => selectedTags().includes(tag);
                      return (
                        <button
                          type="button"
                          class={`gallery-filter-chip ${active() ? "active" : ""}`}
                          onClick={() => {
                            const next = active()
                              ? selectedTags().filter((t) => t !== tag)
                              : [...selectedTags(), tag];
                            setSelectedTags(next);
                            setPageIdx(0);
                            persistDirective("tag", next, manualIds(), selectedFolder());
                          }}
                        >
                          #{tag}
                        </button>
                      );
                    }}
                  </For>
                </Show>
              </div>
            </div>
          </Show>

          <Show when={mode() === "manual"}>
            <div class="gallery-config-body">
              <input
                class="modal-input gallery-manual-search"
                type="text"
                placeholder="Search notes to add or remove..."
                value={manualFilter()}
                onInput={(e) => setManualFilter(e.currentTarget.value)}
              />
              <div class="gallery-manual-list">
                <For each={filteredManualCandidates()}>
                  {(cand) => {
                    const picked = () => manualIds().includes(cand.note_id);
                    return (
                      <button
                        type="button"
                        class={`gallery-manual-item ${picked() ? "picked" : ""}`}
                        onClick={() => {
                          const next = picked()
                            ? manualIds().filter((id) => id !== cand.note_id)
                            : [...manualIds(), cand.note_id];
                          setManualIds(next);
                          setPageIdx(0);
                          persistDirective("manual", selectedTags(), next, selectedFolder());
                        }}
                      >
                        <span><AtenasIcon name={picked() ? "checkbox-on" : "checkbox-off"} size={13} /></span>
                        <span><UserIcon icon={cand.icon} fallback="note" size={14} /></span>
                        <span class="gallery-manual-title">{cand.title}</span>
                        <span class="gallery-manual-path">{cand.file_path}</span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>

          <Show when={mode() === "folder"}>
            <div class="gallery-config-body">
              <select
                class="modal-input"
                value={selectedFolder()}
                onChange={(e) => {
                  const f = e.currentTarget.value;
                  setSelectedFolder(f);
                  setPageIdx(0);
                  persistDirective("folder", selectedTags(), manualIds(), f);
                }}
              >
                <option value="">All folders</option>
                <For each={allFolders()}>
                  {(folder) => <option value={folder}>📁 {folder}</option>}
                </For>
              </select>
            </div>
          </Show>

          <label class="gallery-show-base-toggle">
            <input
              type="checkbox"
              checked={showBase()}
              onChange={(e) => {
                const v = e.currentTarget.checked;
                setShowBase(v);
                setPageIdx(0);
                persistDirective(
                  mode(),
                  selectedTags(),
                  manualIds(),
                  selectedFolder(),
                  cols(),
                  rows(),
                  v
                );
              }}
            />
            <span>Show base notes</span>
          </label>
        </div>
      </Show>

      <div
        class="embedded-gallery-grid"
        style={{ "grid-template-columns": `repeat(${cols()}, minmax(0, 1fr))` }}
      >
        <Show
          when={visibleNotes().length > 0}
          fallback={
            <div class="card-empty">
              No matching pages found. Click <strong>⚙ Configure</strong> to choose tags, notes, or a folder.
            </div>
          }
        >
          <For each={visibleNotes()}>
            {(note) => {
              const bgStyle = () => {
                if (note.cover && /^https?:\/\//i.test(note.cover)) {
                  return {
                    "background-image": `url("${note.cover}")`,
                    "background-size": "cover",
                    "background-position": "center",
                  };
                }
                const url = coverUrls()[note.note_id];
                if (url) {
                  return {
                    "background-image": `url("${url}")`,
                    "background-size": "cover",
                    "background-position": "center",
                  };
                }
                return {
                  background: presetCssForCover(note.cover, note.tags[0] || note.title),
                };
              };

              return (
                <div
                  class="gallery-card embedded-gallery-card"
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  onClick={() => props.onOpenNote(note.file_path, false)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      props.onOpenNote(note.file_path, true);
                    }
                  }}
                >
                  <div class="gallery-card-cover" style={bgStyle()} />
                  <div class="gallery-card-content">
                    <div class="gallery-card-icon-static"><UserIcon icon={note.icon} fallback="note" size={16} /></div>
                    <div class="gallery-card-title">{note.title}</div>
                    <Show when={note.tags.length > 0}>
                      <div class="gallery-card-tags">
                        <For each={note.tags.slice(0, 2)}>
                          {(t) => <span class="gallery-tag">#{t}</span>}
                        </For>
                      </div>
                    </Show>
                  </div>
                </div>
              );
            }}
          </For>
        </Show>
      </div>
    </div>
  );
}
