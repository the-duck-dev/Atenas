import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { api } from "../api";
import { AtenasIcon, UserIcon } from "./AtenasIcon";
import type {
  CanvasEdge,
  CanvasNode,
  CanvasSide,
  JsonCanvasData,
  NoteSummary,
} from "../types";
import { renderMathText } from "../utils/mathText";
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextMenuState,
} from "./ContextMenu";

const CANVAS_COLORS: Array<{ id: string | undefined; label: string; hex: string }> = [
  { id: undefined, label: "Default", hex: "#524b44" },
  { id: "1", label: "Red", hex: "#e05252" },
  { id: "2", label: "Orange", hex: "#e08e45" },
  { id: "3", label: "Yellow", hex: "#d9b94e" },
  { id: "4", label: "Green", hex: "#5bb37e" },
  { id: "5", label: "Cyan", hex: "#4db3c5" },
  { id: "6", label: "Purple", hex: "#9b72cf" },
];

function resolveCanvasColor(color?: string): string | null {
  if (!color) return null;
  const preset = CANVAS_COLORS.find((c) => c.id === color);
  if (preset) return preset.hex;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return color;
  return null;
}

function makeId(): string {
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCanvasJson(raw: string): JsonCanvasData {
  try {
    const parsed = JSON.parse(raw) as Partial<JsonCanvasData>;
    return {
      nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    };
  } catch {
    return { nodes: [], edges: [] };
  }
}

function portCoords(node: CanvasNode, side: CanvasSide): { x: number; y: number } {
  switch (side) {
    case "top":
      return { x: node.x + node.width / 2, y: node.y };
    case "bottom":
      return { x: node.x + node.width / 2, y: node.y + node.height };
    case "left":
      return { x: node.x, y: node.y + node.height / 2 };
    case "right":
    default:
      return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

function bestSidesBetween(a: CanvasNode, b: CanvasNode): [CanvasSide, CanvasSide] {
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? ["right", "left"] : ["left", "right"];
  }
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

function bezierPath(
  p1: { x: number; y: number },
  s1: CanvasSide,
  p2: { x: number; y: number },
  s2: CanvasSide
): { d: string; midX: number; midY: number } {
  const dist = Math.max(48, Math.min(180, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.45));
  const offset = (p: { x: number; y: number }, s: CanvasSide) => {
    if (s === "left") return { x: p.x - dist, y: p.y };
    if (s === "right") return { x: p.x + dist, y: p.y };
    if (s === "top") return { x: p.x, y: p.y - dist };
    return { x: p.x, y: p.y + dist };
  };
  const c1 = offset(p1, s1);
  const c2 = offset(p2, s2);
  const d = `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`;
  // Cubic bezier midpoint at t=0.5
  const midX = 0.125 * p1.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * p2.x;
  const midY = 0.125 * p1.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * p2.y;
  return { d, midX, midY };
}

interface Props {
  filePath: string;
  content: string;
  notes: NoteSummary[];
  pdfs: string[];
  onChange: (nextJson: string) => void;
  onOpenNote: (filePath: string, newTab?: boolean) => void;
  onOpenPdf: (filePath: string, newTab?: boolean) => void;
}

export function CanvasView(props: Props) {
  let stageEl!: HTMLDivElement;

  const initial = parseCanvasJson(props.content);
  const [nodes, setNodes] = createSignal<CanvasNode[]>(initial.nodes);
  const [edges, setEdges] = createSignal<CanvasEdge[]>(initial.edges);
  const [pan, setPan] = createSignal({ x: 80, y: 80 });
  const [zoom, setZoom] = createSignal(1);
  const [snapToGrid, setSnapToGrid] = createSignal(true);

  const [selectedNodeIds, setSelectedNodeIds] = createSignal<string[]>([]);
  const [selectedEdgeIds, setSelectedEdgeIds] = createSignal<string[]>([]);
  const selectedNodeId = () =>
    selectedNodeIds().length === 1 ? selectedNodeIds()[0] : null;
  const selectedEdgeId = () =>
    selectedEdgeIds().length === 1 ? selectedEdgeIds()[0] : null;
  const setSelectedNodeId = (id: string | null) =>
    setSelectedNodeIds(id ? [id] : []);
  const setSelectedEdgeId = (id: string | null) =>
    setSelectedEdgeIds(id ? [id] : []);
  const [marquee, setMarquee] = createSignal<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);
  const [editingNodeId, setEditingNodeId] = createSignal<string | null>(null);
  const [editingEdgeId, setEditingEdgeId] = createSignal<string | null>(null);
  const [pendingSpawnPt, setPendingSpawnPt] = createSignal<{ x: number; y: number } | null>(
    null
  );
  const [ctxMenu, setCtxMenu] = createSignal<ContextMenuState | null>(null);
  const [filePreviews, setFilePreviews] = createSignal<Record<string, string>>({});

  const [showFilePicker, setShowFilePicker] = createSignal(false);
  const [fileQuery, setFileQuery] = createSignal("");
  const [showLinkModal, setShowLinkModal] = createSignal(false);
  const [linkUrlInput, setLinkUrlInput] = createSignal("");

  const [connecting, setConnecting] = createSignal<{
    fromNode: string;
    fromSide: CanvasSide;
    x: number;
    y: number;
  } | null>(null);

  const [undoStack, setUndoStack] = createSignal<string[]>([]);
  const [redoStack, setRedoStack] = createSignal<string[]>([]);

  let loadedPath = props.filePath;
  const requestedPreviews = new Set<string>();
  createEffect(() => {
    if (props.filePath !== loadedPath) {
      loadedPath = props.filePath;
      const parsed = parseCanvasJson(props.content);
      setNodes(parsed.nodes);
      setEdges(parsed.edges);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedNodeId(null);
      setSelectedEdgeId(null);
      setEditingNodeId(null);
      setEditingEdgeId(null);
    }
    for (const n of nodes()) {
      if (n.type === "file" && !n.file.toLowerCase().endsWith(".pdf")) {
        const fp = n.file;
        if (!requestedPreviews.has(fp) && filePreviews()[fp] === undefined) {
          requestedPreviews.add(fp);
          void api
            .readNote(fp)
            .then((doc) => {
              const stripped = doc.content
                .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, "")
                .trim();
              setFilePreviews((prev) => ({ ...prev, [fp]: stripped }));
            })
            .catch(() => {
              setFilePreviews((prev) => ({ ...prev, [fp]: "" }));
            });
        }
      }
    }
  });

  const emitChange = (
    nextNodes: CanvasNode[],
    nextEdges: CanvasEdge[],
    recordHistory = true
  ) => {
    if (recordHistory) {
      const prevSnap = JSON.stringify({ nodes: nodes(), edges: edges() });
      setUndoStack((s) => [...s.slice(-49), prevSnap]);
      setRedoStack([]);
    }
    setNodes(nextNodes);
    setEdges(nextEdges);
    props.onChange(JSON.stringify({ nodes: nextNodes, edges: nextEdges }, null, 2));
  };

  const handleUndo = () => {
    const stack = undoStack();
    if (stack.length === 0) return;
    const prevSnap = stack[stack.length - 1];
    const curSnap = JSON.stringify({ nodes: nodes(), edges: edges() });
    setUndoStack(stack.slice(0, -1));
    setRedoStack((r) => [...r.slice(-49), curSnap]);
    const parsed = parseCanvasJson(prevSnap);
    emitChange(parsed.nodes, parsed.edges, false);
  };

  const handleRedo = () => {
    const stack = redoStack();
    if (stack.length === 0) return;
    const nextSnap = stack[stack.length - 1];
    const curSnap = JSON.stringify({ nodes: nodes(), edges: edges() });
    setRedoStack(stack.slice(0, -1));
    setUndoStack((u) => [...u.slice(-49), curSnap]);
    const parsed = parseCanvasJson(nextSnap);
    emitChange(parsed.nodes, parsed.edges, false);
  };

  const snap = (v: number) => (snapToGrid() ? Math.round(v / 20) * 20 : Math.round(v));

  const screenToWorld = (clientX: number, clientY: number) => {
    const rect = stageEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left - pan().x) / zoom(),
      y: (clientY - rect.top - pan().y) / zoom(),
    };
  };

  const viewportCenterWorld = () => {
    if (!stageEl) return { x: 160, y: 120 };
    const rect = stageEl.getBoundingClientRect();
    return {
      x: (rect.width / 2 - pan().x) / zoom(),
      y: (rect.height / 2 - pan().y) / zoom(),
    };
  };

  const nodeMap = createMemo(() => {
    const map = new Map<string, CanvasNode>();
    for (const n of nodes()) map.set(n.id, n);
    return map;
  });

  // Render groups behind regular nodes per JSON Canvas convention
  const orderedNodes = createMemo(() => {
    const groups = nodes().filter((n) => n.type === "group");
    const others = nodes().filter((n) => n.type !== "group");
    return [...groups, ...others];
  });

  // Key <For> by stable node IDs so updating text/position never unmounts DOM or loses textarea focus
  const orderedNodeIds = createMemo(() => orderedNodes().map((n) => n.id));

  const selectedNode = createMemo(() =>
    selectedNodeId() ? nodeMap().get(selectedNodeId()!) ?? null : null
  );
  const selectedEdge = createMemo(() =>
    selectedEdgeId() ? edges().find((e) => e.id === selectedEdgeId()) ?? null : null
  );

  const addTextNode = (x?: number, y?: number, autoEdit = true) => {
    const center = viewportCenterWorld();
    const node: CanvasNode = {
      id: makeId(),
      type: "text",
      x: snap((x ?? center.x) - 130),
      y: snap((y ?? center.y) - 60),
      width: 260,
      height: 120,
      text: "",
    };
    emitChange([...nodes(), node], edges());
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    if (autoEdit) setEditingNodeId(node.id);
  };

  const addGroupNode = (x?: number, y?: number) => {
    const center = viewportCenterWorld();
    const node: CanvasNode = {
      id: makeId(),
      type: "group",
      x: snap((x ?? center.x) - 220),
      y: snap((y ?? center.y) - 160),
      width: 440,
      height: 320,
      label: "Group",
    };
    emitChange([...nodes(), node], edges());
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
  };

  const addFileNode = (filePath: string) => {
    const pt = pendingSpawnPt() ?? viewportCenterWorld();
    const isPdf = filePath.toLowerCase().endsWith(".pdf");
    const node: CanvasNode = {
      id: makeId(),
      type: "file",
      x: snap(pt.x - 140),
      y: snap(pt.y - (isPdf ? 55 : 105)),
      width: isPdf ? 260 : 280,
      height: isPdf ? 110 : 210,
      file: filePath,
    };
    emitChange([...nodes(), node], edges());
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    setShowFilePicker(false);
    setPendingSpawnPt(null);
    setFileQuery("");
  };

  const addLinkNode = (url: string) => {
    const clean = url.trim();
    if (!/^https?:\/\/\S+/i.test(clean)) return;
    const pt = pendingSpawnPt() ?? viewportCenterWorld();
    const node: CanvasNode = {
      id: makeId(),
      type: "link",
      x: snap(pt.x - 140),
      y: snap(pt.y - 50),
      width: 280,
      height: 100,
      url: clean,
    };
    emitChange([...nodes(), node], edges());
    setSelectedNodeId(node.id);
    setSelectedEdgeId(null);
    setShowLinkModal(false);
    setPendingSpawnPt(null);
    setLinkUrlInput("");
  };

  const spawnMindMapBranch = (parentId: string) => {
    const parent = nodeMap().get(parentId);
    if (!parent) return;
    // Offset vertically if parent already has outgoing branches
    const siblingCount = edges().filter((e) => e.fromNode === parentId).length;
    const child: CanvasNode = {
      id: makeId(),
      type: "text",
      x: snap(parent.x + parent.width + 100),
      y: snap(parent.y + siblingCount * 150),
      width: 240,
      height: 110,
      color: parent.color,
      text: "",
    };
    const edge: CanvasEdge = {
      id: makeId(),
      fromNode: parent.id,
      fromSide: "right",
      toNode: child.id,
      toSide: "left",
      toEnd: "arrow",
      color: parent.color,
    };
    emitChange([...nodes(), child], [...edges(), edge]);
    setSelectedNodeId(child.id);
    setSelectedEdgeId(null);
    setEditingNodeId(child.id);
  };

  const updateNode = (
    id: string,
    patch: Partial<CanvasNode>,
    recordHistory = true
  ) => {
    const next = nodes().map((n) => (n.id === id ? ({ ...n, ...patch } as CanvasNode) : n));
    emitChange(next, edges(), recordHistory);
  };

  const deleteNode = (id: string) => {
    const nextNodes = nodes().filter((n) => n.id !== id);
    const nextEdges = edges().filter((e) => e.fromNode !== id && e.toNode !== id);
    emitChange(nextNodes, nextEdges);
    setSelectedNodeIds((prev) => prev.filter((x) => x !== id));
    if (editingNodeId() === id) setEditingNodeId(null);
  };

  const updateEdge = (id: string, patch: Partial<CanvasEdge>) => {
    const next = edges().map((e) => (e.id === id ? { ...e, ...patch } : e));
    emitChange(nodes(), next);
  };

  const deleteEdge = (id: string) => {
    emitChange(
      nodes(),
      edges().filter((e) => e.id !== id)
    );
    setSelectedEdgeIds((prev) => prev.filter((x) => x !== id));
  };

  const deleteSelection = () => {
    const nSet = new Set(selectedNodeIds());
    const eSet = new Set(selectedEdgeIds());
    if (nSet.size === 0 && eSet.size === 0) return;
    const nextNodes = nodes().filter((n) => !nSet.has(n.id));
    const nextEdges = edges().filter(
      (e) => !eSet.has(e.id) && !nSet.has(e.fromNode) && !nSet.has(e.toNode)
    );
    emitChange(nextNodes, nextEdges);
    setSelectedNodeIds([]);
    setSelectedEdgeIds([]);
    setEditingNodeId(null);
  };

  const applyColorToSelection = (color?: string) => {
    const nSet = new Set(selectedNodeIds());
    const eSet = new Set(selectedEdgeIds());
    const nextNodes =
      nSet.size > 0
        ? nodes().map((n) =>
            nSet.has(n.id) ? ({ ...n, color } as CanvasNode) : n
          )
        : nodes();
    const nextEdges =
      eSet.size > 0
        ? edges().map((e) => (eSet.has(e.id) ? { ...e, color } : e))
        : edges();
    emitChange(nextNodes, nextEdges);
  };

  const createGroupFromSelection = () => {
    const nSet = new Set(selectedNodeIds());
    const targets = nodes().filter((n) => nSet.has(n.id));
    if (targets.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of targets) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    const padX = 28;
    const padTop = 44;
    const padBottom = 28;
    const grp: CanvasNode = {
      id: makeId(),
      type: "group",
      x: snap(minX - padX),
      y: snap(minY - padTop),
      width: snap(maxX - minX + padX * 2),
      height: snap(maxY - minY + padTop + padBottom),
      label: "Group",
    };
    emitChange([...nodes(), grp], edges());
    setSelectedNodeIds([grp.id]);
    setSelectedEdgeIds([]);
    setEditingNodeId(grp.id);
  };

  const fitView = () => {
    const list = nodes();
    if (!stageEl || list.length === 0) {
      setPan({ x: 80, y: 80 });
      setZoom(1);
      return;
    }
    const rect = stageEl.getBoundingClientRect();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
    }
    const pad = 60;
    const bw = Math.max(100, maxX - minX);
    const bh = Math.max(100, maxY - minY);
    const nextZoom = Math.max(
      0.3,
      Math.min(1.25, Math.min((rect.width - pad * 2) / bw, (rect.height - pad * 2) / bh))
    );
    setZoom(nextZoom);
    setPan({
      x: (rect.width - bw * nextZoom) / 2 - minX * nextZoom,
      y: (rect.height - bh * nextZoom) / 2 - minY * nextZoom,
    });
  };

  // Keyboard shortcuts (Ctrl+Z/Y undo/redo, Tab = spawn branch, Delete = delete selected)
  const onGlobalKeyDown = (e: KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.tagName === "TEXTAREA" ||
        active.tagName === "INPUT" ||
        active.isContentEditable)
    ) {
      return;
    }
    const pane = stageEl?.closest(".canvas-pane");
    if (!pane || !active || !pane.contains(active)) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) handleRedo();
      else handleUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      handleRedo();
      return;
    }
    if (e.key === "Tab" && selectedNodeId()) {
      e.preventDefault();
      spawnMindMapBranch(selectedNodeId()!);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      if (selectedNodeIds().length > 0 || selectedEdgeIds().length > 0) {
        e.preventDefault();
        deleteSelection();
      }
    } else if (e.key === "Escape") {
      setSelectedNodeIds([]);
      setSelectedEdgeIds([]);
      setEditingNodeId(null);
      setEditingEdgeId(null);
    }
  };

  onMount(() => {
    window.addEventListener("keydown", onGlobalKeyDown);
    if (nodes().length > 0) {
      requestAnimationFrame(() => fitView());
    }
  });

  onCleanup(() => {
    window.removeEventListener("keydown", onGlobalKeyDown);
  });

  // Panning on empty canvas background, or Ctrl+Drag box marquee multi-selection
  const onStagePointerDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return;
    const target = e.target as HTMLElement;
    if (target.closest(".canvas-node, .canvas-floating-bar, .canvas-edge-hit")) return;

    stageEl?.focus();

    if (e.button === 0 && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      const startPt = screenToWorld(e.clientX, e.clientY);
      setMarquee({ x1: startPt.x, y1: startPt.y, x2: startPt.x, y2: startPt.y });

      const onMove = (ev: PointerEvent) => {
        const cur = screenToWorld(ev.clientX, ev.clientY);
        const box = { x1: startPt.x, y1: startPt.y, x2: cur.x, y2: cur.y };
        setMarquee(box);
        const minX = Math.min(box.x1, box.x2);
        const maxX = Math.max(box.x1, box.x2);
        const minY = Math.min(box.y1, box.y2);
        const maxY = Math.max(box.y1, box.y2);
        const inside = nodes()
          .filter(
            (n) =>
              n.x + n.width >= minX &&
              n.x <= maxX &&
              n.y + n.height >= minY &&
              n.y <= maxY
          )
          .map((n) => n.id);
        setSelectedNodeIds(inside);
        setSelectedEdgeIds([]);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        setMarquee(null);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      return;
    }

    setSelectedNodeIds([]);
    setSelectedEdgeIds([]);
    setEditingNodeId(null);
    setEditingEdgeId(null);

    const startX = e.clientX;
    const startY = e.clientY;
    const startPan = pan();
    const onMove = (ev: PointerEvent) => {
      setPan({
        x: startPan.x + (ev.clientX - startX),
        y: startPan.y + (ev.clientY - startY),
      });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const onStageWheel = (e: WheelEvent) => {
    e.preventDefault();
    const rect = stageEl.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const oldZoom = zoom();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.25, Math.min(2.5, oldZoom * factor));
    const wx = (mx - pan().x) / oldZoom;
    const wy = (my - pan().y) / oldZoom;
    setZoom(nextZoom);
    setPan({
      x: mx - wx * nextZoom,
      y: my - wy * nextZoom,
    });
  };

  const startNodeDrag = (node: CanvasNode, e: PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("textarea, input, button, .canvas-port, .canvas-resize-handle")) {
      return;
    }
    e.stopPropagation();
    stageEl?.focus();

    // Ctrl+Click or Shift+Click toggles/extends multi-selection
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      setSelectedNodeIds((prev) =>
        prev.includes(node.id)
          ? prev.filter((id) => id !== node.id)
          : [...prev, node.id]
      );
      if (!e.shiftKey) setSelectedEdgeIds([]);
      return;
    }

    // Clicking an unselected node selects only it; clicking an already-selected node drags the whole group
    if (!selectedNodeIds().includes(node.id)) {
      setSelectedNodeIds([node.id]);
      setSelectedEdgeIds([]);
    }

    const dragIds = new Set(selectedNodeIds());
    const origPositions = new Map<string, { x: number; y: number }>();
    for (const n of nodes()) {
      if (dragIds.has(n.id)) origPositions.set(n.id, { x: n.x, y: n.y });
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const beforeDragSnap = JSON.stringify({ nodes: nodes(), edges: edges() });
    let moved = false;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom();
      const dy = (ev.clientY - startY) / zoom();
      if (Math.hypot(dx, dy) > 2) moved = true;
      setNodes((prev) =>
        prev.map((n) => {
          const orig = origPositions.get(n.id);
          if (!orig) return n;
          return { ...n, x: snap(orig.x + dx), y: snap(orig.y + dy) } as CanvasNode;
        })
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (moved) {
        setUndoStack((s) => [...s.slice(-49), beforeDragSnap]);
        setRedoStack([]);
        emitChange(nodes(), edges(), false);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  type ResizeDir = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

  const startNodeResize = (node: CanvasNode, dir: ResizeDir, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = node.x;
    const origY = node.y;
    const origW = node.width;
    const origH = node.height;
    const minW = 120;
    const minH = 60;

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom();
      const dy = (ev.clientY - startY) / zoom();

      let nx = origX;
      let ny = origY;
      let nw = origW;
      let nh = origH;

      if (dir.includes("e")) {
        nw = Math.max(minW, snap(origW + dx));
      }
      if (dir.includes("s")) {
        nh = Math.max(minH, snap(origH + dy));
      }
      if (dir.includes("w")) {
        const right = origX + origW;
        const candX = snap(origX + dx);
        nx = Math.min(candX, right - minW);
        nw = right - nx;
      }
      if (dir.includes("n")) {
        const bottom = origY + origH;
        const candY = snap(origY + dy);
        ny = Math.min(candY, bottom - minH);
        nh = bottom - ny;
      }

      setNodes((prev) =>
        prev.map((n) =>
          n.id === node.id
            ? ({ ...n, x: nx, y: ny, width: nw, height: nh } as CanvasNode)
            : n
        )
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      emitChange(nodes(), edges());
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const startPortConnect = (fromNode: CanvasNode, fromSide: CanvasSide, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startPt = portCoords(fromNode, fromSide);
    setConnecting({ fromNode: fromNode.id, fromSide, x: startPt.x, y: startPt.y });

    const onMove = (ev: PointerEvent) => {
      const w = screenToWorld(ev.clientX, ev.clientY);
      setConnecting({ fromNode: fromNode.id, fromSide, x: w.x, y: w.y });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);

      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const portEl = el?.closest("[data-port-node]") as HTMLElement | null;
      const nodeEl = el?.closest("[data-canvas-node]") as HTMLElement | null;

      let toNodeId: string | null = null;
      let toSide: CanvasSide | undefined;

      if (portEl) {
        toNodeId = portEl.dataset.portNode ?? null;
        toSide = (portEl.dataset.portSide as CanvasSide | undefined) ?? undefined;
      } else if (nodeEl) {
        toNodeId = nodeEl.dataset.canvasNode ?? null;
      }

      if (toNodeId && toNodeId !== fromNode.id) {
        const targetNode = nodeMap().get(toNodeId);
        if (targetNode) {
          const [, autoToSide] = bestSidesBetween(fromNode, targetNode);
          const newEdge: CanvasEdge = {
            id: makeId(),
            fromNode: fromNode.id,
            fromSide,
            toNode: toNodeId,
            toSide: toSide ?? autoToSide,
            toEnd: "arrow",
          };
          emitChange(nodes(), [...edges(), newEdge]);
          setSelectedEdgeId(newEdge.id);
          setSelectedNodeId(null);
        }
      } else if (!toNodeId) {
        // Released into empty space: automatically create a connected text card there!
        const dropPt = screenToWorld(ev.clientX, ev.clientY);
        const w = 240;
        const h = 110;
        let nx = dropPt.x - w / 2;
        let ny = dropPt.y - h / 2;
        let autoToSide: CanvasSide = "left";
        if (fromSide === "right") {
          nx = dropPt.x;
          autoToSide = "left";
        } else if (fromSide === "left") {
          nx = dropPt.x - w;
          autoToSide = "right";
        } else if (fromSide === "bottom") {
          ny = dropPt.y;
          autoToSide = "top";
        } else if (fromSide === "top") {
          ny = dropPt.y - h;
          autoToSide = "bottom";
        }
        const created: CanvasNode = {
          id: makeId(),
          type: "text",
          x: snap(nx),
          y: snap(ny),
          width: w,
          height: h,
          color: fromNode.color,
          text: "",
        };
        const newEdge: CanvasEdge = {
          id: makeId(),
          fromNode: fromNode.id,
          fromSide,
          toNode: created.id,
          toSide: autoToSide,
          toEnd: "arrow",
          color: fromNode.color,
        };
        emitChange([...nodes(), created], [...edges(), newEdge]);
        setSelectedNodeId(created.id);
        setSelectedEdgeId(null);
        setEditingNodeId(created.id);
      }
      setConnecting(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const filteredVaultFiles = createMemo(() => {
    const q = fileQuery().trim().toLowerCase();
    const noteItems = props.notes.map((n) => ({
      kind: "note" as const,
      path: n.file_path,
      label: n.title,
      icon: n.icon || "📄",
    }));
    const pdfItems = props.pdfs.map((p) => ({
      kind: "pdf" as const,
      path: p,
      label: p.split("/").pop() || p,
      icon: "📑",
    }));
    const all = [...noteItems, ...pdfItems];
    if (!q) return all.slice(0, 40);
    return all
      .filter(
        (i) => i.label.toLowerCase().includes(q) || i.path.toLowerCase().includes(q)
      )
      .slice(0, 40);
  });

  const noteTitleByPath = createMemo(() => {
    const m = new Map<string, { title: string; icon: string }>();
    for (const n of props.notes) {
      m.set(n.file_path, { title: n.title, icon: n.icon || "📄" });
    }
    return m;
  });

  const openCanvasBgMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const pt = screenToWorld(e.clientX, e.clientY);
    const entries: ContextMenuEntry[] = [
      { kind: "header", label: "Canvas Actions" },
      {
        kind: "item",
        label: "Add Text Card Here",
        icon: <AtenasIcon name="plus" size={14} />,
        onSelect: () => addTextNode(pt.x, pt.y, true),
      },
      {
        kind: "item",
        label: "Add Note / PDF Here...",
        icon: <AtenasIcon name="note" size={14} />,
        onSelect: () => {
          setPendingSpawnPt(pt);
          setFileQuery("");
          setShowFilePicker(true);
        },
      },
      {
        kind: "item",
        label: "Add Link Card Here...",
        icon: <AtenasIcon name="link" size={14} />,
        onSelect: () => {
          setPendingSpawnPt(pt);
          setLinkUrlInput("");
          setShowLinkModal(true);
        },
      },
      {
        kind: "item",
        label: "Add Group Here",
        icon: "▢",
        onSelect: () => addGroupNode(pt.x, pt.y),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: snapToGrid() ? "Snap to Grid: On" : "Snap to Grid: Off",
        icon: "⊞",
        onSelect: () => setSnapToGrid((v) => !v),
      },
      {
        kind: "item",
        label: "Fit All Nodes",
        icon: "⤢",
        onSelect: () => fitView(),
      },
      {
        kind: "item",
        label: "Undo",
        icon: "↶",
        disabled: undoStack().length === 0,
        onSelect: () => handleUndo(),
      },
    ];
    setCtxMenu({ x: e.clientX, y: e.clientY, entries });
  };

  const openNodeCtxMenu = (node: CanvasNode, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedNodeIds().includes(node.id)) {
      setSelectedNodeIds([node.id]);
      setSelectedEdgeIds([]);
    }
    const selCount = selectedNodeIds().length;
    const multi = selCount > 1;
    const entries: ContextMenuEntry[] = [
      {
        kind: "header",
        label: multi ? `${selCount} Selected Blocks` : `Node (${node.type})`,
      },
      ...(!multi && (node.type === "text" || node.type === "group")
        ? [
            {
              kind: "item" as const,
              label: node.type === "group" ? "Rename Group" : "Edit Text",
              icon: "✎",
              onSelect: () => setEditingNodeId(node.id),
            },
          ]
        : []),
      ...(!multi && node.type === "file"
        ? [
            {
              kind: "item" as const,
              label: "Open Page / PDF",
              icon: "↗",
              onSelect: () => {
                if (node.file.toLowerCase().endsWith(".pdf")) {
                  props.onOpenPdf(node.file, false);
                } else {
                  props.onOpenNote(node.file, false);
                }
              },
            },
          ]
        : []),
      ...(!multi
        ? [
            {
              kind: "item" as const,
              label: "Add Connected Branch",
              icon: "↳",
              shortcut: "Tab",
              onSelect: () => spawnMindMapBranch(node.id),
            },
          ]
        : []),
      {
        kind: "item",
        label: "Create a group",
        icon: "▢",
        onSelect: () => createGroupFromSelection(),
      },
      {
        kind: "submenu",
        label: multi ? `Color (${selCount} selected)` : "Color",
        icon: <AtenasIcon name="palette" size={14} />,
        children: CANVAS_COLORS.map((c) => ({
          kind: "item" as const,
          label: c.label,
          onSelect: () => applyColorToSelection(c.id),
        })),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: multi ? `Delete Selected (${selCount})` : "Delete Node",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => deleteSelection(),
      },
    ];
    setCtxMenu({ x: e.clientX, y: e.clientY, entries });
  };

  const openEdgeCtxMenu = (edge: CanvasEdge, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedEdgeIds().includes(edge.id)) {
      setSelectedEdgeIds([edge.id]);
      setSelectedNodeIds([]);
    }
    const selCount = selectedEdgeIds().length;
    const multi = selCount > 1;
    const entries: ContextMenuEntry[] = [
      { kind: "header", label: multi ? `${selCount} Selected Arrows` : "Arrow / Edge" },
      ...(!multi
        ? [
            {
              kind: "item" as const,
              label: "Edit Arrow Label",
              icon: <AtenasIcon name="edit" size={14} />,
              onSelect: () => setEditingEdgeId(edge.id),
            },
            {
              kind: "item" as const,
              label:
                edge.fromEnd === "arrow"
                  ? "Make Single Arrow (→)"
                  : "Make Bidirectional (↔)",
              icon: "↔",
              onSelect: () =>
                updateEdge(edge.id, {
                  fromEnd: edge.fromEnd === "arrow" ? "none" : "arrow",
                  toEnd: "arrow",
                }),
            },
          ]
        : []),
      {
        kind: "submenu",
        label: multi ? `Color (${selCount} selected)` : "Color",
        icon: <AtenasIcon name="palette" size={14} />,
        children: CANVAS_COLORS.map((c) => ({
          kind: "item" as const,
          label: c.label,
          onSelect: () => applyColorToSelection(c.id),
        })),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: multi ? `Delete Selected Arrows (${selCount})` : "Delete Arrow",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => deleteSelection(),
      },
    ];
    setCtxMenu({ x: e.clientX, y: e.clientY, entries });
  };

  return (
    <div class="canvas-pane">
      {/* Top Canvas Toolbar */}
      <div class="canvas-toolbar">
        <div class="canvas-toolbar-group">
          <button
            type="button"
            class="code-btn"
            title="Add text card (or double-click canvas)"
            onClick={() => addTextNode()}
          >
            ＋ Text
          </button>
          <button
            type="button"
            class="code-btn"
            title="Add vault note or PDF card"
            onClick={() => {
              setFileQuery("");
              setShowFilePicker(true);
            }}
          >
            ＋ Note / PDF
          </button>
          <button
            type="button"
            class="code-btn"
            title="Add web link card"
            onClick={() => {
              setLinkUrlInput("");
              setShowLinkModal(true);
            }}
          >
            ＋ Link
          </button>
          <button
            type="button"
            class="code-btn"
            title="Add group container"
            onClick={() => addGroupNode()}
          >
            ＋ Group
          </button>
        </div>

        <div class="canvas-toolbar-group">
          <button
            type="button"
            class="code-btn"
            disabled={undoStack().length === 0}
            title="Undo (Ctrl+Z)"
            onClick={() => handleUndo()}
          >
            ↶
          </button>
          <button
            type="button"
            class="code-btn"
            disabled={redoStack().length === 0}
            title="Redo (Ctrl+Y)"
            onClick={() => handleRedo()}
          >
            ↷
          </button>
          <button
            type="button"
            class={`code-btn ${snapToGrid() ? "code-btn-active" : ""}`}
            title="Snap nodes to 20px grid"
            onClick={() => setSnapToGrid((v) => !v)}
          >
            ⊞ Snap
          </button>
          <button type="button" class="code-btn" onClick={() => fitView()}>
            ⤢ Fit
          </button>
          <button
            type="button"
            class="code-btn"
            onClick={() => setZoom((z) => Math.max(0.25, z - 0.15))}
          >
            −
          </button>
          <span class="canvas-zoom-label">{Math.round(zoom() * 100)}%</span>
          <button
            type="button"
            class="code-btn"
            onClick={() => setZoom((z) => Math.min(2.5, z + 0.15))}
          >
            +
          </button>
          <span class="canvas-hint">
            Double-click to add · Drag port to connect · Tab to branch
          </span>
        </div>
      </div>

      {/* Multi-Selection / Node / Edge Floating Action Bar */}
      <Show when={selectedNodeIds().length > 0 || selectedEdgeIds().length > 0}>
        <div class="canvas-floating-bar">
          <Show when={selectedNodeIds().length > 1 || selectedEdgeIds().length > 1}>
            <span class="status-pill">
              {selectedNodeIds().length > 0 ? `${selectedNodeIds().length} blocks` : ""}
              {selectedNodeIds().length > 0 && selectedEdgeIds().length > 0 ? " + " : ""}
              {selectedEdgeIds().length > 0 ? `${selectedEdgeIds().length} arrows` : ""}
            </span>
          </Show>

          <Show when={selectedNode()}>
            {(sn) => (
              <button
                type="button"
                class="code-btn"
                title="Create connected mind-map child node (Tab)"
                onClick={() => spawnMindMapBranch(sn().id)}
              >
                ↳ + Branch
              </button>
            )}
          </Show>

          <Show when={selectedNodeIds().length >= 1}>
            <button
              type="button"
              class="code-btn"
              title="Wrap selected blocks in a Group"
              onClick={() => createGroupFromSelection()}
            >
              ▢ Create Group
            </button>
          </Show>

          <Show when={selectedEdge()}>
            {(se) => (
              <>
                <input
                  class="canvas-edge-label-input"
                  type="text"
                  placeholder="Edge label..."
                  value={se().label ?? ""}
                  onInput={(e) => updateEdge(se().id, { label: e.currentTarget.value })}
                />
                <button
                  type="button"
                  class="code-btn"
                  title="Toggle bidirectional / single arrow"
                  onClick={() =>
                    updateEdge(se().id, {
                      fromEnd: se().fromEnd === "arrow" ? "none" : "arrow",
                      toEnd: "arrow",
                    })
                  }
                >
                  {se().fromEnd === "arrow" ? "↔ Both" : "→ Arrow"}
                </button>
              </>
            )}
          </Show>

          <div class="canvas-color-dots">
            <For each={CANVAS_COLORS}>
              {(c) => (
                <button
                  type="button"
                  class={`canvas-color-dot ${
                    (selectedNode()?.color ?? selectedEdge()?.color) === c.id &&
                    selectedNodeIds().length + selectedEdgeIds().length === 1
                      ? "selected"
                      : ""
                  }`}
                  style={{ background: c.hex }}
                  title={c.label}
                  onClick={() => applyColorToSelection(c.id)}
                />
              )}
            </For>
          </div>

          <Show when={selectedNode()?.type === "file"}>
            <button
              type="button"
              class="code-btn"
              onClick={() => {
                const fp = (selectedNode() as { file: string }).file;
                if (fp.toLowerCase().endsWith(".pdf")) props.onOpenPdf(fp, false);
                else props.onOpenNote(fp, false);
              }}
            >
              ↗ Open File
            </button>
          </Show>

          <button
            type="button"
            class="code-btn canvas-btn-danger"
            title="Delete selected (Delete)"
            onClick={() => deleteSelection()}
          >
            <AtenasIcon name="trash" size={13} /> Delete
          </button>
        </div>
      </Show>

      {/* Infinite Pan/Zoom Stage */}
      <div
        ref={stageEl}
        class="canvas-stage"
        tabIndex={0}
        style={{
          "background-position": `${pan().x}px ${pan().y}px`,
          "background-size": `${24 * zoom()}px ${24 * zoom()}px`,
        }}
        onPointerDown={onStagePointerDown}
        onWheel={onStageWheel}
        onContextMenu={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest(".canvas-node, .canvas-edge-hit, .canvas-floating-bar")) {
            return;
          }
          openCanvasBgMenu(e);
        }}
        onDblClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest(".canvas-node, .canvas-edge-hit, .canvas-edge-label-box")) return;
          const pt = screenToWorld(e.clientX, e.clientY);
          addTextNode(pt.x, pt.y, true);
        }}
      >
        <div
          class="canvas-world"
          style={{
            transform: `translate(${pan().x}px, ${pan().y}px) scale(${zoom()})`,
          }}
        >
          {/* SVG Edges Layer */}
          <svg class="canvas-edges-svg">
            <defs>
              <marker
                id="canvas-arrow"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="context-stroke" />
              </marker>
            </defs>

            <For each={edges()}>
              {(edge) => {
                const geom = createMemo(() => {
                  const a = nodeMap().get(edge.fromNode);
                  const b = nodeMap().get(edge.toNode);
                  if (!a || !b) return null;
                  const [autoFrom, autoTo] = bestSidesBetween(a, b);
                  const s1 = edge.fromSide ?? autoFrom;
                  const s2 = edge.toSide ?? autoTo;
                  return bezierPath(portCoords(a, s1), s1, portCoords(b, s2), s2);
                });
                const isEdgeSelected = () => selectedEdgeIds().includes(edge.id);
                const strokeColor = () =>
                  isEdgeSelected()
                    ? "#f59e0b"
                    : resolveCanvasColor(edge.color) ?? "#7b736c";

                return (
                  <Show when={geom()}>
                    {(g) => (
                      <g class="canvas-edge-group">
                        <path
                          class="canvas-edge-hit"
                          d={g().d}
                          fill="none"
                          stroke="transparent"
                          stroke-width="14"
                          onClick={(e) => {
                            e.stopPropagation();
                            stageEl?.focus();
                            if (e.shiftKey || e.ctrlKey || e.metaKey) {
                              setSelectedEdgeIds((prev) =>
                                prev.includes(edge.id)
                                  ? prev.filter((x) => x !== edge.id)
                                  : [...prev, edge.id]
                              );
                            } else {
                              setSelectedEdgeIds([edge.id]);
                              setSelectedNodeIds([]);
                            }
                          }}
                          onDblClick={(e) => {
                            e.stopPropagation();
                            setSelectedEdgeIds([edge.id]);
                            setSelectedNodeIds([]);
                            setEditingEdgeId(edge.id);
                          }}
                          onContextMenu={(e) => openEdgeCtxMenu(edge, e)}
                        />
                        <path
                          d={g().d}
                          fill="none"
                          stroke={strokeColor()}
                          stroke-width={isEdgeSelected() ? "2.8" : "2"}
                          marker-end={edge.toEnd === "none" ? undefined : "url(#canvas-arrow)"}
                          marker-start={edge.fromEnd === "arrow" ? "url(#canvas-arrow)" : undefined}
                        />
                        <Show when={edge.label?.trim() && editingEdgeId() !== edge.id}>
                          <g
                            class="canvas-edge-label-box"
                            transform={`translate(${g().midX}, ${g().midY})`}
                            onDblClick={(e) => {
                              e.stopPropagation();
                              setSelectedEdgeId(edge.id);
                              setEditingEdgeId(edge.id);
                            }}
                            onContextMenu={(e) => openEdgeCtxMenu(edge, e)}
                          >
                            <rect
                              x={-(edge.label!.length * 3.8 + 8)}
                              y={-11}
                              width={edge.label!.length * 7.6 + 16}
                              height={22}
                              rx={6}
                              fill="#1e1b18"
                              stroke={strokeColor()}
                              stroke-width="1"
                            />
                            <text
                              text-anchor="middle"
                              dominant-baseline="central"
                              fill="#ede6dd"
                              font-size="11.5"
                            >
                              {edge.label}
                            </text>
                          </g>
                        </Show>
                      </g>
                    )}
                  </Show>
                );
              }}
            </For>

            {/* Live Connection Drag Preview */}
            <Show when={connecting()}>
              {(conn) => {
                const fromNode = () => nodeMap().get(conn().fromNode);
                const d = () => {
                  const fn = fromNode();
                  if (!fn) return "";
                  const p1 = portCoords(fn, conn().fromSide);
                  return `M ${p1.x} ${p1.y} L ${conn().x} ${conn().y}`;
                };
                return (
                  <path
                    d={d()}
                    fill="none"
                    stroke="#d98a4f"
                    stroke-width="2"
                    stroke-dasharray="6 4"
                    marker-end="url(#canvas-arrow)"
                  />
                );
              }}
            </Show>
          </svg>

          {/* Inline Double-Click Edge Label Editor */}
          <Show when={editingEdgeId()}>
            {(eId) => {
              const edge = () => edges().find((x) => x.id === eId());
              const mid = () => {
                const ed = edge();
                if (!ed) return null;
                const a = nodeMap().get(ed.fromNode);
                const b = nodeMap().get(ed.toNode);
                if (!a || !b) return null;
                const [autoFrom, autoTo] = bestSidesBetween(a, b);
                const s1 = ed.fromSide ?? autoFrom;
                const s2 = ed.toSide ?? autoTo;
                return bezierPath(portCoords(a, s1), s1, portCoords(b, s2), s2);
              };
              return (
                <Show when={mid() && edge()}>
                  <input
                    class="canvas-edge-inline-input"
                    type="text"
                    placeholder="Arrow label..."
                    style={{
                      left: `${mid()!.midX}px`,
                      top: `${mid()!.midY}px`,
                    }}
                    ref={(el) =>
                      requestAnimationFrame(() => {
                        el.focus();
                        el.setSelectionRange(el.value.length, el.value.length);
                      })
                    }
                    value={edge()!.label ?? ""}
                    onInput={(e) => updateEdge(eId(), { label: e.currentTarget.value })}
                    onBlur={() => setEditingEdgeId(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === "Escape") {
                        e.preventDefault();
                        setEditingEdgeId(null);
                      }
                    }}
                  />
                </Show>
              );
            }}
          </Show>

          {/* Nodes Layer */}
          <For each={orderedNodeIds()}>
            {(nodeId) => {
              const node = () => nodeMap().get(nodeId);
              const accentHex = () => resolveCanvasColor(node()?.color);
              const isSelected = () => selectedNodeIds().includes(nodeId);
              const isEditing = () => editingNodeId() === nodeId;

              return (
                <Show when={node()}>
                  {(cur) => (
                    <div
                      data-canvas-node={nodeId}
                      class={`canvas-node canvas-node-${cur().type} ${
                        isSelected() ? "selected" : ""
                      }`}
                      style={{
                        left: `${cur().x}px`,
                        top: `${cur().y}px`,
                        width: `${cur().width}px`,
                        height: `${cur().height}px`,
                        "border-color": accentHex() ?? undefined,
                        background:
                          cur().type === "group" && accentHex()
                            ? `${accentHex()}18`
                            : undefined,
                      }}
                      onPointerDown={(e) => startNodeDrag(cur(), e)}
                      onContextMenu={(e) => openNodeCtxMenu(cur(), e)}
                      onDblClick={(e) => {
                        e.stopPropagation();
                        const n = cur();
                        if (n.type === "text" || n.type === "group") {
                          const snapBefore = JSON.stringify({
                            nodes: nodes(),
                            edges: edges(),
                          });
                          setUndoStack((s) => [...s.slice(-49), snapBefore]);
                          setRedoStack([]);
                          setEditingNodeId(nodeId);
                        } else if (n.type === "file") {
                          if (n.file.toLowerCase().endsWith(".pdf")) {
                            props.onOpenPdf(n.file, false);
                          } else {
                            props.onOpenNote(n.file, false);
                          }
                        }
                      }}
                    >
                      {/* Group Label Header */}
                      <Show when={cur().type === "group"}>
                        <div class="canvas-group-header">
                          <Show
                            when={isEditing()}
                            fallback={
                              <span>{(cur() as { label?: string }).label || "Group"}</span>
                            }
                          >
                            <input
                              class="canvas-group-label-input"
                              type="text"
                              ref={(el) => requestAnimationFrame(() => el.focus())}
                              value={(cur() as { label?: string }).label ?? ""}
                              onInput={(e) =>
                                updateNode(
                                  nodeId,
                                  { label: e.currentTarget.value },
                                  false
                                )
                              }
                              onBlur={() => setEditingNodeId(null)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === "Escape") {
                                  setEditingNodeId(null);
                                }
                              }}
                            />
                          </Show>
                        </div>
                      </Show>

                      {/* Text Node */}
                      <Show when={cur().type === "text"}>
                        <div class="canvas-node-body">
                          <Show
                            when={isEditing()}
                            fallback={
                              <div
                                class="canvas-text-rendered"
                                innerHTML={
                                  (cur() as { text: string }).text.trim()
                                    ? renderMathText((cur() as { text: string }).text)
                                    : '<span class="canvas-placeholder">Double-click to edit...</span>'
                                }
                              />
                            }
                          >
                            <textarea
                              class="canvas-text-editor"
                              ref={(el) =>
                                requestAnimationFrame(() => {
                                  el.focus();
                                  el.setSelectionRange(el.value.length, el.value.length);
                                })
                              }
                              placeholder="Write Markdown or $LaTeX$..."
                              value={(cur() as { text: string }).text}
                              onInput={(e) =>
                                updateNode(
                                  nodeId,
                                  { text: e.currentTarget.value },
                                  false
                                )
                              }
                              onBlur={() => setEditingNodeId(null)}
                              onKeyDown={(e) => {
                                if (
                                  e.key === "Escape" ||
                                  (e.ctrlKey && e.key === "Enter")
                                ) {
                                  e.preventDefault();
                                  setEditingNodeId(null);
                                }
                              }}
                            />
                          </Show>
                        </div>
                      </Show>

                      {/* File Node (Vault Note or PDF) */}
                      <Show when={cur().type === "file"}>
                        {(() => {
                          const fp = () => (cur() as { file: string }).file;
                          const isPdf = () => fp().toLowerCase().endsWith(".pdf");
                          const meta = () => noteTitleByPath().get(fp());
                          const preview = () => filePreviews()[fp()] ?? "";
                          return (
                            <div class="canvas-file-body">
                              <div class="canvas-file-header-row">
                                <div class="canvas-file-title">
                                  <span>
                                    {isPdf() ? (
                                      <AtenasIcon name="pdf" size={14} />
                                    ) : (
                                      <UserIcon icon={meta()?.icon} fallback="note" size={14} />
                                    )}
                                  </span>
                                  <span>
                                    {meta()?.title || fp().split("/").pop() || fp()}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  class="code-btn"
                                  title="Open full page"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isPdf()) props.onOpenPdf(fp(), false);
                                    else props.onOpenNote(fp(), false);
                                  }}
                                >
                                  ↗ Open
                                </button>
                              </div>
                              <Show
                                when={!isPdf() && preview()}
                                fallback={<div class="canvas-file-path">{fp()}</div>}
                              >
                                <div
                                  class="canvas-file-preview"
                                  onWheel={(e) => e.stopPropagation()}
                                  innerHTML={renderMathText(preview())}
                                />
                              </Show>
                            </div>
                          );
                        })()}
                      </Show>

                      {/* Link Node */}
                      <Show when={cur().type === "link"}>
                        <div class="canvas-file-body">
                          <div class="canvas-file-title">
                            <span><AtenasIcon name="link" size={14} /></span>
                            <span class="canvas-link-url">
                              {(cur() as { url: string }).url}
                            </span>
                          </div>
                          <a
                            class="code-btn"
                            href={(cur() as { url: string }).url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                          >
                            ↗ Visit Link
                          </a>
                        </div>
                      </Show>

                      {/* 4 Connection Ports */}
                      {(["top", "right", "bottom", "left"] as CanvasSide[]).map((side) => (
                        <div
                          data-port-node={nodeId}
                          data-port-side={side}
                          class={`canvas-port canvas-port-${side}`}
                          title={`Drag from ${side} to connect`}
                          onPointerDown={(e) => startPortConnect(cur(), side, e)}
                        />
                      ))}

                      {/* 8-Direction Resize Handles (edges & corners) */}
                      {(["n", "s", "e", "w", "nw", "ne", "sw", "se"] as ResizeDir[]).map(
                        (dir) => (
                          <div
                            class={`canvas-resize-edge canvas-resize-${dir}`}
                            title="Drag to resize"
                            onPointerDown={(e) => startNodeResize(cur(), dir, e)}
                          />
                        )
                      )}
                    </div>
                  )}
                </Show>
              );
            }}
          </For>

          {/* Ctrl+Drag Marquee Selection Box */}
          <Show when={marquee()}>
            {(mq) => (
              <div
                class="canvas-marquee-box"
                style={{
                  left: `${Math.min(mq().x1, mq().x2)}px`,
                  top: `${Math.min(mq().y1, mq().y2)}px`,
                  width: `${Math.abs(mq().x2 - mq().x1)}px`,
                  height: `${Math.abs(mq().y2 - mq().y1)}px`,
                }}
              />
            )}
          </Show>
        </div>
      </div>

      {/* Vault Note/PDF Picker Modal */}
      <Show when={showFilePicker()}>
        <div class="modal-backdrop" onClick={() => setShowFilePicker(false)}>
          <div class="modal-card" onClick={(e) => e.stopPropagation()}>
            <div class="modal-title">Add Note or PDF to Canvas</div>
            <input
              class="modal-input"
              type="text"
              autofocus
              placeholder="Search notes or PDFs..."
              value={fileQuery()}
              onInput={(e) => setFileQuery(e.currentTarget.value)}
            />
            <div class="cite-picker-list">
              <For each={filteredVaultFiles()}>
                {(item) => (
                  <button
                    type="button"
                    class="picker-item"
                    onClick={() => addFileNode(item.path)}
                  >
                    <span class="picker-item-icon">{item.icon}</span>
                    <span class="picker-item-label">{item.label}</span>
                  </button>
                )}
              </For>
            </div>
            <div class="modal-actions">
              <button type="button" class="btn" onClick={() => setShowFilePicker(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      </Show>

      {/* External Link Modal */}
      <Show when={showLinkModal()}>
        <div class="modal-backdrop" onClick={() => setShowLinkModal(false)}>
          <form
            class="modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              addLinkNode(linkUrlInput());
            }}
          >
            <div class="modal-title"><AtenasIcon name="link" size={15} /> Add Link Card</div>
            <input
              class="modal-input"
              type="url"
              autofocus
              placeholder="https://example.com"
              value={linkUrlInput()}
              onInput={(e) => setLinkUrlInput(e.currentTarget.value)}
            />
            <div class="modal-actions">
              <button type="button" class="btn" onClick={() => setShowLinkModal(false)}>
                Cancel
              </button>
              <button type="submit" class="btn btn-primary">
                Add Link
              </button>
            </div>
          </form>
        </div>
      </Show>

      <Show when={ctxMenu()}>
        {(m) => <ContextMenu menu={m()} onClose={() => setCtxMenu(null)} />}
      </Show>
    </div>
  );
}
