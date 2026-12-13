import { createMemo, createSignal, For, Show } from "solid-js";
import type { NoteSummary, TagGraphConfig } from "../types";
import { AtenasIcon } from "./AtenasIcon";

export const TAG_PALETTE = [
  "#e08a5e", // Terracotta
  "#7bc4a4", // Botanical Sage
  "#b39ddb", // Dusk Lavender
  "#f2b880", // Warm Amber
  "#e57373", // Coral Rose
  "#64b5f6", // Soft Sky
  "#4db6ac", // Deep Teal
  "#f06292", // Berry
];

export function resolveTagColor(
  tagPath: string,
  tagColors: Record<string, string>
): string {
  const parts = tagPath.split("/");
  for (let i = parts.length; i >= 1; i--) {
    const candidate = parts.slice(0, i).join("/");
    if (tagColors[candidate]) return tagColors[candidate];
  }
  let h = 0;
  for (let i = 0; i < parts[0].length; i++) {
    h = (h * 31 + parts[0].charCodeAt(i)) | 0;
  }
  return TAG_PALETTE[Math.abs(h) % TAG_PALETTE.length];
}

interface TagNode {
  segment: string;
  fullPath: string;
  directCount: number;
  totalCount: number;
  children: TagNode[];
}

interface Props {
  notes: NoteSummary[];
  tagConfig: TagGraphConfig;
  selectedTag: string | null;
  onSelectTag: (tagPath: string) => void;
  onCreateTag: (tagPath: string, color?: string) => Promise<void>;
  onOpenTagInGraph: (tagPath: string) => void;
  onContextMenuTag?: (tagPath: string, currentColor: string, e: MouseEvent) => void;
}

