import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import { Application, Container, Graphics, Text, TextStyle } from "pixi.js";
import { AtenasIcon, UserIcon } from "./AtenasIcon";
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api } from "../api";
import { presetCssForCover } from "../covers";
import type { GraphData, NoteSummary, TagGraphConfig } from "../types";
import { resolveTagColor, TAG_PALETTE } from "./TagTree";

interface TagNodeDatum {
  id: string; // full tag path
  label: string;
  noteCount: number;
  noteIds: string[];
  colorHex: string;
}

interface PageSimNode extends SimulationNodeDatum {
  id: string;
  label: string;
  filePath: string | null;
  resolved: boolean;
  primaryTag: string | null;
  avgRetrievability: number | null;
  cardCount: number;
}

interface TagSimNode extends SimulationNodeDatum {
  id: string;
  data: TagNodeDatum;
}

interface GenericLink<N extends SimulationNodeDatum> extends SimulationLinkDatum<N> {
  edgeType: string;
}

interface Props {
  notes: NoteSummary[];
  tagConfig: TagGraphConfig;
  initialTag?: string | null;
  onSaveTagConfig: (cfg: TagGraphConfig) => Promise<void>;
  onOpenNote: (filePath: string) => void;
  onClose: () => void;
}

function hexToNum(hex: string): number {
  const clean = hex.replace("#", "").trim();
  const parsed = Number.parseInt(clean, 16);
  return Number.isFinite(parsed) ? parsed : 0xe08a5e;
}

function retrievabilityColor(r: number | null): number {
  if (r === null) return 0xe08a5e;
  if (r >= 0.85) return 0x7bc4a4;
  if (r >= 0.6) return 0xf2b880;
  return 0xe57373;
}

function drawStyledEdge(
  g: Graphics,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  style: "solid" | "dashed" | "curved",
  color: number,
  width: number,
  alpha: number
) {
  if (style === "curved") {
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const cx = mx - dy * 0.16;
    const cy = my + dx * 0.16;
    g.moveTo(x1, y1).quadraticCurveTo(cx, cy, x2, y2).stroke({ width, color, alpha });
    return;
  }

  if (style === "dashed") {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const dashLen = 6;
    const gapLen = 5;
    const steps = Math.max(1, Math.floor(dist / (dashLen + gapLen)));
    const ux = (x2 - x1) / (dist || 1);
    const uy = (y2 - y1) / (dist || 1);
    for (let i = 0; i < steps; i++) {
      const start = i * (dashLen + gapLen);
      const end = Math.min(dist, start + dashLen);
      g.moveTo(x1 + ux * start, y1 + uy * start)
        .lineTo(x1 + ux * end, y1 + uy * end)
        .stroke({ width, color, alpha });
    }
    return;
  }

  g.moveTo(x1, y1).lineTo(x2, y2).stroke({ width, color, alpha });
}

