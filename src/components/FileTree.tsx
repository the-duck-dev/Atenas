import { createMemo, createSignal, For, Show } from "solid-js";
import type { NoteSummary } from "../types";
import { AtenasIcon, UserIcon } from "./AtenasIcon";

interface FolderNode {
  name: string;
  path: string;
  subfolders: FolderNode[];
  notes: NoteSummary[];
  pdfs: string[];
  canvases: string[];
}

interface DragPayload {
  path: string;
  label: string;
  isFolder: boolean;
}

interface Props {
  folders: string[];
  folderIcons: Record<string, string>;
  notes: NoteSummary[];
  pdfs: string[];
  canvases?: string[];
  activeFilePath: string | null;
  onOpenNote: (filePath: string, newTab?: boolean) => void;
  onOpenPdf: (filePath: string, newTab?: boolean) => void;
  onOpenCanvas?: (filePath: string, newTab?: boolean) => void;
  onOpenFolderBase: (folderPath: string, newTab?: boolean) => void;
  onCreateNoteIn: (folderPath: string) => void;
  onCreateFolderIn: (parentFolderPath: string) => void;
  onCreateSubnote: (parent: NoteSummary) => void;
  onPickFolderIcon: (folderPath: string) => void;
  onPickNoteIcon: (note: NoteSummary) => void;
  onMoveItem?: (sourcePath: string, isFolder: boolean, targetFolder: string) => void;
  onContextMenuFolder?: (folderPath: string, e: MouseEvent) => void;
  onContextMenuNote?: (note: NoteSummary, e: MouseEvent) => void;
  onContextMenuPdf?: (pdfPath: string, e: MouseEvent) => void;
  onContextMenuCanvas?: (canvasPath: string, e: MouseEvent) => void;
}