export function TagTree(props: Props) {
  const [collapsed, setCollapsed] = createSignal<Record<string, boolean>>({});
  const [creatingUnder, setCreatingUnder] = createSignal<string | null>(null); // "" = root tag, "math" = subtag
  const [newTagName, setNewTagName] = createSignal("");
  const [newTagColor, setNewTagColor] = createSignal(TAG_PALETTE[0]);

  const toggle = (path: string, e: MouseEvent) => {
    e.stopPropagation();
    setCollapsed((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  const tree = createMemo(() => {
    const directMap = new Map<string, Set<string>>();
    const allPaths = new Set<string>(props.tagConfig.custom_tags);

    for (const n of props.notes) {
      for (const raw of n.tags) {
        const clean = raw.trim().toLowerCase();
        if (!clean) continue;
        allPaths.add(clean);
        let set = directMap.get(clean);
        if (!set) {
          set = new Set();
          directMap.set(clean, set);
        }
        set.add(n.note_id);
      }
    }

    const nodeMap = new Map<string, TagNode>();
    const roots: TagNode[] = [];

    const ensureNode = (fullPath: string): TagNode => {
      const existing = nodeMap.get(fullPath);
      if (existing) return existing;
      const parts = fullPath.split("/");
      const segment = parts[parts.length - 1];
      const node: TagNode = {
        segment,
        fullPath,
        directCount: directMap.get(fullPath)?.size ?? 0,
        totalCount: 0,
        children: [],
      };
      nodeMap.set(fullPath, node);
      if (parts.length === 1) {
        roots.push(node);
      } else {
        const parent = ensureNode(parts.slice(0, -1).join("/"));
        parent.children.push(node);
      }
      return node;
    };

    for (const p of allPaths) {
      ensureNode(p);
    }

    // Compute subtree unique note counts & sort alphabetically
    const computeCounts = (node: TagNode): Set<string> => {
      const ids = new Set<string>(directMap.get(node.fullPath) ?? []);
      node.children.sort((a, b) => a.segment.localeCompare(b.segment));
      for (const child of node.children) {
        for (const id of computeCounts(child)) ids.add(id);
      }
      node.totalCount = ids.size;
      return ids;
    };
    roots.sort((a, b) => a.segment.localeCompare(b.segment));
    for (const r of roots) computeCounts(r);
    return roots;
  });

  async function submitNewTag(e: Event) {
    e.preventDefault();
    const parent = creatingUnder();
    const raw = newTagName().trim().replace(/^#/, "").replace(/^\/+|\/+$/g, "");
    if (parent === null || !raw) return;
    const full = parent ? `${parent}/${raw}` : raw;
    await props.onCreateTag(full, newTagColor());
    setNewTagName("");
    setCreatingUnder(null);
  }

  const renderNode = (node: TagNode, depth: number) => {
    const hasChildren = () => node.children.length > 0;
    const isCollapsed = () => Boolean(collapsed()[node.fullPath]);
    const color = () => resolveTagColor(node.fullPath, props.tagConfig.tag_colors);

    return (
      <div class="tag-tree-branch">
        <div
          class={`tree-row tag-tree-row ${
            props.selectedTag === node.fullPath ? "active" : ""
          }`}
          style={{ "padding-left": `${8 + depth * 15}px` }}
          onClick={() => props.onSelectTag(node.fullPath)}
          onContextMenu={(e) => {
            if (!props.onContextMenuTag) return;
            e.preventDefault();
            e.stopPropagation();
            props.onContextMenuTag(node.fullPath, color(), e);
          }}
        >
          <span
            class={`tree-chevron ${hasChildren() ? "" : "empty"}`}
            onClick={(e) => hasChildren() && toggle(node.fullPath, e)}
          >
            {hasChildren() ? (isCollapsed() ? "▸" : "▾") : ""}
          </span>
          <span class="tag-color-dot" style={{ background: color() }} />
          <span class="tree-label" title={`#${node.fullPath}`}>
            {node.segment}
          </span>
          <span class="tag-count-pill">{node.totalCount}</span>
          <div class="tree-actions">
            <button
              class="tree-action-btn"
              title={`Create subtag under #${node.fullPath}`}
              onClick={(e) => {
                e.stopPropagation();
                setCreatingUnder(node.fullPath);
                setNewTagName("");
                setNewTagColor(color());
              }}
            >
              +
            </button>
            <button
              class="tree-action-btn"
              title="Inspect in Zettelkasten Graph"
              onClick={(e) => {
                e.stopPropagation();
                props.onOpenTagInGraph(node.fullPath);
              }}
            >
              <AtenasIcon name="graph" size={13} />
            </button>
          </div>
        </div>

        <Show when={hasChildren() && !isCollapsed()}>
          <div class="tag-tree-children">
            <For each={node.children}>{(child) => renderNode(child, depth + 1)}</For>
          </div>
        </Show>
      </div>
    );
  };

  return (
    <div class="tag-tree-wrap">
      <div class="tag-tree-toolbar">
        <button
          class="btn-tag-new"
          onClick={() => {
            setCreatingUnder("");
            setNewTagName("");
            setNewTagColor(TAG_PALETTE[0]);
          }}
        >
          + New Tag
        </button>
      </div>

      <Show when={creatingUnder() !== null}>
        <form class="tag-create-form" onSubmit={(e) => void submitNewTag(e)}>
          <div class="tag-create-parent">
            {creatingUnder() ? `Subtag of #${creatingUnder()}/` : "New root tag"}
          </div>
          <input
            class="modal-input tag-create-input"
            type="text"
            autofocus
            placeholder={creatingUnder() ? "subtag-name" : "e.g. math or cs/ai"}
            value={newTagName()}
            onInput={(e) => setNewTagName(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Escape" && setCreatingUnder(null)}
          />
          <div class="tag-create-footer">
            <div class="tag-palette-mini">
              <For each={TAG_PALETTE}>
                {(c) => (
                  <button
                    type="button"
                    class={`marker-dot ${newTagColor() === c ? "selected" : ""}`}
                    style={{ background: c }}
                    onClick={() => setNewTagColor(c)}
                  />
                )}
              </For>
            </div>
            <div class="tag-create-btns">
              <button
                type="button"
                class="code-btn"
                onClick={() => setCreatingUnder(null)}
              >
                ×
              </button>
              <button type="submit" class="code-btn code-btn-run">
                Add
              </button>
            </div>
          </div>
        </form>
      </Show>

      <Show
        when={tree().length > 0}
        fallback={
          <div class="card-empty" style={{ padding: "12px 8px" }}>
            No tags yet. Click <strong>+ New Tag</strong> to create a hierarchy.
          </div>
        }
      >
        <For each={tree()}>{(root) => renderNode(root, 0)}</For>
      </Show>
    </div>
  );
}
