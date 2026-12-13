import { createEffect, createMemo, createSignal, For, onMount, Show } from "solid-js";
import { api } from "../api";
import { presetCssForCover } from "../covers";
import type { NoteSummary, TagCount } from "../types";
import { AtenasIcon, UserIcon } from "./AtenasIcon";

function greeting(): string {
  const hr = new Date().getHours();
  if (hr < 12) return "Good morning";
  if (hr < 18) return "Good afternoon";
  return "Good evening";
}

function formatRelative(mtimeSecs: number): string {
  if (!mtimeSecs) return "";
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - mtimeSecs);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

interface Props {
  vaultPath: string;
  notes: NoteSummary[];
  folders: string[];
  folderIcons: Record<string, string>;
  tags: TagCount[];
  onOpenNote: (filePath: string) => void;
  onCreateNote: (folder?: string) => void;
  onCreateFolder: () => void;
  onPickNoteIcon: (note: NoteSummary) => void;
  onPickFolderIcon: (folderPath: string) => void;
  onOpenReview: () => void;
  onOpenGraph: () => void;
  onOpenPdf: () => void;
  onSelectTag: (tagPath: string) => void;
}

export function HomeView(props: Props) {
  const [dueCount, setDueCount] = createSignal(0);
  const [galleryFilter, setGalleryFilter] = createSignal<string>("all");
  const [galleryCols, setGalleryCols] = createSignal(3);
  const [coverUrls, setCoverUrls] = createSignal<Record<string, string>>({});

  onMount(async () => {
    try {
      const due = await api.getDueCards(null);
      setDueCount(due.length);
    } catch {
      // ignore
    }
  });

  createEffect(() => {
    for (const n of props.notes) {
      if (n.cover && n.cover.startsWith("asset:") && !coverUrls()[n.note_id]) {
        void api.resolveAuxAssetUrl(n.note_id, n.cover.slice(6)).then((url) => {
          setCoverUrls((prev) => ({ ...prev, [n.note_id]: url }));
        });
      }
    }
  });

  const vaultName = createMemo(() => {
    const parts = props.vaultPath.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts[parts.length - 1] || "Atenas";
  });

  const topFolders = createMemo(() => {
    const top = props.folders.filter((f) => !f.includes("/"));
    return top.map((f) => {
      const count = props.notes.filter(
        (n) => n.file_path.startsWith(`${f}/`)
      ).length;
      return { path: f, count };
    });
  });

  const galleryNotes = createMemo(() => {
    const filter = galleryFilter();
    let list = [...props.notes];
    if (filter !== "all") {
      list = list.filter((n) => n.file_path.startsWith(`${filter}/`));
    }
    list.sort((a, b) => b.mtime - a.mtime);
    return list.slice(0, 12);
  });

  return (
    <div class="home-page">
      <div class="home-container">
        {/* Hero Header */}
        <section class="home-hero">
          <div class="home-eyebrow"><AtenasIcon name="owl" size={16} /> {vaultName()}</div>
          <h1 class="home-greeting">{greeting()}</h1>
          <div class="home-quick-actions">
            <button class="hero-action hero-primary" onClick={() => props.onCreateNote("")}>
              <AtenasIcon name="plus" size={15} /> New Page
            </button>
            <button class="hero-action" onClick={props.onCreateFolder}>
              <AtenasIcon name="folder" size={15} /> New Folder
            </button>
            <button class="hero-action hero-sage" onClick={props.onOpenReview}>
              <AtenasIcon name="review" size={15} /> Review{dueCount() > 0 ? ` (${dueCount()} due)` : ""}
            </button>
            <button class="hero-action hero-lavender" onClick={props.onOpenGraph}>
              <AtenasIcon name="graph" size={15} /> Knowledge Graph
            </button>
            <button class="hero-action" onClick={props.onOpenPdf}>
              <AtenasIcon name="pdf" size={15} /> PDF Reader
            </button>
          </div>
        </section>

        {/* Spaces / Folders Gallery */}
        <Show when={topFolders().length > 0}>
          <section class="home-section">
            <div class="home-section-head">
              <h2>Spaces & Folders</h2>
              <button class="subtle-link" onClick={props.onCreateFolder}>
                + Add folder
              </button>
            </div>
            <div class="folder-gallery">
              <For each={topFolders()}>
                {(folder) => (
                  <div
                    class={`folder-card ${galleryFilter() === folder.path ? "active" : ""}`}
                    onClick={() =>
                      setGalleryFilter((cur) => (cur === folder.path ? "all" : folder.path))
                    }
                  >
                    <button
                      class="folder-card-icon"
                      title="Change folder icon"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onPickFolderIcon(folder.path);
                      }}
                    >
                      <UserIcon icon={props.folderIcons[folder.path]} fallback="folder" size={20} />
                    </button>
                    <div class="folder-card-body">
                      <div class="folder-card-name">{folder.path}</div>
                      <div class="folder-card-meta">
                        {folder.count} {folder.count === 1 ? "page" : "pages"}
                      </div>
                    </div>
                    <button
                      class="folder-card-add"
                      title={`New page in ${folder.path}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onCreateNote(folder.path);
                      }}
                    >
                      +
                    </button>
                  </div>
                )}
              </For>
            </div>
          </section>
        </Show>

        {/* Recent Pages Gallery */}
        <section class="home-section">
          <div class="home-section-head">
            <h2>
              {galleryFilter() === "all"
                ? "Recent Pages"
                : `Pages in ${galleryFilter()}`}
            </h2>
            <div class="home-gallery-controls">
              <Show when={galleryFilter() !== "all"}>
                <button class="subtle-link" onClick={() => setGalleryFilter("all")}>
                  Show all
                </button>
              </Show>
              <select
                class="gallery-ctrl-select"
                value={galleryCols()}
                onChange={(e) => setGalleryCols(Number(e.currentTarget.value))}
              >
                <option value={2}>2 cols</option>
                <option value={3}>3 cols</option>
                <option value={4}>4 cols</option>
              </select>
            </div>
          </div>

          <Show
            when={galleryNotes().length > 0}
            fallback={
              <div class="home-empty">
                No pages here yet. Click <strong>New Page</strong> to start writing.
              </div>
            }
          >
            <div
              class="note-gallery"
              style={{ "grid-template-columns": `repeat(${galleryCols()}, minmax(0, 1fr))` }}
            >
              <For each={galleryNotes()}>
                {(note) => {
                  const coverStyle = () => {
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
                    class="gallery-card"
                    onClick={() => props.onOpenNote(note.file_path)}
                  >
                    <div
                      class="gallery-card-cover"
                      style={coverStyle()}
                    />
                    <div class="gallery-card-content">
                      <button
                        class="gallery-card-icon"
                        title="Change page icon"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onPickNoteIcon(note);
                        }}
                      >
                        <UserIcon icon={note.icon} fallback="note" size={18} />
                      </button>
                      <div class="gallery-card-title">{note.title}</div>
                      <div class="gallery-card-path">
                        {note.file_path.includes("/")
                          ? note.file_path.slice(0, note.file_path.lastIndexOf("/"))
                          : "Vault Root"}{" "}
                        · {formatRelative(note.mtime)}
                      </div>
                      <Show when={note.tags.length > 0}>
                        <div class="gallery-card-tags">
                          <For each={note.tags.slice(0, 3)}>
                            {(t) => <span class="gallery-tag">#{t}</span>}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </section>

        {/* Tag Collections */}
        <Show when={props.tags.length > 0}>
          <section class="home-section">
            <div class="home-section-head">
              <h2>Topics & Tags</h2>
            </div>
            <div class="home-tag-cloud">
              <For each={props.tags}>
                {(t) => (
                  <button
                    class="home-tag-chip"
                    onClick={() => props.onSelectTag(t.tag_path)}
                  >
                    <span>#{t.tag_path}</span>
                    <span class="badge">{t.count}</span>
                  </button>
                )}
              </For>
            </div>
          </section>
        </Show>
      </div>
    </div>
  );
}