export function FileTree(props: Props) {
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [dragOverFolder, setDragOverFolder] = createSignal<string | null>(null);
  const [pointerDrag, setPointerDrag] = createSignal<{
    payload: DragPayload;
    x: number;
    y: number;
  } | null>(null);
  let suppressNextClick = false;

  const toggle = (key: string, e: MouseEvent) => {
    e.stopPropagation();
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const isCollapsed = (key: string) => Boolean(collapsed()[key]);

  const canDropInto = (payload: DragPayload, targetFolder: string): boolean => {
    if (
      payload.isFolder &&
      (targetFolder === payload.path || targetFolder.startsWith(`${payload.path}/`))
    ) {
      return false;
    }
    // Skip no-op drop onto the item's own current parent folder
    const slash = payload.path.lastIndexOf("/");
    const currentParent = slash >= 0 ? payload.path.slice(0, slash) : "";
    if (currentParent === targetFolder) return false;
    return true;
  };

  const resolveDropFolderAt = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el) return null;
    const folderEl = el.closest("[data-drop-folder]") as HTMLElement | null;
    if (folderEl) return folderEl.dataset.dropFolder ?? null;
    const rootEl = el.closest("[data-drop-root]") as HTMLElement | null;
    if (rootEl) return "";
    return null;
  };

  const startPointerHoldDrag = (payload: DragPayload, e: PointerEvent) => {
    if (e.button !== 0 || !props.onMoveItem) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest(".tree-chevron, .tree-actions, .tree-icon-btn")) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let active = false;

    const activate = (x: number, y: number) => {
      if (active) return;
      active = true;
      suppressNextClick = true;
      setPointerDrag({ payload, x, y });
      const hovered = resolveDropFolderAt(x, y);
      setDragOverFolder(
        hovered !== null && canDropInto(payload, hovered) ? hovered : null
      );
    };

    const holdTimer = window.setTimeout(() => {
      activate(startX, startY);
    }, 300);

    const onMove = (ev: PointerEvent) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 12) {
          window.clearTimeout(holdTimer);
          activate(ev.clientX, ev.clientY);
        }
        return;
      }
      setPointerDrag({ payload, x: ev.clientX, y: ev.clientY });
      const hovered = resolveDropFolderAt(ev.clientX, ev.clientY);
      setDragOverFolder(
        hovered !== null && canDropInto(payload, hovered) ? hovered : null
      );
    };

    const cleanup = (ev?: PointerEvent) => {
      window.clearTimeout(holdTimer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (active) {
        const dropTarget = ev ? resolveDropFolderAt(ev.clientX, ev.clientY) : null;
        setPointerDrag(null);
        setDragOverFolder(null);
        if (dropTarget !== null && canDropInto(payload, dropTarget) && props.onMoveItem) {
          props.onMoveItem(payload.path, payload.isFolder, dropTarget);
        }
        window.setTimeout(() => {
          suppressNextClick = false;
        }, 80);
      }
    };

    const onUp = (ev: PointerEvent) => cleanup(ev);
    const onCancel = () => cleanup();

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  const alphaCollator = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  });

  const childrenByParentId = createMemo(() => {
    const map = new Map<string, NoteSummary[]>();
    const byId = new Set(props.notes.map((n) => n.note_id));
    for (const n of props.notes) {
      if (n.parent_note_id && byId.has(n.parent_note_id)) {
        const list = map.get(n.parent_note_id) ?? [];
        list.push(n);
        map.set(n.parent_note_id, list);
      }
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) =>
          alphaCollator.compare(a.title, b.title) ||
          alphaCollator.compare(a.file_path, b.file_path)
      );
    }
    return map;
  });

  const baseNoteByFolder = createMemo(() => {
    const map = new Map<string, string>();
    for (const n of props.notes) {
      if (n.file_path === "_index.md") {
        map.set("", n.note_id);
      } else if (n.file_path.endsWith("/_index.md")) {
        map.set(n.file_path.slice(0, -"/_index.md".length), n.note_id);
      }
    }
    return map;
  });

  const hiddenSubnoteFolders = createMemo(() => {
    const hidden = new Set<string>();
    const childrenMap = childrenByParentId();
    for (const n of props.notes) {
      if (n.file_path === "_index.md" || n.file_path.endsWith("/_index.md")) {
        continue;
      }
      if ((childrenMap.get(n.note_id)?.length ?? 0) > 0) {
        const stemPath = n.file_path.replace(/\.md$/i, "");
        hidden.add(stemPath);
      }
    }
    return hidden;
  });

  const tree = createMemo(() => {
    const root: FolderNode = {
      name: "",
      path: "",
      subfolders: [],
      notes: [],
      pdfs: [],
      canvases: [],
    };
    const folderMap = new Map<string, FolderNode>();
    folderMap.set("", root);

    const ensureFolder = (folderPath: string): FolderNode => {
      const clean = folderPath.replace(/^\/+|\/+$/g, "");
      if (folderMap.has(clean)) return folderMap.get(clean)!;
      const parts = clean.split("/");
      const name = parts[parts.length - 1];
      const parentPath = parts.slice(0, -1).join("/");
      const parent = ensureFolder(parentPath);
      const node: FolderNode = {
        name,
        path: clean,
        subfolders: [],
        notes: [],
        pdfs: [],
        canvases: [],
      };
      parent.subfolders.push(node);
      folderMap.set(clean, node);
      return node;
    };

    const hidden = hiddenSubnoteFolders();
    for (const f of props.folders) {
      if (hidden.has(f)) continue;
      if ([...hidden].some((h) => f.startsWith(`${h}/`))) continue;
      ensureFolder(f);
    }

    const validNoteIds = new Set(props.notes.map((n) => n.note_id));
    for (const note of props.notes) {
      // Folder base/home pages (`_index.md`) belong to their folder and should not appear as separate files
      if (note.file_path === "_index.md" || note.file_path.endsWith("/_index.md")) {
        continue;
      }
      if (note.parent_note_id && validNoteIds.has(note.parent_note_id)) {
        continue;
      }
      const slash = note.file_path.lastIndexOf("/");
      const dir = slash >= 0 ? note.file_path.slice(0, slash) : "";
      ensureFolder(dir).notes.push(note);
    }

    for (const pdfPath of props.pdfs) {
      const slash = pdfPath.lastIndexOf("/");
      const dir = slash >= 0 ? pdfPath.slice(0, slash) : "";
      ensureFolder(dir).pdfs.push(pdfPath);
    }

    for (const canvasPath of props.canvases ?? []) {
      const slash = canvasPath.lastIndexOf("/");
      const dir = slash >= 0 ? canvasPath.slice(0, slash) : "";
      ensureFolder(dir).canvases.push(canvasPath);
    }

    const sortNode = (node: FolderNode) => {
      node.subfolders.sort((a, b) => alphaCollator.compare(a.name, b.name));
      node.notes.sort(
        (a, b) =>
          alphaCollator.compare(a.title, b.title) ||
          alphaCollator.compare(a.file_path, b.file_path)
      );
      node.pdfs.sort((a, b) => alphaCollator.compare(a, b));
      node.canvases.sort((a, b) => alphaCollator.compare(a, b));
      node.subfolders.forEach(sortNode);
    };
    sortNode(root);
    return root;
  });

  const renderNoteNode = (note: NoteSummary, depth: number) => {
    const subnotes = () => childrenByParentId().get(note.note_id) ?? [];
    const hasChildren = () => subnotes().length > 0;
    const key = `note:${note.note_id}`;

    return (
      <div>
        <div
          class={`tree-row tree-note ${props.activeFilePath === note.file_path ? "active" : ""} ${
            pointerDrag()?.payload.path === note.file_path ? "dragging-source" : ""
          }`}
          style={{ "padding-left": `${8 + depth * 14}px` }}
          onPointerDown={(e) =>
            startPointerHoldDrag(
              { path: note.file_path, label: note.title, isFolder: false },
              e
            )
          }
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
          onClick={() => {
            if (suppressNextClick) return;
            props.onOpenNote(note.file_path, false);
          }}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              props.onOpenNote(note.file_path, true);
            }
          }}
          onContextMenu={(e) => {
            if (!props.onContextMenuNote) return;
            e.preventDefault();
            e.stopPropagation();
            props.onContextMenuNote(note, e);
          }}
        >
          <span
            class={`tree-chevron ${hasChildren() ? "" : "empty"}`}
            onClick={(e) => hasChildren() && toggle(key, e)}
          >
            {hasChildren() ? (isCollapsed(key) ? "▸" : "▾") : ""}
          </span>
          <button
            type="button"
            class="tree-icon-btn"
            title="Change page icon"
            onClick={(e) => {
              e.stopPropagation();
              props.onPickNoteIcon(note);
            }}
          >
            <UserIcon icon={note.icon} fallback="note" size={14} />
          </button>
          <span class="tree-label" title={note.file_path}>
            {note.sync_group ? "⇄ " : ""}
            {note.title}
          </span>
          <div class="tree-actions">
            <button
              class="tree-action-btn"
              title="New sub-note"
              onClick={(e) => {
                e.stopPropagation();
                props.onCreateSubnote(note);
              }}
            >
              +
            </button>
          </div>
        </div>
        <Show when={hasChildren() && !isCollapsed(key)}>
          <For each={subnotes()}>{(child) => renderNoteNode(child, depth + 1)}</For>
        </Show>
      </div>
    );
  };

  const renderPdfNode = (pdfPath: string, depth: number) => {
    const label = pdfPath.split("/").pop() || pdfPath;
    return (
      <div
        class={`tree-row tree-pdf ${props.activeFilePath === pdfPath ? "active" : ""} ${
          pointerDrag()?.payload.path === pdfPath ? "dragging-source" : ""
        }`}
        style={{ "padding-left": `${8 + depth * 14}px` }}
        onPointerDown={(e) =>
          startPointerHoldDrag({ path: pdfPath, label, isFolder: false }, e)
        }
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onClick={() => {
          if (suppressNextClick) return;
          props.onOpenPdf(pdfPath, false);
        }}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            props.onOpenPdf(pdfPath, true);
          }
        }}
        onContextMenu={(e) => {
          if (!props.onContextMenuPdf) return;
          e.preventDefault();
          e.stopPropagation();
          props.onContextMenuPdf(pdfPath, e);
        }}
      >
        <span class="tree-chevron empty" />
        <span class="tree-icon-btn">
          <AtenasIcon name="pdf" size={14} />
        </span>
        <span class="tree-label" title={pdfPath}>
          {label}
        </span>
      </div>
    );
  };

  const renderCanvasNode = (canvasPath: string, depth: number) => {
    const rawName = canvasPath.split("/").pop() || canvasPath;
    const label = rawName.replace(/\.canvas$/i, "");
    return (
      <div
        class={`tree-row tree-canvas ${props.activeFilePath === canvasPath ? "active" : ""} ${
          pointerDrag()?.payload.path === canvasPath ? "dragging-source" : ""
        }`}
        style={{ "padding-left": `${8 + depth * 14}px` }}
        onPointerDown={(e) =>
          startPointerHoldDrag({ path: canvasPath, label, isFolder: false }, e)
        }
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onClick={() => {
          if (suppressNextClick) return;
          props.onOpenCanvas?.(canvasPath, false);
        }}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            props.onOpenCanvas?.(canvasPath, true);
          }
        }}
        onContextMenu={(e) => {
          if (!props.onContextMenuCanvas) return;
          e.preventDefault();
          e.stopPropagation();
          props.onContextMenuCanvas(canvasPath, e);
        }}
      >
        <span class="tree-chevron empty" />
        <span class="tree-icon-btn">
          <AtenasIcon name="canvas" size={14} />
        </span>
        <span class="tree-label" title={canvasPath}>
          {label}
        </span>
      </div>
    );
  };

  const renderFolderNode = (folder: FolderNode, depth: number) => {
    const key = `dir:${folder.path}`;
    const isBaseActive = () => props.activeFilePath === `${folder.path}/_index.md`;
    const isDropTarget = () => dragOverFolder() === folder.path;

    return (
      <div>
        <div
          data-drop-folder={folder.path}
          class={`tree-row tree-folder ${isBaseActive() ? "active" : ""} ${
            isDropTarget() ? "drag-over" : ""
          } ${pointerDrag()?.payload.path === folder.path ? "dragging-source" : ""}`}
          style={{ "padding-left": `${8 + depth * 14}px` }}
          onPointerDown={(e) =>
            startPointerHoldDrag(
              { path: folder.path, label: folder.name, isFolder: true },
              e
            )
          }
          onMouseDown={(e) => {
            if (e.button === 1) e.preventDefault();
          }}
          onClick={() => {
            if (suppressNextClick) return;
            props.onOpenFolderBase(folder.path, false);
          }}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              props.onOpenFolderBase(folder.path, true);
            }
          }}
          onContextMenu={(e) => {
            if (!props.onContextMenuFolder) return;
            e.preventDefault();
            e.stopPropagation();
            props.onContextMenuFolder(folder.path, e);
          }}
        >
          <span
            class="tree-chevron"
            title={isCollapsed(key) ? "Expand folder" : "Collapse folder"}
            onClick={(e) => toggle(key, e)}
          >
            {isCollapsed(key) ? "▸" : "▾"}
          </span>
          <span
            class="tree-icon-btn"
            title="Click to open folder base note (right-click to change icon)"
          >
            <UserIcon icon={props.folderIcons[folder.path]} fallback="folder" size={14} />
          </span>
          <span class="tree-label">{folder.name}</span>
          <div class="tree-actions">
            <button
              class="tree-action-btn"
              title={`New page in ${folder.name}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onCreateNoteIn(folder.path);
              }}
            >
              +<AtenasIcon name="note" size={12} />
            </button>
            <button
              class="tree-action-btn"
              title={`New subfolder in ${folder.name}`}
              onClick={(e) => {
                e.stopPropagation();
                props.onCreateFolderIn(folder.path);
              }}
            >
              +<AtenasIcon name="folder" size={12} />
            </button>
          </div>
        </div>
        <Show when={!isCollapsed(key)}>
          <For each={folder.subfolders}>{(sub) => renderFolderNode(sub, depth + 1)}</For>
          <For
            each={(() => {
              const baseId = baseNoteByFolder().get(folder.path);
              return baseId ? childrenByParentId().get(baseId) ?? [] : [];
            })()}
          >
            {(child) => renderNoteNode(child, depth + 1)}
          </For>
          <For each={folder.notes}>{(n) => renderNoteNode(n, depth + 1)}</For>
          <For each={folder.canvases}>{(c) => renderCanvasNode(c, depth + 1)}</For>
          <For each={folder.pdfs}>{(p) => renderPdfNode(p, depth + 1)}</For>
        </Show>
      </div>
    );
  };

  return (
    <div class="file-tree">
      <For each={tree().subfolders}>{(f) => renderFolderNode(f, 0)}</For>
      <For
        each={(() => {
          const rootBaseId = baseNoteByFolder().get("");
          return rootBaseId ? childrenByParentId().get(rootBaseId) ?? [] : [];
        })()}
      >
        {(child) => renderNoteNode(child, 0)}
      </For>
      <For each={tree().notes}>{(n) => renderNoteNode(n, 0)}</For>
      <For each={tree().canvases}>{(c) => renderCanvasNode(c, 0)}</For>
      <For each={tree().pdfs}>{(p) => renderPdfNode(p, 0)}</For>
      <Show when={pointerDrag()}>
        <div
          data-drop-root="true"
          class={`tree-root-drop-zone ${dragOverFolder() === "" ? "drag-over" : ""}`}
        >
          <AtenasIcon name="inbox" size={14} /> Drop here to move to Vault Root
        </div>
      </Show>
      <Show when={pointerDrag()}>
        {(drag) => (
          <div
            class="tree-drag-ghost"
            style={{
              left: `${drag().x + 14}px`,
              top: `${drag().y + 10}px`,
            }}
          >
            <AtenasIcon name={drag().payload.isFolder ? "folder" : "note"} size={14} /> {drag().payload.label}
            <Show when={dragOverFolder() !== null}>
              <span class="tree-drag-target">
                → {dragOverFolder() || "Vault Root"}
              </span>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