export function GraphView(props: Props) {
  let canvasHost!: HTMLDivElement;

  // Primary view: Tag-based Graph! User can toggle Pages mode or Gallery view.
  const [graphMode, setGraphMode] = createSignal<"tags" | "pages">("tags");
  const [viewLayout, setViewLayout] = createSignal<"graph" | "gallery">("graph");
  const [srsOverlay, setSrsOverlay] = createSignal(false);
  const [showConfig, setShowConfig] = createSignal(false);
  const [selectedTagPath, setSelectedTagPath] = createSignal<string | null>(
    props.initialTag ?? null
  );
  const [hoveredLabel, setHoveredLabel] = createSignal("");
  const [pageGraphData, setPageGraphData] = createSignal<GraphData | null>(null);
  const [coverUrls, setCoverUrls] = createSignal<Record<string, string>>({});

  let pixiApp: Application | undefined;
  let canvasMounted = false;

  // Build hierarchical tag nodes + subtag/co-occurrence edges from notes & custom_tags
  const tagGraph = createMemo(() => {
    const tagToNotes = new Map<string, Set<string>>();
    const allTags = new Set<string>(props.tagConfig.custom_tags);

    for (const note of props.notes) {
      for (const raw of note.tags) {
        const clean = raw.trim().toLowerCase();
        if (!clean) continue;
        // Include every ancestor prefix so parent -> subtag hierarchy is always connected
        const parts = clean.split("/");
        for (let i = 1; i <= parts.length; i++) {
          const prefix = parts.slice(0, i).join("/");
          allTags.add(prefix);
          let set = tagToNotes.get(prefix);
          if (!set) {
            set = new Set();
            tagToNotes.set(prefix, set);
          }
          set.add(note.note_id);
        }
      }
    }

    // Also ensure ancestors of custom tags exist
    for (const t of Array.from(allTags)) {
      const parts = t.split("/");
      for (let i = 1; i < parts.length; i++) {
        allTags.add(parts.slice(0, i).join("/"));
      }
    }

    const nodes: TagNodeDatum[] = Array.from(allTags)
      .sort()
      .map((tagPath) => {
        const ids = Array.from(tagToNotes.get(tagPath) ?? []);
        return {
          id: tagPath,
          label: `#${tagPath}`,
          noteCount: ids.length,
          noteIds: ids,
          colorHex: resolveTagColor(tagPath, props.tagConfig.tag_colors),
        };
      });

    const edgeSet = new Set<string>();
    const edges: Array<{ source: string; target: string; edgeType: string }> = [];

    // 1. Hierarchical parent -> subtag edges
    for (const n of nodes) {
      const slash = n.id.lastIndexOf("/");
      if (slash > 0) {
        const parent = n.id.slice(0, slash);
        if (allTags.has(parent)) {
          const key = `sub:${parent}->${n.id}`;
          if (!edgeSet.has(key)) {
            edgeSet.add(key);
            edges.push({ source: parent, target: n.id, edgeType: "subtag" });
          }
        }
      }
    }

    // 2. Co-occurrence edges between distinct top-level/leaf tags sharing notes
    for (const note of props.notes) {
      const unique = Array.from(new Set(note.tags.map((t) => t.trim().toLowerCase()))).filter(
        Boolean
      );
      for (let i = 0; i < unique.length; i++) {
        for (let j = i + 1; j < unique.length; j++) {
          const [a, b] = unique[i] < unique[j] ? [unique[i], unique[j]] : [unique[j], unique[i]];
          if (b.startsWith(`${a}/`) || a.startsWith(`${b}/`)) continue;
          const key = `co:${a}<->${b}`;
          if (!edgeSet.has(key)) {
            edgeSet.add(key);
            edges.push({ source: a, target: b, edgeType: "cooccurrence" });
          }
        }
      }
    }

    return { nodes, edges };
  });

  const selectedTagNotes = createMemo(() => {
    const tag = selectedTagPath();
    if (!tag) return [];
    const prefix = `${tag}/`;
    return props.notes.filter((n) =>
      n.tags.some((t) => t === tag || t.startsWith(prefix))
    );
  });

  const selectedSubtags = createMemo(() => {
    const tag = selectedTagPath();
    if (!tag) return [];
    const prefix = `${tag}/`;
    return tagGraph()
      .nodes.filter((n) => n.id.startsWith(prefix))
      .map((n) => n.id);
  });

  const galleryGroups = createMemo(() => {
    const groups = tagGraph().nodes.filter((n) => n.noteCount > 0);
    return groups.map((g) => ({
      tag: g,
      pages: props.notes.filter((n) =>
        n.tags.some((t) => t === g.id || t.startsWith(`${g.id}/`))
      ),
    }));
  });

  async function resolveNoteCovers() {
    for (const n of props.notes) {
      if (n.cover && n.cover.startsWith("asset:") && !coverUrls()[n.note_id]) {
        void api.resolveAuxAssetUrl(n.note_id, n.cover.slice(6)).then((url) => {
          setCoverUrls((prev) => ({ ...prev, [n.note_id]: url }));
        });
      }
    }
  }

  function renderWebGLGraph() {
    if (!pixiApp || !canvasMounted || viewLayout() !== "graph") return;

    const app = pixiApp;
    const width = Math.max(500, canvasHost.clientWidth || 860);
    const height = Math.max(400, canvasHost.clientHeight || 600);
    app.renderer.resize(width, height);
    app.stage.removeChildren();

    const viewport = new Container();
    app.stage.addChild(viewport);

    const haloLayer = new Graphics();
    const edgeLayer = new Graphics();
    const nodeLayer = new Container();
    viewport.addChild(haloLayer, edgeLayer, nodeLayer);

    const labelStyle = new TextStyle({
      fill: 0xf3efea,
      fontSize: 11.5,
      fontFamily: "Inter, Segoe UI, sans-serif",
    });

    const cfg = props.tagConfig;
    const linkDist = cfg.link_distance || 115;
    const charge = cfg.charge_strength || -280;
    const lineStyle = cfg.line_style || "solid";

    if (graphMode() === "tags") {
      const tg = tagGraph();
      const simNodes: TagSimNode[] = tg.nodes.map((d, idx) => ({
        id: d.id,
        data: d,
        x: width / 2 + Math.cos(idx * 1.3) * 110,
        y: height / 2 + Math.sin(idx * 1.3) * 110,
      }));
      const byId = new Map(simNodes.map((n) => [n.id, n]));
      const simLinks: GenericLink<TagSimNode>[] = tg.edges
        .filter((e) => byId.has(e.source) && byId.has(e.target))
        .map((e) => ({ source: e.source, target: e.target, edgeType: e.edgeType }));

      const sim = forceSimulation<TagSimNode>(simNodes)
        .force(
          "link",
          forceLink<TagSimNode, GenericLink<TagSimNode>>(simLinks)
            .id((d) => d.id)
            .distance((l) => (l.edgeType === "subtag" ? linkDist * 0.72 : linkDist * 1.15))
        )
        .force("charge", forceManyBody().strength(charge))
        .force("center", forceCenter(width / 2, height / 2))
        .force(
          "collide",
          forceCollide<TagSimNode>((d) => Math.min(36, 14 + Math.sqrt(d.data.noteCount) * 4.8))
        )
        .stop();

      for (let i = 0; i < 240; i++) sim.tick();

      for (const link of simLinks) {
        const s = link.source as TagSimNode;
        const t = link.target as TagSimNode;
        if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
          continue;
        }
        const isSub = link.edgeType === "subtag";
        const edgeCol = isSub ? hexToNum(t.data.colorHex) : 0x736b63;
        drawStyledEdge(
          edgeLayer,
          s.x,
          s.y,
          t.x,
          t.y,
          lineStyle,
          edgeCol,
          isSub ? 2.1 : 1.1,
          isSub ? 0.65 : 0.38
        );
      }

      for (const n of simNodes) {
        const x = n.x ?? 0;
        const y = n.y ?? 0;
        const radius = Math.min(34, 9 + Math.sqrt(n.data.noteCount) * 4.8);
        const colorNum = hexToNum(n.data.colorHex);
        const isSelected = selectedTagPath() === n.id;

        const g = new Graphics();
        g.circle(0, 0, radius).fill({ color: colorNum, alpha: 0.9 });
        if (isSelected) {
          g.circle(0, 0, radius + 4).stroke({ width: 2.2, color: 0xf3efea, alpha: 0.95 });
        }
        g.x = x;
        g.y = y;
        g.eventMode = "static";
        g.cursor = "pointer";

        g.on("pointerover", () => {
          setHoveredLabel(
            `${n.data.label} · ${n.data.noteCount} ${n.data.noteCount === 1 ? "page" : "pages"}`
          );
        });
        g.on("pointerout", () => setHoveredLabel(""));
        g.on("pointertap", () => {
          setSelectedTagPath((cur) => (cur === n.id ? null : n.id));
        });

        const txt = new Text({
          text: `${n.data.label} (${n.data.noteCount})`,
          style: labelStyle,
        });
        txt.x = x + radius + 6;
        txt.y = y - 7;

        nodeLayer.addChild(g, txt);
      }
    } else {
      // Page-based view with tag grouping halos
      const graph = pageGraphData();
      if (graph) {
        const simNodes: PageSimNode[] = graph.nodes.map((n, idx) => ({
          id: n.id,
          label: n.label,
          filePath: n.file_path,
          resolved: n.resolved,
          primaryTag: n.primary_tag,
          avgRetrievability: n.avg_retrievability,
          cardCount: n.card_count,
          x: width / 2 + Math.cos(idx) * 120,
          y: height / 2 + Math.sin(idx) * 120,
        }));
        const byId = new Map(simNodes.map((n) => [n.id, n]));
        const simLinks: GenericLink<PageSimNode>[] = graph.edges
          .filter((e) => byId.has(e.source) && byId.has(e.target))
          .map((e) => ({ source: e.source, target: e.target, edgeType: e.edge_type }));

        const uniqueTags = Array.from(
          new Set(simNodes.map((n) => n.primaryTag).filter(Boolean))
        ) as string[];
        const clusterTargets = new Map<string, { x: number; y: number }>();
        uniqueTags.forEach((t, idx) => {
          const angle = (idx / Math.max(1, uniqueTags.length)) * Math.PI * 2;
          const r = Math.min(width, height) * 0.25;
          clusterTargets.set(t, {
            x: width / 2 + Math.cos(angle) * r,
            y: height / 2 + Math.sin(angle) * r,
          });
        });

        const sim = forceSimulation<PageSimNode>(simNodes)
          .force(
            "link",
            forceLink<PageSimNode, GenericLink<PageSimNode>>(simLinks)
              .id((d) => d.id)
              .distance(linkDist)
          )
          .force("charge", forceManyBody().strength(charge))
          .force("center", forceCenter(width / 2, height / 2))
          .force("collide", forceCollide(26))
          .force("tagCluster", (alpha) => {
            for (const n of simNodes) {
              if (n.primaryTag) {
                const target = clusterTargets.get(n.primaryTag);
                if (target && n.x !== undefined && n.y !== undefined) {
                  n.vx = (n.vx ?? 0) + (target.x - n.x) * 0.08 * alpha;
                  n.vy = (n.vy ?? 0) + (target.y - n.y) * 0.08 * alpha;
                }
              }
            }
          })
          .stop();

        for (let i = 0; i < 220; i++) sim.tick();

        // Tag group halos
        for (const tag of uniqueTags) {
          const members = simNodes.filter((n) => n.primaryTag === tag);
          if (members.length < 2) continue;
          let cx = 0;
          let cy = 0;
          for (const m of members) {
            cx += m.x ?? 0;
            cy += m.y ?? 0;
          }
          cx /= members.length;
          cy /= members.length;
          let maxR = 44;
          for (const m of members) {
            const d = Math.hypot((m.x ?? 0) - cx, (m.y ?? 0) - cy) + 32;
            if (d > maxR) maxR = d;
          }
          const col = hexToNum(resolveTagColor(tag, cfg.tag_colors));
          haloLayer.circle(cx, cy, maxR).fill({ color: col, alpha: 0.08 });
        }

        for (const link of simLinks) {
          const s = link.source as PageSimNode;
          const t = link.target as PageSimNode;
          if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
            continue;
          }
          const isHierarchy = link.edgeType === "hierarchy";
          drawStyledEdge(
            edgeLayer,
            s.x,
            s.y,
            t.x,
            t.y,
            lineStyle,
            isHierarchy ? 0xe08a5e : 0x736b63,
            isHierarchy ? 1.8 : 1.1,
            isHierarchy ? 0.6 : 0.45
          );
        }

        const useSrs = srsOverlay();
        for (const n of simNodes) {
          const x = n.x ?? 0;
          const y = n.y ?? 0;
          const radius = n.resolved
            ? Math.min(18, 7.5 + Math.sqrt(n.cardCount) * 2.5)
            : 5.5;
          const fillColor = !n.resolved
            ? 0x5c5650
            : useSrs
              ? retrievabilityColor(n.avgRetrievability)
              : n.primaryTag
                ? hexToNum(resolveTagColor(n.primaryTag, cfg.tag_colors))
                : 0xe08a5e;

          const g = new Graphics();
          g.circle(0, 0, radius).fill({
            color: fillColor,
            alpha: n.resolved ? 0.92 : 0.45,
          });
          g.x = x;
          g.y = y;
          g.eventMode = "static";
          g.cursor = n.resolved ? "pointer" : "default";

          g.on("pointerover", () => setHoveredLabel(n.label));
          g.on("pointerout", () => setHoveredLabel(""));
          g.on("pointertap", () => {
            if (n.filePath) {
              props.onOpenNote(n.filePath);
              props.onClose();
            }
          });

          const txt = new Text({ text: n.label, style: labelStyle });
          txt.x = x + radius + 5;
          txt.y = y - 6;
          txt.alpha = n.resolved ? 0.9 : 0.45;
          nodeLayer.addChild(g, txt);
        }
      }
    }

    // Attach pan & zoom on the stage viewport
    const canvas = app.canvas;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e: PointerEvent) => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      viewport.x += e.clientX - lastX;
      viewport.y += e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      app.render();
    };
    const onUp = () => {
      dragging = false;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      const nextScale = Math.min(3, Math.max(0.3, viewport.scale.x * factor));
      viewport.scale.set(nextScale);
      app.render();
    };

    canvas.onpointerdown = onDown;
    window.onpointermove = onMove;
    window.onpointerup = onUp;
    canvas.onwheel = onWheel;

    app.render();
  }

  onMount(async () => {
    void resolveNoteCovers();
    setPageGraphData(await api.getGraphData());

    const app = new Application();
    await app.init({
      width: Math.max(500, canvasHost?.clientWidth || 860),
      height: Math.max(400, canvasHost?.clientHeight || 600),
      background: 0x181716,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    app.ticker.stop();
    pixiApp = app;
    if (canvasHost) {
      canvasHost.innerHTML = "";
      canvasHost.appendChild(app.canvas);
      canvasMounted = true;
      renderWebGLGraph();
    }

    onCleanup(() => {
      window.onpointermove = null;
      window.onpointerup = null;
      canvasMounted = false;
      app.destroy(true);
    });
  });

  createEffect(() => {
    // Re-render whenever mode, layout, selection, or config changes
    graphMode();
    viewLayout();
    srsOverlay();
    selectedTagPath();
    props.tagConfig;
    props.notes;
    pageGraphData();
    if (viewLayout() === "graph" && pixiApp && canvasHost) {
      if (pixiApp.canvas.parentElement !== canvasHost) {
        canvasHost.innerHTML = "";
        canvasHost.appendChild(pixiApp.canvas);
      }
      renderWebGLGraph();
    }
  });

  function updateConfig(patch: Partial<TagGraphConfig>) {
    void props.onSaveTagConfig({ ...props.tagConfig, ...patch });
  }

  function updateTagColor(tagPath: string, color: string) {
    void props.onSaveTagConfig({
      ...props.tagConfig,
      tag_colors: { ...props.tagConfig.tag_colors, [tagPath]: color },
    });
  }

  return (
    <div class="graph-pane">
      <div class="review-header">
        <div class="review-title-group">
          <h3>Zettelkasten</h3>
          <div class="segmented-control">
            <button
              class={graphMode() === "tags" ? "active" : ""}
              onClick={() => setGraphMode("tags")}
            >
              Tags (Primary)
            </button>
            <button
              class={graphMode() === "pages" ? "active" : ""}
              onClick={() => setGraphMode("pages")}
            >
              Pages
            </button>
          </div>
          <div class="segmented-control">
            <button
              class={viewLayout() === "graph" ? "active" : ""}
              onClick={() => setViewLayout("graph")}
            >
              <AtenasIcon name="graph" size={14} /> Graph
            </button>
            <button
              class={viewLayout() === "gallery" ? "active" : ""}
              onClick={() => setViewLayout("gallery")}
            >
              ▦ Gallery
            </button>
          </div>
          <span class="status-pill">{hoveredLabel()}</span>
        </div>

        <div class="review-controls">
          <Show when={graphMode() === "pages" && viewLayout() === "graph"}>
            <button
              class={`btn ${srsOverlay() ? "btn-primary" : ""}`}
              onClick={() => setSrsOverlay((v) => !v)}
            >
              {srsOverlay() ? "Memory Decay: ON" : "Memory Decay"}
            </button>
          </Show>
          <button
            class={`btn ${showConfig() ? "btn-primary" : ""}`}
            onClick={() => setShowConfig((v) => !v)}
          >
            <AtenasIcon name="settings" size={14} /> Graph Style
          </button>
          <button class="btn" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>

      <div class="graph-studio-body">
        {/* Main Graph Canvas or Gallery Mode */}
        <Show
          when={viewLayout() === "graph"}
          fallback={
            <div class="zk-gallery-scroll">
              <Show
                when={galleryGroups().length > 0}
                fallback={
                  <div class="empty-state">
                    Add tags to your pages to organize them in the Zettelkasten Gallery.
                  </div>
                }
              >
                <For each={galleryGroups()}>
                  {(group) => (
                    <section class="zk-gallery-group">
                      <div class="zk-gallery-group-head">
                        <span
                          class="tag-color-dot"
                          style={{ background: group.tag.colorHex }}
                        />
                        <h4>{group.tag.label}</h4>
                        <span class="status-pill">
                          {group.pages.length}{" "}
                          {group.pages.length === 1 ? "page" : "pages"}
                        </span>
                      </div>
                      <div class="note-gallery">
                        <For each={group.pages}>
                          {(note) => {
                            const bg = () => {
                              if (note.cover && /^https?:\/\//i.test(note.cover)) {
                                return {
                                  "background-image": `url("${note.cover}")`,
                                  "background-size": "cover",
                                  "background-position": "center",
                                };
                              }
                              const url = coverUrls()[note.note_id];
                              return url
                                ? {
                                    "background-image": `url("${url}")`,
                                    "background-size": "cover",
                                    "background-position": "center",
                                  }
                                : {
                                    background: presetCssForCover(
                                      note.cover,
                                      note.tags[0] || note.title
                                    ),
                                  };
                            };
                            return (
                              <div
                                class="gallery-card"
                                onClick={() => {
                                  props.onOpenNote(note.file_path);
                                  props.onClose();
                                }}
                              >
                                <div class="gallery-card-cover" style={bg()} />
                                <div class="gallery-card-content">
                                  <div class="gallery-card-icon-static">
                                    <UserIcon icon={note.icon} fallback="note" size={16} />
                                  </div>
                                  <div class="gallery-card-title">{note.title}</div>
                                </div>
                              </div>
                            );
                          }}
                        </For>
                      </div>
                    </section>
                  )}
                </For>
              </Show>
            </div>
          }
        >
          <div class="graph-canvas-host" ref={canvasHost} />
        </Show>

        {/* Right Drawer: Selected Tag Pages Gallery (when clicking a Tag point) */}
        <Show when={graphMode() === "tags" && selectedTagPath() && viewLayout() === "graph"}>
          <aside class="zk-inspector-drawer">
            <div class="zk-drawer-head">
              <div class="zk-drawer-title">
                <span
                  class="tag-color-dot"
                  style={{
                    background: resolveTagColor(
                      selectedTagPath()!,
                      props.tagConfig.tag_colors
                    ),
                  }}
                />
                <strong>#{selectedTagPath()}</strong>
              </div>
              <button class="tab-close" onClick={() => setSelectedTagPath(null)}>
                ×
              </button>
            </div>

            <div class="zk-drawer-section">
              <div class="icon-group-title">Tag Color</div>
              <div class="tag-palette-mini">
                <For each={TAG_PALETTE}>
                  {(c) => (
                    <button
                      class={`marker-dot ${
                        resolveTagColor(selectedTagPath()!, props.tagConfig.tag_colors) === c
                          ? "selected"
                          : ""
                      }`}
                      style={{ background: c }}
                      onClick={() => updateTagColor(selectedTagPath()!, c)}
                    />
                  )}
                </For>
              </div>
            </div>

            <Show when={selectedSubtags().length > 0}>
              <div class="zk-drawer-section">
                <div class="icon-group-title">Subtags</div>
                <div class="tag-pills">
                  <For each={selectedSubtags()}>
                    {(st) => (
                      <button
                        class="subnote-pill"
                        onClick={() => setSelectedTagPath(st)}
                      >
                        #{st}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            </Show>

            <div class="zk-drawer-section zk-drawer-pages">
              <div class="icon-group-title">
                Linked Pages ({selectedTagNotes().length})
              </div>
              <Show
                when={selectedTagNotes().length > 0}
                fallback={
                  <div class="card-empty">No pages linked to this tag yet.</div>
                }
              >
                <div class="zk-drawer-card-list">
                  <For each={selectedTagNotes()}>
                    {(note) => (
                      <div
                        class="gallery-card embedded-gallery-card"
                        onClick={() => {
                          props.onOpenNote(note.file_path);
                          props.onClose();
                        }}
                      >
                        <div
                          class="gallery-card-cover"
                          style={{
                            background: presetCssForCover(
                              note.cover,
                              note.tags[0] || note.title
                            ),
                          }}
                        />
                        <div class="gallery-card-content">
                          <div class="gallery-card-icon-static"><UserIcon icon={note.icon} fallback="note" size={16} /></div>
                          <div class="gallery-card-title">{note.title}</div>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </aside>
        </Show>

        {/* Right Drawer: Graph Visualization Configuration */}
        <Show when={showConfig()}>
          <aside class="zk-inspector-drawer">
            <div class="zk-drawer-head">
              <strong>Graph Visualization</strong>
              <button class="tab-close" onClick={() => setShowConfig(false)}>
                ×
              </button>
            </div>

            <div class="zk-drawer-section">
              <div class="icon-group-title">Connecting Line Style</div>
              <div class="segmented-control">
                <button
                  class={props.tagConfig.line_style === "solid" ? "active" : ""}
                  onClick={() => updateConfig({ line_style: "solid" })}
                >
                  Solid
                </button>
                <button
                  class={props.tagConfig.line_style === "dashed" ? "active" : ""}
                  onClick={() => updateConfig({ line_style: "dashed" })}
                >
                  Dashed
                </button>
                <button
                  class={props.tagConfig.line_style === "curved" ? "active" : ""}
                  onClick={() => updateConfig({ line_style: "curved" })}
                >
                  Curved
                </button>
              </div>
            </div>

            <div class="zk-drawer-section">
              <div class="icon-group-title">
                Node Distance: {Math.round(props.tagConfig.link_distance)}px
              </div>
              <input
                type="range"
                min="60"
                max="240"
                step="5"
                value={props.tagConfig.link_distance}
                onInput={(e) =>
                  updateConfig({ link_distance: Number(e.currentTarget.value) })
                }
              />
            </div>

            <div class="zk-drawer-section">
              <div class="icon-group-title">
                Repulsion: {Math.round(Math.abs(props.tagConfig.charge_strength))}
              </div>
              <input
                type="range"
                min="80"
                max="550"
                step="10"
                value={Math.abs(props.tagConfig.charge_strength)}
                onInput={(e) =>
                  updateConfig({ charge_strength: -Number(e.currentTarget.value) })
                }
              />
            </div>

            <div class="zk-drawer-section zk-drawer-pages">
              <div class="icon-group-title">Tag Colors</div>
              <div class="zk-color-list">
                <For each={tagGraph().nodes}>
                  {(t) => (
                    <div class="zk-color-row">
                      <span class="tree-label">{t.label}</span>
                      <input
                        type="color"
                        class="zk-color-input"
                        value={t.colorHex}
                        onInput={(e) => updateTagColor(t.id, e.currentTarget.value)}
                      />
                    </div>
                  )}
                </For>
              </div>
            </div>
          </aside>
        </Show>
      </div>
    </div>
  );
}
