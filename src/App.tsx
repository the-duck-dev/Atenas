import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { api } from "./api";
import { AiNoteReviewModal } from "./components/AiNoteReviewModal";
import { AtenasIcon, UserIcon } from "./components/AtenasIcon";
import { CanvasView } from "./components/CanvasView";
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextMenuState,
} from "./components/ContextMenu";
import { CoverPicker } from "./components/CoverPicker";
import { FileTree } from "./components/FileTree";
import { GraphView } from "./components/GraphView";
import { HomeView } from "./components/HomeView";
import { IconPicker } from "./components/IconPicker";
import { type EditorActions, MarkdownEditor } from "./components/MarkdownEditor";
import { NewTabView } from "./components/NewTabView";
import { PdfViewerPane } from "./components/PdfViewerPane";
import { ReviewView } from "./components/ReviewView";
import { SettingsModal } from "./components/SettingsModal";
import { StopwatchWidget } from "./components/StopwatchWidget";
import { TAG_PALETTE, TagTree } from "./components/TagTree";
import { presetCssForCover } from "./covers";
import { createEmptyMarkdownTable } from "./editor/tableWidget";
import { disposeTabTerminals } from "./editor/terminalStore";
import {
  applyAppearance,
  loadUiSettings,
  matchesShortcut,
  saveUiSettings,
  type UiSettings,
} from "./uiSettings";
import type {
  CanvasTab,
  EmptyTab,
  NoteLinks,
  NoteSummary,
  NoteTab,
  PdfDeepLinkTarget,
  PdfTab,
  SearchHit,
  TagCount,
  TagGraphConfig,
  WorkspaceTab,
} from "./types";

type CreateModalState =
  | null
  | { kind: "note"; parentFolder: string }
  | { kind: "canvas"; parentFolder: string }
  | { kind: "folder"; parentFolder: string }
  | { kind: "subnote"; parentNote: NoteSummary }
  | { kind: "rename-folder"; folderPath: string; currentName: string }
  | { kind: "rename-note"; filePath: string; currentTitle: string };

type IconPickerState =
  | null
  | { kind: "note"; filePath: string; title: string; current: string | null }
  | { kind: "folder"; folderPath: string; current: string | null };

export function App() {
  const [vaultPath, setVaultPath] = createSignal<string>("");
  const [notes, setNotes] = createSignal<NoteSummary[]>([]);
  const [pdfs, setPdfs] = createSignal<string[]>([]);
  const [canvases, setCanvases] = createSignal<string[]>([]);
  const [folders, setFolders] = createSignal<string[]>([]);
  const [folderIcons, setFolderIcons] = createSignal<Record<string, string>>({});
  const [tags, setTags] = createSignal<TagCount[]>([]);
  const [tagConfig, setTagConfig] = createSignal<TagGraphConfig>({
    custom_tags: [],
    tag_colors: {},
    line_style: "solid",
    link_distance: 115,
    charge_strength: -280,
  });
  const [graphInitialTag, setGraphInitialTag] = createSignal<string | null>(null);
  const [selectedTag, setSelectedTag] = createSignal<string | null>(null);
  const [sidebarTab, setSidebarTab] = createSignal<"files" | "tags">("files");

  // Unified tabs (Notes + PDFs) with optional Split-Screen right pane
  const [tabs, setTabs] = createSignal<WorkspaceTab[]>([]);
  const [activeTabId, setActiveTabId] = createSignal<string | null>(null);
  const [splitTabId, setSplitTabId] = createSignal<string | null>(null);
  const [links, setLinks] = createSignal<NoteLinks>({ outgoing: [], backlinks: [] });

  const [sourceMode, setSourceMode] = createSignal(false);
  const [mainView, setMainView] = createSignal<"home" | "workspace" | "review" | "graph">(
    "home"
  );
  const [showSettings, setShowSettings] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal("");
  const [searchHits, setSearchHits] = createSignal<SearchHit[]>([]);
  const [statusMsg, setStatusMsg] = createSignal("Ready");

  const [createModal, setCreateModal] = createSignal<CreateModalState>(null);
  const [createInput, setCreateInput] = createSignal("");
  const [iconPicker, setIconPicker] = createSignal<IconPickerState>(null);
  const [coverPicker, setCoverPicker] = createSignal<{
    noteId: string;
    filePath: string;
    current: string | null;
  } | null>(null);
  const [coverUrls, setCoverUrls] = createSignal<Record<string, string>>({});
  const [addingTag, setAddingTag] = createSignal(false);
  const [newTagInput, setNewTagInput] = createSignal("");
  const [tagHighlightIdx, setTagHighlightIdx] = createSignal(0);
  const [parentPickerOpen, setParentPickerOpen] = createSignal(false);
  const [parentSearchQuery, setParentSearchQuery] = createSignal("");
  const [parentHighlightIdx, setParentHighlightIdx] = createSignal(0);
  const [citeModal, setCiteModal] = createSignal<{
    tab: NoteTab;
    fragment: string;
    selectedTitles: string[];
    query: string;
    align: "inline" | "left" | "center" | "right";
  } | null>(null);
  const [imageUrlModal, setImageUrlModal] = createSignal<{
    tab: NoteTab;
    url: string;
    alt: string;
  } | null>(null);
  const [tableModal, setTableModal] = createSignal<{
    tab: NoteTab;
    cols: number;
    rows: number;
    hoverCols: number;
    hoverRows: number;
  } | null>(null);
  const [aiReviewModal, setAiReviewModal] = createSignal<{
    tab: NoteTab;
    excerpt: string;
    initialTab: "activate" | "agents" | "hidden";
  } | null>(null);
  const [mirrorModal, setMirrorModal] = createSignal<
    | {
        kind: "note";
        sourcePath: string;
        title: string;
        targetFolder: string;
        newTitle: string;
      }
    | {
        kind: "folder";
        sourceFolder: string;
        targetFolder: string;
      }
    | null
  >(null);
  const [tagColorModal, setTagColorModal] = createSignal<{
    tagPath: string;
    color: string;
  } | null>(null);
  const [uiSettings, setUiSettings] = createSignal<UiSettings>(loadUiSettings());
  const [contextMenu, setContextMenu] = createSignal<ContextMenuState | null>(null);
  const [leftSidebarOpen, setLeftSidebarOpen] = createSignal(true);
  const [rightSidebarOpen, setRightSidebarOpen] = createSignal(false);
  const [leftSidebarWidth, setLeftSidebarWidth] = createSignal(264);
  const [splitRatio, setSplitRatio] = createSignal(0.5);
  let splitWorkspaceEl: HTMLDivElement | undefined;
  const [tabDrag, setTabDrag] = createSignal<{
    tabId: string;
    title: string;
    icon: string;
    canDetach: boolean;
    x: number;
    y: number;
    outsideBar: boolean;
  } | null>(null);

  let searchInputEl: HTMLInputElement | undefined;
  let topbarTabsEl: HTMLDivElement | undefined;
  let suppressNextTabClick = false;
  let emptyTabSeq = 0;

  // Reset any PDF tab to page 1 when leaving it so returning/reopening starts at page 1
  const resetPdfTabsOnLeave = (leavingTabId: string | null) => {
    if (!leavingTabId || leavingTabId === splitTabId()) return;
    setTabs((prev) =>
      prev.map((t) =>
        t.id === leavingTabId && t.kind === "pdf"
          ? { ...t, page: 1, highlightRect: undefined }
          : t
      )
    );
  };

  const selectTab = (tabId: string) => {
    const prevId = activeTabId();
    if (splitTabId() === tabId) {
      setSplitTabId(prevId && prevId !== tabId ? prevId : null);
    }
    if (prevId && prevId !== tabId && prevId !== splitTabId()) {
      resetPdfTabsOnLeave(prevId);
    }
    setMainView("workspace");
    setActiveTabId(tabId);
    const target = tabs().find((t) => t.id === tabId);
    if (target?.kind === "note") {
      void api.getNoteLinks(target.note_id).then(setLinks);
    }
  };

  const switchMainView = (next: "home" | "workspace" | "review" | "graph") => {
    if (mainView() === "workspace" && next !== "workspace") {
      resetPdfTabsOnLeave(activeTabId());
    }
    setMainView(next);
  };

  const updateUiSettings = (next: UiSettings) => {
    setUiSettings(next);
    saveUiSettings(next);
  };

  const openContextMenu = (e: MouseEvent, entries: ContextMenuEntry[]) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, entries });
  };

  const saveTimers = new Map<string, number>();
  const editorActionsMap = new Map<string, EditorActions>();
  const normPath = (p: string) => p.replace(/\\/g, "/").replace(/^\/+/, "");

  const activeTab = () => tabs().find((t) => t.id === activeTabId()) ?? null;
  const splitTab = () => tabs().find((t) => t.id === splitTabId()) ?? null;

  // Companion note tab for inserting PDF clips/OCR when a PDF is open alongside a note
  const companionNoteTab = createMemo<NoteTab | null>(() => {
    const a = activeTab();
    if (a?.kind === "note") return a;
    const s = splitTab();
    if (s?.kind === "note") return s;
    const anyNote = tabs().find((t): t is NoteTab => t.kind === "note");
    return anyNote ?? null;
  });

  const vaultName = createMemo(() => {
    const parts = vaultPath().replace(/\\/g, "/").split("/").filter(Boolean);
    return parts[parts.length - 1] || "Atenas";
  });

  const noteById = createMemo(() => {
    const map = new Map<string, NoteSummary>();
    for (const n of notes()) map.set(n.note_id, n);
    return map;
  });

  const getBreadcrumbs = (tab: NoteTab) => {
    const chain: NoteSummary[] = [];
    let parentId = tab.parent_note_id;
    const guard = new Set<string>([tab.note_id]);
    while (parentId && !guard.has(parentId)) {
      guard.add(parentId);
      const p = noteById().get(parentId);
      if (!p) break;
      chain.unshift(p);
      parentId = p.parent_note_id;
    }
    return chain;
  };

  const getSubnotes = (noteId: string) =>
    notes().filter((n) => n.parent_note_id === noteId);

  async function refreshSidebar() {
    const [noteList, pdfList, canvasList, folderList, fIcons, tagList, tCfg] =
      await Promise.all([
        api.listNotes(selectedTag()),
        api.listPdfs(),
        api.listCanvases(),
        api.listFolders(),
        api.getFolderIcons(),
        api.listTags(),
        api.getTagGraphConfig(),
      ]);
    setNotes(noteList);
    setPdfs(pdfList);
    setCanvases(canvasList);
    setFolders(folderList);
    setFolderIcons(fIcons);
    setTags(tagList);
    setTagConfig(tCfg);
    const cur = activeTab();
    if (cur?.kind === "note") {
      setLinks(await api.getNoteLinks(cur.note_id));
    }
  }

  async function loadVault(path: string) {
    setStatusMsg("Indexing...");
    const res = await api.openVault(path);
    setVaultPath(res.vault_path);
    await refreshSidebar();
    setStatusMsg(`${res.indexed_count} pages`);
  }

  function resolveCoverUrlIfAsset(noteId: string, cover: string | null) {
    if (cover && cover.startsWith("asset:")) {
      void api.resolveAuxAssetUrl(noteId, cover.slice(6)).then((url) => {
        setCoverUrls((prev) => ({ ...prev, [noteId]: url }));
      });
    }
  }

  function openEmptyTab() {
    resetPdfTabsOnLeave(activeTabId());
    const id = `empty:${++emptyTabSeq}`;
    const newTab: EmptyTab = {
      kind: "empty",
      id,
      title: "New Tab",
    };
    setTabs((prev) => [...prev, newTab]);
    setMainView("workspace");
    setActiveTabId(id);
  }

  async function openNote(
    filePath: string,
    replaceTabId?: string,
    newTab = false,
    focusTab = true
  ): Promise<string | null> {
    const cleanPath = normPath(filePath);
    const cleanLower = cleanPath.toLowerCase();
    const rawReplaceId =
      replaceTabId ?? (!newTab ? activeTab()?.id ?? undefined : undefined);
    const effectiveReplaceId =
      rawReplaceId && rawReplaceId === splitTabId() && !replaceTabId
        ? tabs().find((t) => t.id !== splitTabId())?.id
        : rawReplaceId;

    const existing = tabs().find(
      (t): t is NoteTab =>
        t.kind === "note" && normPath(t.file_path).toLowerCase() === cleanLower
    );
    if (existing) {
      if (effectiveReplaceId && effectiveReplaceId !== existing.id && replaceTabId) {
        setTabs((prev) => prev.filter((t) => t.id !== effectiveReplaceId));
      }
      if (focusTab) selectTab(existing.id);
      return existing.id;
    }

    const id = `note:${cleanPath}`;
    if (focusTab && activeTabId() !== id) {
      resetPdfTabsOnLeave(activeTabId());
    }
    setMainView("workspace");
    const doc = await api.readNote(cleanPath);
    // Double-check by note_id in case same note was opened under another path casing
    const existingById = tabs().find(
      (t): t is NoteTab => t.kind === "note" && t.note_id === doc.note_id
    );
    if (existingById) {
      if (effectiveReplaceId && effectiveReplaceId !== existingById.id && replaceTabId) {
        setTabs((prev) => prev.filter((t) => t.id !== effectiveReplaceId));
      }
      if (focusTab) selectTab(existingById.id);
      return existingById.id;
    }

    // Prevent two synchronized mirror notes from being open simultaneously
    const conflictingSyncTab = doc.sync_group
      ? tabs().find(
          (t): t is NoteTab =>
            t.kind === "note" &&
            t.sync_group === doc.sync_group &&
            t.note_id !== doc.note_id
        )
      : undefined;

    resolveCoverUrlIfAsset(doc.note_id, doc.cover);
    const nextTab: NoteTab = {
      kind: "note",
      id: `note:${normPath(doc.file_path)}`,
      note_id: doc.note_id,
      parent_note_id: doc.parent_note_id,
      icon: doc.icon,
      cover: doc.cover,
      file_path: normPath(doc.file_path),
      title: doc.title,
      tags: doc.tags,
      sync_group: doc.sync_group,
      sync_primary: doc.sync_primary,
      content: doc.content,
      dirty: false,
    };

    const targetReplaceId = conflictingSyncTab?.id ?? effectiveReplaceId;
    if (targetReplaceId) {
      setTabs((prev) => {
        const filtered = conflictingSyncTab
          ? prev.filter(
              (t) => t.id !== conflictingSyncTab.id || t.id === targetReplaceId
            )
          : prev;
        const hasTarget = filtered.some((t) => t.id === targetReplaceId);
        return hasTarget
          ? filtered.map((t) => (t.id === targetReplaceId ? nextTab : t))
          : [...filtered, nextTab];
      });
    } else {
      setTabs((prev) => [...prev, nextTab]);
    }
    if (conflictingSyncTab) {
      setStatusMsg(
        `Replaced open mirror "${conflictingSyncTab.title}" (synchronized pages cannot be open simultaneously)`
      );
    }
    if (focusTab) {
      setActiveTabId(nextTab.id);
      setLinks(await api.getNoteLinks(doc.note_id));
    }
    return nextTab.id;
  }

  function openPdfTab(
    target: PdfDeepLinkTarget,
    replaceTabId?: string,
    newTab = false,
    focusTab = true
  ): string {
    const id = `pdf:${target.filePath}`;
    const effectiveReplaceId =
      replaceTabId ?? (!newTab ? activeTab()?.id ?? undefined : undefined);
    setMainView("workspace");
    // Reopening a PDF resets to page 1 unless explicitly navigating via a deep link (#p=N)
    const nextPage = target.resetToFirstPage ? 1 : target.page || 1;
    const existing = tabs().find((t) => t.id === id);
    if (existing && existing.kind === "pdf") {
      setTabs((prev) =>
        prev
          .filter(
            (t) =>
              !(
                replaceTabId &&
                replaceTabId !== id &&
                t.id === replaceTabId
              )
          )
          .map((t) =>
            t.id === id && t.kind === "pdf"
              ? {
                  ...t,
                  page: nextPage,
                  highlightRect: target.highlightRect,
                }
              : t
          )
      );
      if (focusTab && splitTabId() !== id) {
        setActiveTabId(id);
      }
      return id;
    }

    const title = target.filePath.split("/").pop() || target.filePath;
    const createdTab: PdfTab = {
      kind: "pdf",
      id,
      file_path: target.filePath,
      title,
      page: nextPage,
      highlightRect: target.highlightRect,
    };
    if (effectiveReplaceId) {
      setTabs((prev) =>
        prev.some((t) => t.id === effectiveReplaceId)
          ? prev.map((t) => (t.id === effectiveReplaceId ? createdTab : t))
          : [...prev, createdTab]
      );
    } else {
      setTabs((prev) => [...prev, createdTab]);
    }
    if (focusTab) {
      setActiveTabId(id);
    }
    return id;
  }

  async function openNoteInSplit(filePath: string) {
    const prevActive = activeTabId();
    const openedId = await openNote(filePath, undefined, true, false);
    if (!openedId) return;
    setMainView("workspace");
    setSplitTabId(openedId);
    if (!prevActive || prevActive === openedId) {
      const other = tabs().find((t) => t.id !== openedId);
      if (other) setActiveTabId(other.id);
      else if (!prevActive) setActiveTabId(openedId);
    } else {
      setActiveTabId(prevActive);
    }
  }

  function openPdfInSplit(target: PdfDeepLinkTarget) {
    const prevActive = activeTabId();
    const openedId = openPdfTab(target, undefined, true, false);
    setMainView("workspace");
    setSplitTabId(openedId);
    if (!prevActive || prevActive === openedId) {
      const other = tabs().find((t) => t.id !== openedId);
      if (other) setActiveTabId(other.id);
      else if (!prevActive) setActiveTabId(openedId);
    } else {
      setActiveTabId(prevActive);
    }
  }

  async function openCanvas(
    filePath: string,
    replaceTabId?: string,
    newTab = false,
    focusTab = true
  ): Promise<string> {
    const cleanPath = normPath(filePath);
    const id = `canvas:${cleanPath}`;
    const rawReplaceId =
      replaceTabId ?? (!newTab ? activeTab()?.id ?? undefined : undefined);
    const effectiveReplaceId =
      rawReplaceId && rawReplaceId === splitTabId() && !replaceTabId
        ? tabs().find((t) => t.id !== splitTabId())?.id
        : rawReplaceId;

    setMainView("workspace");
    const existing = tabs().find((t) => t.id === id);
    if (existing && existing.kind === "canvas") {
      if (focusTab && splitTabId() !== id) {
        selectTab(id);
      }
      return id;
    }

    const content = await api.readCanvas(cleanPath);
    const rawName = cleanPath.split("/").pop() || cleanPath;
    const title = rawName.replace(/\.canvas$/i, "");
    const createdTab: CanvasTab = {
      kind: "canvas",
      id,
      file_path: cleanPath,
      title,
      content,
      dirty: false,
    };
    if (effectiveReplaceId) {
      setTabs((prev) =>
        prev.some((t) => t.id === effectiveReplaceId)
          ? prev.map((t) => (t.id === effectiveReplaceId ? createdTab : t))
          : [...prev, createdTab]
      );
    } else {
      setTabs((prev) => [...prev, createdTab]);
    }
    if (focusTab) {
      setActiveTabId(id);
    }
    return id;
  }

  async function openCanvasInSplit(filePath: string) {
    const prevActive = activeTabId();
    const openedId = await openCanvas(filePath, undefined, true, false);
    setMainView("workspace");
    setSplitTabId(openedId);
    if (!prevActive || prevActive === openedId) {
      const other = tabs().find((t) => t.id !== openedId);
      if (other) setActiveTabId(other.id);
      else if (!prevActive) setActiveTabId(openedId);
    } else {
      setActiveTabId(prevActive);
    }
  }

  function handleCanvasChange(filePath: string, nextJson: string) {
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === "canvas" && t.file_path === filePath
          ? { ...t, content: nextJson, dirty: true }
          : t
      )
    );
    setStatusMsg("Editing canvas...");
    const key = `canvas:${filePath}`;
    const prevTimer = saveTimers.get(key);
    if (prevTimer) window.clearTimeout(prevTimer);
    const nextTimer = window.setTimeout(async () => {
      try {
        await api.saveCanvas(filePath, nextJson);
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === "canvas" && t.file_path === filePath
              ? { ...t, dirty: false }
              : t
          )
        );
        setStatusMsg("Saved canvas");
      } catch (err) {
        setStatusMsg(`Canvas save error: ${String(err)}`);
      }
    }, 300);
    saveTimers.set(key, nextTimer);
  }

  async function handleDeleteCanvas(filePath: string) {
    try {
      await api.deleteCanvas(filePath);
      closeTab(`canvas:${normPath(filePath)}`);
      await refreshSidebar();
      setStatusMsg(`Moved ${filePath} to .trash`);
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  function openCanvasItemMenu(canvasPath: string, e: MouseEvent, tabId?: string) {
    const title = (canvasPath.split("/").pop() || canvasPath).replace(/\.canvas$/i, "");
    const entries: ContextMenuEntry[] = [
      { kind: "header", label: title },
      {
        kind: "item",
        label: "Open Canvas",
        icon: <AtenasIcon name="canvas" size={14} />,
        onSelect: () => void openCanvas(canvasPath, undefined, false),
      },
      {
        kind: "item",
        label: "Open in New Tab",
        icon: "⧉",
        onSelect: () => void openCanvas(canvasPath, undefined, true),
      },
      {
        kind: "item",
        label: "Open in Split-Screen",
        icon: "◫",
        onSelect: () => void openCanvasInSplit(canvasPath),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "Move to Trash",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => void handleDeleteCanvas(canvasPath),
      },
    ];
    if (tabId) {
      entries.push(
        { kind: "divider" },
        {
          kind: "item",
          label: "Close Tab",
          icon: "×",
          shortcut: uiSettings().shortcuts.closeTab,
          onSelect: () => closeTab(tabId),
        }
      );
    }
    openContextMenu(e, entries);
  }

  function startLeftSidebarResize(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftSidebarWidth();
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(180, Math.min(480, startW + (ev.clientX - startX)));
      setLeftSidebarWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function startSplitResize(e: PointerEvent) {
    if (e.button !== 0 || !splitWorkspaceEl) return;
    e.preventDefault();
    const rect = splitWorkspaceEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    const onMove = (ev: PointerEvent) => {
      const ratio = (ev.clientX - rect.left) / rect.width;
      setSplitRatio(Math.max(0.2, Math.min(0.8, ratio)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  async function openLinkTarget(target: string) {
    // Support direct [[book.pdf#p=215]] links from notes
    if (/\.pdf(#|$)/i.test(target.trim())) {
      const [pathPart, hashPart] = target.trim().split("#");
      const pMatch = hashPart?.match(/p=(\d+)/i);
      const page = pMatch ? Math.max(1, Number(pMatch[1])) : 1;
      openPdfTab({ filePath: pathPart.trim(), page });
      return;
    }

    const lower = target.trim().toLowerCase();
    const match = notes().find(
      (n) =>
        n.title.toLowerCase() === lower ||
        n.file_path.toLowerCase() === lower ||
        n.file_path.toLowerCase() === `${lower}.md` ||
        n.file_path.toLowerCase().endsWith(`/${lower}.md`)
    );
    if (match) {
      await openNote(match.file_path);
      return;
    }
    const slug = target
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const rel = `00-Inbox/${slug || "untitled"}.md`;
    const created = await api.createNote(rel, target.trim());
    await refreshSidebar();
    await openNote(created.file_path);
  }

  function toggleSplitTab(tabId: string, e?: MouseEvent) {
    e?.stopPropagation();
    const target = tabs().find((t) => t.id === tabId);
    if (!target || target.kind === "empty") return;
    setMainView("workspace");
    if (splitTabId() === tabId) {
      setSplitTabId(null);
      return;
    }
    setSplitTabId(tabId);
    // If splitting the currently active tab, keep another tab in the left pane if available
    if (activeTabId() === tabId) {
      const other = tabs().find((t) => t.id !== tabId);
      if (other) setActiveTabId(other.id);
    }
  }

  async function handleDetachTab(tab: WorkspaceTab, e?: MouseEvent) {
    e?.stopPropagation();
    if (tab.kind === "empty") return;
    await api.detachTabWindow(
      tab.kind,
      tab.file_path,
      tab.title,
      tab.kind === "pdf" ? tab.page : undefined
    );
    // Remove the detached tab from the main window (browser-like tear-off)
    closeTab(tab.id);
  }

  function startTabPointerDrag(tab: WorkspaceTab, e: PointerEvent) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".tab-actions")) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    const icon =
      tab.kind === "pdf"
        ? "📑"
        : tab.kind === "canvas"
          ? "🗺️"
          : tab.kind === "empty"
            ? "＋"
            : tab.icon || "📄";

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < 6) return;
      dragging = true;
      suppressNextTabClick = true;

      let outsideBar = false;
      if (topbarTabsEl) {
        const rect = topbarTabsEl.getBoundingClientRect();
        outsideBar =
          ev.clientY > rect.bottom + 46 ||
          ev.clientY < rect.top - 40 ||
          ev.clientX < rect.left - 60 ||
          ev.clientX > rect.right + 60;

        // Reorder tabs live while dragging within the tab bar
        if (!outsideBar) {
          const tabNodes = Array.from(
            topbarTabsEl.querySelectorAll<HTMLElement>(".tab-item[data-tab-id]")
          );
          let targetIdx = -1;
          for (let i = 0; i < tabNodes.length; i++) {
            const r = tabNodes[i].getBoundingClientRect();
            const mid = r.left + r.width / 2;
            if (ev.clientX < mid) {
              targetIdx = i;
              break;
            }
          }
          setTabs((prev) => {
            const fromIdx = prev.findIndex((t) => t.id === tab.id);
            if (fromIdx < 0) return prev;
            const toIdx = targetIdx === -1 ? prev.length - 1 : targetIdx;
            const clampedTo = Math.max(0, Math.min(prev.length - 1, toIdx));
            if (fromIdx === clampedTo) return prev;
            const copy = [...prev];
            const [moved] = copy.splice(fromIdx, 1);
            copy.splice(clampedTo, 0, moved);
            return copy;
          });
        }
      }

      setTabDrag({
        tabId: tab.id,
        title: tab.title,
        icon,
        canDetach: tab.kind !== "empty",
        x: ev.clientX,
        y: ev.clientY,
        outsideBar,
      });
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const curDrag = tabDrag();
      setTabDrag(null);
      if (dragging) {
        window.setTimeout(() => {
          suppressNextTabClick = false;
        }, 60);
      }
      if (curDrag && curDrag.outsideBar && curDrag.canDetach) {
        const liveTab = tabs().find((t) => t.id === curDrag.tabId);
        if (liveTab) {
          void handleDetachTab(liveTab);
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function closeTab(tabId: string, e?: MouseEvent) {
    e?.stopPropagation();
    const closing = tabs().find((t) => t.id === tabId);
    if (closing?.kind === "note") {
      const pending = saveTimers.get(closing.file_path);
      if (pending) {
        window.clearTimeout(pending);
        saveTimers.delete(closing.file_path);
        void api.saveNote(closing.file_path, closing.content);
      }
      disposeTabTerminals(closing.file_path);
      void api.stopTabProcesses(closing.file_path);
    } else if (closing?.kind === "canvas") {
      const key = `canvas:${closing.file_path}`;
      const pending = saveTimers.get(key);
      if (pending) {
        window.clearTimeout(pending);
        saveTimers.delete(key);
        void api.saveCanvas(closing.file_path, closing.content);
      }
    }
    const nextTabs = tabs().filter((t) => t.id !== tabId);
    setTabs(nextTabs);
    if (splitTabId() === tabId) {
      setSplitTabId(null);
    }
    if (activeTabId() === tabId) {
      const fallback =
        nextTabs.find((t) => t.id !== splitTabId())?.id ?? nextTabs[0]?.id ?? null;
      setActiveTabId(fallback);
      if (!fallback) setMainView("home");
    }
  }

  async function handleDeleteNote(filePath: string) {
    await api.deleteNote(filePath);
    const tabId = `note:${filePath}`;
    if (tabs().some((t) => t.id === tabId)) {
      closeTab(tabId);
    }
    await refreshSidebar();
    setStatusMsg("Moved to trash");
  }

  function focusTabAtIndex(idx: number) {
    const list = tabs();
    if (list.length === 0) return;
    const target = list[idx];
    if (!target) return;
    selectTab(target.id);
  }

  function openExplorerBgMenu(e: MouseEvent) {
    openContextMenu(e, [
      {
        kind: "submenu",
        label: "Create...",
        icon: <AtenasIcon name="plus" size={14} />,
        children: [
          {
            kind: "item",
            label: "New Page",
            icon: <AtenasIcon name="note" size={14} />,
            shortcut: uiSettings().shortcuts.newNote,
            onSelect: () => {
              setCreateInput("");
              setCreateModal({ kind: "note", parentFolder: "" });
            },
          },
          {
            kind: "item",
            label: "New Folder",
            icon: <AtenasIcon name="folder" size={14} />,
            onSelect: () => {
              setCreateInput("");
              setCreateModal({ kind: "folder", parentFolder: "" });
            },
          },
          {
            kind: "item",
            label: "New Empty Tab",
            icon: <AtenasIcon name="cards" size={14} />,
            shortcut: uiSettings().shortcuts.newTab,
            onSelect: () => openEmptyTab(),
          },
          {
            kind: "item",
            label: "New Tag",
            icon: <AtenasIcon name="tag" size={14} />,
            onSelect: () => setSidebarTab("tags"),
          },
        ],
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "Open Home",
        icon: <AtenasIcon name="home" size={14} />,
        onSelect: () => setMainView("home"),
      },
      {
        kind: "item",
        label: "Open Knowledge Graph",
        icon: <AtenasIcon name="graph" size={14} />,
        onSelect: () => setMainView("graph"),
      },
      {
        kind: "item",
        label: "Rebuild Vault Index",
        icon: "↻",
        onSelect: async () => {
          const count = await api.rebuildIndex();
          await refreshSidebar();
          setStatusMsg(`Rebuilt (${count})`);
        },
      },
    ]);
  }

  async function handleOpenFolderBase(folderPath: string, newTab = false) {
    try {
      const basePath = await api.openFolderBaseNote(folderPath);
      await refreshSidebar();
      await openNote(basePath, undefined, newTab);
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  async function handleMoveVaultItem(
    sourcePath: string,
    isFolder: boolean,
    targetFolder: string
  ) {
    try {
      const newPath = await api.moveVaultItem(sourcePath, isFolder, targetFolder);
      // Update any open tabs whose file_path moved
      setTabs((prev) =>
        prev.map((t) => {
          if (t.kind === "empty") return t;
          const p = normPath(t.file_path);
          if (!isFolder && p === normPath(sourcePath)) {
            const nextId = `${t.kind}:${newPath}`;
            if (activeTabId() === t.id) setActiveTabId(nextId);
            if (splitTabId() === t.id) setSplitTabId(nextId);
            return { ...t, id: nextId, file_path: newPath };
          }
          if (isFolder && p.startsWith(`${normPath(sourcePath)}/`)) {
            const rel = p.slice(normPath(sourcePath).length);
            const movedPath = newPath ? `${newPath}${rel}` : rel.replace(/^\//, "");
            const nextId = `${t.kind}:${movedPath}`;
            if (activeTabId() === t.id) setActiveTabId(nextId);
            if (splitTabId() === t.id) setSplitTabId(nextId);
            return { ...t, id: nextId, file_path: movedPath };
          }
          return t;
        })
      );
      await refreshSidebar();
      setStatusMsg(
        `Moved ${isFolder ? "folder" : "item"} to ${targetFolder || "vault root"}`
      );
    } catch (err) {
      setStatusMsg(`Move failed: ${String(err)}`);
    }
  }

  async function handleSetSyncPrimary(tab: NoteTab) {
    try {
      await api.setSyncPrimary(tab.file_path);
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "note" && t.file_path === tab.file_path
            ? { ...t, sync_primary: true }
            : t
        )
      );
      await refreshSidebar();
      setStatusMsg(`Set "${tab.title}" as primary graph node`);
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  async function submitMirrorModal(e: Event) {
    e.preventDefault();
    const m = mirrorModal();
    if (!m) return;
    try {
      if (m.kind === "note") {
        const created = await api.createMirrorNote(
          m.sourcePath,
          m.targetFolder.trim(),
          m.newTitle.trim() || null
        );
        await refreshSidebar();
        setMirrorModal(null);
        setStatusMsg(`Created synchronized mirror "${created.title}"`);
      } else {
        const createdFolder = await api.createMirrorFolder(
          m.sourceFolder,
          m.targetFolder.trim()
        );
        await refreshSidebar();
        setMirrorModal(null);
        setStatusMsg(`Created synchronized mirror folder "${createdFolder}"`);
      }
    } catch (err) {
      setStatusMsg(`Mirror failed: ${String(err)}`);
    }
  }

  async function handleDeleteFolder(folderPath: string) {
    try {
      await api.deleteFolder(folderPath);
      const prefix = `${folderPath}/`;
      const toClose = tabs()
        .filter((t) => t.kind !== "empty" && t.file_path.startsWith(prefix))
        .map((t) => t.id);
      for (const id of toClose) closeTab(id);
      await refreshSidebar();
      setStatusMsg(`Deleted folder ${folderPath}`);
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  function openFolderMenu(folderPath: string, e: MouseEvent) {
    const folderName = folderPath.split("/").pop() || folderPath;
    openContextMenu(e, [
      { kind: "header", label: folderPath },
      {
        kind: "item",
        label: "Open Base Note",
        icon: <AtenasIcon name="note" size={14} />,
        onSelect: () => void handleOpenFolderBase(folderPath, false),
      },
      {
        kind: "item",
        label: "Open Base Note in New Tab",
        icon: "⧉",
        onSelect: () => void handleOpenFolderBase(folderPath, true),
      },
      {
        kind: "submenu",
        label: "Create...",
        icon: <AtenasIcon name="plus" size={14} />,
        children: [
          {
            kind: "item",
            label: "New Page here",
            icon: <AtenasIcon name="note" size={14} />,
            onSelect: () => {
              setCreateInput("");
              setCreateModal({ kind: "note", parentFolder: folderPath });
            },
          },
          {
            kind: "item",
            label: "New Canvas here",
            icon: <AtenasIcon name="canvas" size={14} />,
            onSelect: () => {
              setCreateInput("");
              setCreateModal({ kind: "canvas", parentFolder: folderPath });
            },
          },
          {
            kind: "item",
            label: "New Subfolder",
            icon: <AtenasIcon name="folder" size={14} />,
            onSelect: () => {
              setCreateInput("");
              setCreateModal({ kind: "folder", parentFolder: folderPath });
            },
          },
        ],
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "Rename Folder",
        icon: <AtenasIcon name="edit" size={14} />,
        onSelect: () => {
          setCreateInput(folderName);
          setCreateModal({
            kind: "rename-folder",
            folderPath,
            currentName: folderName,
          });
        },
      },
      {
        kind: "item",
        label: "Change Folder Icon",
        icon: <AtenasIcon name="ai" size={14} />,
        onSelect: () =>
          setIconPicker({
            kind: "folder",
            folderPath,
            current: folderIcons()[folderPath] ?? null,
          }),
      },
      {
        kind: "item",
        label: "Mirror Folder (Sync)...",
        icon: <AtenasIcon name="sync" size={14} />,
        onSelect: () =>
          setMirrorModal({
            kind: "folder",
            sourceFolder: folderPath,
            targetFolder: "",
          }),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "Delete Folder",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => void handleDeleteFolder(folderPath),
      },
    ]);
  }

  async function saveTagColor(tagPath: string, hex: string) {
    const nextCfg: TagGraphConfig = {
      ...tagConfig(),
      tag_colors: {
        ...tagConfig().tag_colors,
        [tagPath]: hex,
      },
    };
    const saved = await api.saveTagGraphConfig(nextCfg);
    setTagConfig(saved);
    setStatusMsg(`Updated #${tagPath} color`);
  }

  async function handleDeleteTag(tagPath: string) {
    try {
      const updated = await api.deleteTag(tagPath);
      setTagConfig(updated);
      if (selectedTag() === tagPath || selectedTag()?.startsWith(`${tagPath}/`)) {
        setSelectedTag(null);
      }
      await refreshSidebar();
      setStatusMsg(`Deleted tag #${tagPath}`);
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  function openTagMenu(tagPath: string, currentColor: string, e: MouseEvent) {
    const colorNames: Record<string, string> = {
      "#e08a5e": "Terracotta",
      "#7bc4a4": "Botanical Sage",
      "#b39ddb": "Dusk Lavender",
      "#f2b880": "Warm Amber",
      "#e57373": "Coral Rose",
      "#64b5f6": "Soft Sky",
      "#4db6ac": "Deep Teal",
      "#f06292": "Berry",
    };
    const colorEntries: ContextMenuEntry[] = [
      ...TAG_PALETTE.map((hex) => ({
        kind: "item" as const,
        label: colorNames[hex] || hex,
        swatchColor: hex,
        onSelect: () => void saveTagColor(tagPath, hex),
      })),
      { kind: "divider" },
      {
        kind: "item",
        label: "Custom Color...",
        icon: <AtenasIcon name="palette" size={14} />,
        onSelect: () => setTagColorModal({ tagPath, color: currentColor }),
      },
    ];
    openContextMenu(e, [
      { kind: "header", label: `#${tagPath}` },
      {
        kind: "submenu",
        label: "Change Tag Color",
        icon: <AtenasIcon name="palette" size={14} />,
        children: colorEntries,
      },
      {
        kind: "item",
        label: "Filter by Tag",
        icon: <AtenasIcon name="search" size={14} />,
        onSelect: async () => {
          setSelectedTag(tagPath);
          setSidebarTab("files");
          await refreshSidebar();
        },
      },
      {
        kind: "item",
        label: "Open in Graph",
        icon: <AtenasIcon name="graph" size={14} />,
        onSelect: () => {
          setGraphInitialTag(tagPath);
          setMainView("graph");
        },
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "Delete Tag",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => void handleDeleteTag(tagPath),
      },
    ]);
  }

  function openNoteItemMenu(note: NoteSummary, e: MouseEvent, tabId?: string) {
    const entries: ContextMenuEntry[] = [
      { kind: "header", label: `${note.icon || "📄"} ${note.title}` },
      {
        kind: "item",
        label: "Open Page",
        icon: "↗",
        onSelect: () => void openNote(note.file_path),
      },
      {
        kind: "item",
        label: "Open in New Tab",
        icon: "⧉",
        onSelect: () => void openNote(note.file_path, undefined, true),
      },
      {
        kind: "item",
        label: "Open in Split-Screen",
        icon: "◫",
        onSelect: () => void openNoteInSplit(note.file_path),
      },
      {
        kind: "item",
        label: "Detach to Window",
        icon: <AtenasIcon name="detach" size={14} />,
        onSelect: () => void api.detachTabWindow("note", note.file_path, note.title),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "New Sub-note",
        icon: "↳",
        onSelect: () => {
          setCreateInput("");
          setCreateModal({ kind: "subnote", parentNote: note });
        },
      },
      {
        kind: "item",
        label: "Rename Note",
        icon: <AtenasIcon name="edit" size={14} />,
        onSelect: () => {
          setCreateInput(note.title);
          setCreateModal({
            kind: "rename-note",
            filePath: note.file_path,
            currentTitle: note.title,
          });
        },
      },
      {
        kind: "item",
        label: "Change Icon",
        icon: <AtenasIcon name="ai" size={14} />,
        onSelect: () =>
          setIconPicker({
            kind: "note",
            filePath: note.file_path,
            title: note.title,
            current: note.icon,
          }),
      },
      {
        kind: "item",
        label: "Change Cover",
        icon: <AtenasIcon name="image" size={14} />,
        onSelect: () =>
          setCoverPicker({
            noteId: note.note_id,
            filePath: note.file_path,
            current: note.cover,
          }),
      },
      {
        kind: "item",
        label: "Mirror Note (Sync)...",
        icon: "⇄",
        onSelect: () =>
          setMirrorModal({
            kind: "note",
            sourcePath: note.file_path,
            title: note.title,
            targetFolder: "",
            newTitle: note.title,
          }),
      },
      ...(note.sync_group && !note.sync_primary
        ? [
            {
              kind: "item" as const,
              label: "Set as Primary (Graph)",
              icon: "★",
              onSelect: () =>
                void api.setSyncPrimary(note.file_path).then(() => refreshSidebar()),
            },
          ]
        : []),
    ];
    if (tabId) {
      entries.push(
        { kind: "divider" },
        {
          kind: "item",
          label: "Close Tab",
          icon: "×",
          shortcut: uiSettings().shortcuts.closeTab,
          onSelect: () => closeTab(tabId),
        },
        {
          kind: "item",
          label: "Close Other Tabs",
          icon: "⊟",
          onSelect: () => {
            for (const t of tabs()) {
              if (t.id !== tabId) closeTab(t.id);
            }
          },
        }
      );
    }
    entries.push(
      { kind: "divider" },
      {
        kind: "item",
        label: "Move to Trash",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => void handleDeleteNote(note.file_path),
      }
    );
    openContextMenu(e, entries);
  }

  function openPdfItemMenu(pdfPath: string, e: MouseEvent, tabId?: string) {
    const title = pdfPath.split("/").pop() || pdfPath;
    const entries: ContextMenuEntry[] = [
      { kind: "header", label: title },
      {
        kind: "item",
        label: "Open PDF",
        icon: <AtenasIcon name="pdf" size={14} />,
        onSelect: () => openPdfTab({ filePath: pdfPath, page: 1, resetToFirstPage: true }),
      },
      {
        kind: "item",
        label: "Open in New Tab",
        icon: "⧉",
        onSelect: () =>
          openPdfTab({ filePath: pdfPath, page: 1, resetToFirstPage: true }, undefined, true),
      },
      {
        kind: "item",
        label: "Open in Split-Screen",
        icon: "◫",
        onSelect: () =>
          openPdfInSplit({ filePath: pdfPath, page: 1, resetToFirstPage: true }),
      },
      {
        kind: "item",
        label: "Detach to Window",
        icon: <AtenasIcon name="detach" size={14} />,
        onSelect: () => void api.detachTabWindow("pdf", pdfPath, title, 1),
      },
    ];
    if (tabId) {
      entries.push(
        { kind: "divider" },
        {
          kind: "item",
          label: "Close Tab",
          icon: "×",
          shortcut: uiSettings().shortcuts.closeTab,
          onSelect: () => closeTab(tabId),
        }
      );
    }
    openContextMenu(e, entries);
  }

  function openEditorContextMenu(tab: NoteTab, e: MouseEvent) {
    // Allow Shift+Right-Click to access native WebView2 spellcheck menu directly
    if (e.shiftKey) return;

    const parentSummary = noteById().get(tab.note_id);
    const issueEl = (e.target as HTMLElement | null)?.closest(
      ".cm-textcheck-issue"
    ) as HTMLElement | null;

    const entries: ContextMenuEntry[] = [];
    if (issueEl) {
      const from = Number(issueEl.dataset.fixFrom);
      const to = Number(issueEl.dataset.fixTo);
      const rep = issueEl.dataset.fixRep;
      const msg = issueEl.dataset.fixMsg || "Apply suggestion";
      if (Number.isFinite(from) && Number.isFinite(to) && rep !== undefined) {
        entries.push(
          { kind: "header", label: "Text Suggestion" },
          {
            kind: "item",
            label: msg,
            icon: "✨",
            onSelect: () => {
              editorActionsMap.get(normPath(tab.file_path))?.applyFix(from, to, rep);
            },
          },
          { kind: "divider" }
        );
      }
    }

    entries.push(
      { kind: "header", label: tab.title },
      {
        kind: "item",
        label: "Add Citation...",
        icon: <AtenasIcon name="quote" size={14} />,
        onSelect: () => openCiteModalForTab(tab),
      },
      {
        kind: "item",
        label: "Review Note with AI...",
        icon: <AtenasIcon name="robot" size={14} />,
        onSelect: () => {
          const sel =
            editorActionsMap.get(normPath(tab.file_path))?.getSelectedText() ?? "";
          setAiReviewModal({ tab, excerpt: sel, initialTab: "activate" });
        },
      },
      {
        kind: "submenu",
        label: "Add...",
        icon: <AtenasIcon name="plus" size={14} />,
        children: [
          {
            kind: "item",
            label: "Python Code Block",
            icon: <AtenasIcon name="code" size={14} />,
            onSelect: () => void handleInsertCodeBlock(tab, "python"),
          },
          {
            kind: "item",
            label: "C++ Code Block",
            icon: <AtenasIcon name="code" size={14} />,
            onSelect: () => void handleInsertCodeBlock(tab, "cpp"),
          },
          {
            kind: "item",
            label: "Lean 4 Proof Block",
            icon: "∀",
            onSelect: () => void handleInsertCodeBlock(tab, "lean"),
          },
          {
            kind: "item",
            label: "Flashcards Block",
            icon: <AtenasIcon name="review" size={14} />,
            onSelect: () => void handleInsertCardBlock(tab),
          },
          {
            kind: "item",
            label: "Page Gallery (3×2)",
            icon: "⊞",
            onSelect: () => handleInsertGalleryBlock(tab),
          },
          {
            kind: "item",
            label: "Image from URL...",
            icon: <AtenasIcon name="image" size={14} />,
            onSelect: () =>
              setImageUrlModal({ tab, url: "", alt: "" }),
          },
          {
            kind: "item",
            label: "Markdown Table...",
            icon: "▦",
            onSelect: () =>
              setTableModal({ tab, cols: 3, rows: 3, hoverCols: 0, hoverRows: 0 }),
          },
          { kind: "divider" },
          {
            kind: "item",
            label: "Task Checkbox",
            icon: <AtenasIcon name="checkbox-on" size={14} />,
            onSelect: () => insertAtCursorOrAppend(tab, "\n- [ ] New task\n"),
          },
          {
            kind: "item",
            label: "Collapsible Heading",
            icon: "▾",
            onSelect: () =>
              insertAtCursorOrAppend(tab, "\n\n## Section Title\n- Point 1\n"),
          },
          {
            kind: "item",
            label: "Sub-note",
            icon: "↳",
            disabled: !parentSummary,
            onSelect: () => {
              if (!parentSummary) return;
              setCreateInput("");
              setCreateModal({ kind: "subnote", parentNote: parentSummary });
            },
          },
          {
            kind: "item",
            label: "Cover Image",
            icon: <AtenasIcon name="image" size={14} />,
            onSelect: () =>
              setCoverPicker({
                noteId: tab.note_id,
                filePath: tab.file_path,
                current: tab.cover,
              }),
          },
          {
            kind: "item",
            label: "Tag",
            icon: <AtenasIcon name="tag" size={14} />,
            onSelect: () => setAddingTag(true),
          },
        ],
      },
      { kind: "divider" },
      {
        kind: "item",
        label: sourceMode() ? "Switch to Live Preview" : "Switch to Source Mode",
        icon: <AtenasIcon name="eye" size={14} />,
        shortcut: uiSettings().shortcuts.toggleSource,
        onSelect: () => setSourceMode((v) => !v),
      },
      {
        kind: "item",
        label: "Rename Note",
        icon: <AtenasIcon name="edit" size={14} />,
        onSelect: () => {
          setCreateInput(tab.title);
          setCreateModal({
            kind: "rename-note",
            filePath: tab.file_path,
            currentTitle: tab.title,
          });
        },
      },
      {
        kind: "item",
        label: "Change Page Icon",
        icon: <AtenasIcon name="ai" size={14} />,
        onSelect: () =>
          setIconPicker({
            kind: "note",
            filePath: tab.file_path,
            title: tab.title,
            current: tab.icon,
          }),
      },
      {
        kind: "item",
        label: splitTabId() === tab.id ? "Close Split-Screen" : "Open in Split-Screen",
        icon: "◫",
        onSelect: () => toggleSplitTab(tab.id),
      },
      {
        kind: "item",
        label: "Detach to Window",
        icon: <AtenasIcon name="detach" size={14} />,
        onSelect: () => void handleDetachTab(tab),
      },
      { kind: "divider" },
      {
        kind: "item",
        label: "Move Page to Trash",
        icon: <AtenasIcon name="trash" size={14} />,
        danger: true,
        onSelect: () => void handleDeleteNote(tab.file_path),
      }
    );
    openContextMenu(e, entries);
  }

  async function submitCreateModal(e: Event) {
    e.preventDefault();
    const modal = createModal();
    const rawName = createInput().trim();
    if (!modal || !rawName) return;

    try {
      if (modal.kind === "folder") {
        const path = modal.parentFolder ? `${modal.parentFolder}/${rawName}` : rawName;
        await api.createFolder(path);
        await refreshSidebar();
        setStatusMsg(`Created ${path}`);
      } else if (modal.kind === "rename-folder") {
        const nextFolder = await api.renameFolder(modal.folderPath, rawName);
        const oldPrefix = `${modal.folderPath}/`;
        const newPrefix = `${nextFolder}/`;
        setTabs((prev) =>
          prev.map((t) => {
            if (t.kind !== "empty" && t.file_path.startsWith(oldPrefix)) {
              const nextPath = newPrefix + t.file_path.slice(oldPrefix.length);
              return {
                ...t,
                id: `${t.kind}:${nextPath}`,
                file_path: nextPath,
              };
            }
            return t;
          })
        );
        await refreshSidebar();
        setStatusMsg(`Renamed folder to ${nextFolder}`);
      } else if (modal.kind === "rename-note") {
        const doc = await api.renameNote(modal.filePath, rawName);
        const oldId = `note:${modal.filePath}`;
        const newId = `note:${doc.file_path}`;
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === "note" && t.file_path === modal.filePath
              ? {
                  ...t,
                  id: newId,
                  note_id: doc.note_id,
                  file_path: doc.file_path,
                  title: doc.title,
                  content: doc.content,
                  dirty: false,
                }
              : t
          )
        );
        if (activeTabId() === oldId) setActiveTabId(newId);
        if (splitTabId() === oldId) setSplitTabId(newId);
        await refreshSidebar();
        setStatusMsg(`Renamed to ${doc.title}`);
      } else if (modal.kind === "note") {
        const slug = rawName
          .replace(/\.md$/i, "")
          .replace(/[\\:*?"<>|]/g, "")
          .trim();
        const filePath = modal.parentFolder ? `${modal.parentFolder}/${slug}` : slug;
        const title = slug.split("/").pop() || "Untitled";
        const summary = await api.createNote(filePath, title);
        await refreshSidebar();
        await openNote(summary.file_path);
      } else if (modal.kind === "canvas") {
        const slug = rawName
          .replace(/\.canvas$/i, "")
          .replace(/[\\:*?"<>|]/g, "")
          .trim();
        const relPath = modal.parentFolder
          ? `${modal.parentFolder}/${slug}.canvas`
          : `${slug}.canvas`;
        const created = await api.createCanvas(relPath);
        await refreshSidebar();
        await openCanvas(created);
      } else if (modal.kind === "subnote") {
        const summary = await api.createSubnote(
          modal.parentNote.note_id,
          modal.parentNote.file_path,
          rawName
        );
        await refreshSidebar();
        await openNote(summary.file_path);
      }
      setCreateModal(null);
      setCreateInput("");
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  async function handleIconSelected(icon: string | null) {
    const picker = iconPicker();
    if (!picker) return;
    if (picker.kind === "folder") {
      const updated = await api.setFolderIcon(picker.folderPath, icon);
      setFolderIcons(updated);
      const basePath = `${normPath(picker.folderPath)}/_index.md`;
      const openBase = tabs().find(
        (t): t is NoteTab =>
          t.kind === "note" && normPath(t.file_path).toLowerCase() === basePath.toLowerCase()
      );
      if (openBase) {
        const doc = await api.readNote(openBase.file_path);
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === "note" && t.id === openBase.id
              ? { ...t, icon: doc.icon, content: doc.content, dirty: false }
              : t
          )
        );
      }
      await refreshSidebar();
    } else {
      const doc = await api.updateNoteIcon(picker.filePath, icon);
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "note" && t.file_path === picker.filePath
            ? { ...t, icon: doc.icon, content: doc.content, dirty: false }
            : t
        )
      );
      if (normPath(picker.filePath).toLowerCase().endsWith("/_index.md")) {
        const icons = await api.getFolderIcons();
        setFolderIcons(icons);
      }
      await refreshSidebar();
    }
  }

  async function handleCoverSelected(cover: string | null) {
    const picker = coverPicker();
    if (!picker) return;
    const doc = await api.updateNoteCover(picker.filePath, cover);
    resolveCoverUrlIfAsset(doc.note_id, doc.cover);
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === "note" && t.file_path === picker.filePath
          ? { ...t, cover: doc.cover, content: doc.content, dirty: false }
          : t
      )
    );
    await refreshSidebar();
  }

  async function handleParentNoteChange(tab: NoteTab, nextParentId: string | null) {
    try {
      const doc = await api.updateNoteParent(tab.file_path, nextParentId);
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "note" && t.file_path === tab.file_path
            ? {
                ...t,
                parent_note_id: doc.parent_note_id,
                content: doc.content,
                dirty: false,
              }
            : t
        )
      );
      await refreshSidebar();
      setStatusMsg(doc.parent_note_id ? "Parent note updated" : "Parent note cleared");
    } catch (err) {
      setStatusMsg(`Error: ${String(err)}`);
    }
  }

  function getEligibleParentNotes(noteId: string): NoteSummary[] {
    // Exclude self and any descendants of this note to prevent cycles
    const excluded = new Set<string>([noteId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const n of notes()) {
        if (n.parent_note_id && excluded.has(n.parent_note_id) && !excluded.has(n.note_id)) {
          excluded.add(n.note_id);
          changed = true;
        }
      }
    }
    return notes()
      .filter((n) => !excluded.has(n.note_id))
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async function addTagValue(tab: NoteTab, rawTag: string) {
    const tag = rawTag.trim().replace(/^#/, "").toLowerCase();
    if (!tag) {
      setAddingTag(false);
      return;
    }
    const nextTags = Array.from(new Set([...tab.tags, tag]));
    const updated = await api.updateNoteTags(tab.file_path, nextTags);
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === "note" && t.file_path === tab.file_path
          ? { ...t, tags: updated.tags, content: updated.content, dirty: false }
          : t
      )
    );
    setNewTagInput("");
    setTagHighlightIdx(0);
    setAddingTag(false);
    await refreshSidebar();
  }

  async function handleAddTag(tab: NoteTab, e: Event) {
    e.preventDefault();
    const candidates = getFilteredTagCandidates(tab);
    const idx = tagHighlightIdx();
    if (candidates.length > 0 && idx >= 0 && idx < candidates.length && !newTagInput().trim().startsWith("+")) {
      await addTagValue(tab, candidates[idx].tag);
      return;
    }
    await addTagValue(tab, newTagInput());
  }

  function getFilteredTagCandidates(tab: NoteTab): { tag: string; isNew?: boolean }[] {
    const q = newTagInput().trim().replace(/^#/, "").toLowerCase();
    const existing = new Set(tab.tags.map((t) => t.toLowerCase()));
    const known = Array.from(
      new Set([
        ...tags().map((t) => t.tag_path.toLowerCase()),
        ...(tagConfig().custom_tags ?? []).map((t) => t.toLowerCase()),
      ])
    )
      .filter((t) => !existing.has(t) && (!q || t.includes(q)))
      .sort((a, b) => a.localeCompare(b));
    const items: { tag: string; isNew?: boolean }[] = known.map((tag) => ({ tag }));
    if (q && !known.includes(q) && !existing.has(q)) {
      items.push({ tag: q, isNew: true });
    }
    return items;
  }

  function getFilteredParentCandidates(noteId: string): NoteSummary[] {
    const q = parentSearchQuery().trim().toLowerCase();
    const all = getEligibleParentNotes(noteId);
    if (!q) return all;
    return all.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.file_path.toLowerCase().includes(q)
    );
  }

  function openCiteModalForTab(tab: NoteTab) {
    const actions = editorActionsMap.get(normPath(tab.file_path));
    const sel = actions?.getSelectedText().trim() ?? "";
    setCiteModal({
      tab,
      fragment: sel,
      selectedTitles: [],
      query: "",
      align: "inline",
    });
  }

  function submitCiteModal(e: Event) {
    e.preventDefault();
    const m = citeModal();
    if (!m || m.selectedTitles.length === 0) return;
    const refs = m.selectedTitles.join(" | ");
    const frag = m.fragment.trim();
    let snippet: string;
    if (!frag) {
      snippet = m.selectedTitles.map((t) => `[[${t}]]`).join(" ");
    } else {
      const core = `==${frag}==^[${refs}]`;
      if (m.align === "center") snippet = `\n<div align="center">${core}</div>\n`;
      else if (m.align === "right") snippet = `\n<div align="right">${core}</div>\n`;
      else if (m.align === "left") snippet = `\n<div align="left">${core}</div>\n`;
      else snippet = core;
    }
    const actions = editorActionsMap.get(normPath(m.tab.file_path));
    if (actions && actions.getSelectedText().trim()) {
      actions.replaceSelection(snippet);
    } else {
      insertAtCursorOrAppend(m.tab, snippet);
    }
    setCiteModal(null);
  }

  async function handleRemoveTag(tab: NoteTab, tagToRemove: string) {
    const nextTags = tab.tags.filter((t) => t !== tagToRemove);
    const updated = await api.updateNoteTags(tab.file_path, nextTags);
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === "note" && t.file_path === tab.file_path
          ? { ...t, tags: updated.tags, content: updated.content, dirty: false }
          : t
      )
    );
    await refreshSidebar();
  }

  function handleEditorChange(filePath: string, newContent: string) {
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === "note" && t.file_path === filePath
          ? { ...t, content: newContent, dirty: true }
          : t
      )
    );
    setStatusMsg("Editing...");

    const prevTimer = saveTimers.get(filePath);
    if (prevTimer) window.clearTimeout(prevTimer);
    const nextTimer = window.setTimeout(async () => {
      const res = await api.saveNote(filePath, newContent);
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "note" && t.file_path === filePath
            ? { ...t, note_id: res.note_id, title: res.title, dirty: false }
            : t
        )
      );
      setStatusMsg("Saved");
      await refreshSidebar();
    }, 250);
    saveTimers.set(filePath, nextTimer);
  }

  function insertAtCursorOrAppend(tab: NoteTab, snippet: string) {
    const actions = editorActionsMap.get(normPath(tab.file_path));
    if (actions) {
      actions.insertAtCursor(snippet);
      return;
    }
    handleEditorChange(tab.file_path, tab.content.trimEnd() + snippet);
  }

  function handleDocTitleChange(tab: NoteTab, nextTitle: string) {
    const fmMatch = tab.content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/);
    const fm = fmMatch ? fmMatch[0] : "";
    const body = fmMatch ? tab.content.slice(fm.length) : tab.content;
    const h1Match = body.match(/^([ \t]*# [^\r\n]*)(\r?\n|$)/);
    let nextContent: string;
    if (h1Match) {
      nextContent = fm + `# ${nextTitle}` + body.slice(h1Match[1].length);
    } else {
      nextContent = `${fm}# ${nextTitle}\n\n${body}`;
    }
    setTabs((prev) =>
      prev.map((t) =>
        t.kind === "note" && t.file_path === tab.file_path
          ? { ...t, title: nextTitle || "Untitled" }
          : t
      )
    );
    handleEditorChange(tab.file_path, nextContent);
  }

  async function handleDocTitleCommit(tab: NoteTab) {
    const cleanTitle = tab.title.trim();
    if (!cleanTitle || cleanTitle === "Untitled") return;
    const fp = normPath(tab.file_path);
    if (fp === "_index.md" || fp.endsWith("/_index.md")) return;

    // Flush any pending debounced save before renaming on disk
    const pendingTimer = saveTimers.get(tab.file_path);
    if (pendingTimer) {
      window.clearTimeout(pendingTimer);
      saveTimers.delete(tab.file_path);
      try {
        await api.saveNote(tab.file_path, tab.content);
      } catch {
        // continue with rename
      }
    }

    try {
      const doc = await api.renameNote(tab.file_path, cleanTitle);
      const oldId = tab.id;
      const newPath = normPath(doc.file_path);
      const newId = `note:${newPath}`;
      if (newPath !== fp) {
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === "note" && t.id === oldId
              ? {
                  ...t,
                  id: newId,
                  file_path: newPath,
                  title: doc.title,
                  content: doc.content,
                  dirty: false,
                }
              : t
          )
        );
        if (activeTabId() === oldId) setActiveTabId(newId);
        if (splitTabId() === oldId) setSplitTabId(newId);
      }
      await refreshSidebar();
    } catch {
      // e.g. filename already exists; keep edited title without disrupting user
    }
  }

  async function handleInsertCodeBlock(tab: NoteTab, lang: string) {
    const relCodePath = await api.createAuxCodeFile(tab.note_id, lang);
    const directive = `\n\n![[code:${relCodePath} | lang=${lang}, mode=terminal]]\n\n`;
    insertAtCursorOrAppend(tab, directive);
  }

  async function handleInsertCardBlock(tab: NoteTab) {
    const groupId = await api.createCardGroup(tab.note_id);
    const directive = `\n\n![[card:${groupId} | strategy=cloze_conceptual]]\n\n`;
    insertAtCursorOrAppend(tab, directive);
  }

  function handleInsertGalleryBlock(tab: NoteTab) {
    const directive = `\n\n![[gallery:all | cols=3, rows=2]]\n\n`;
    insertAtCursorOrAppend(tab, directive);
  }

  async function handleSearch(q: string) {
    setSearchQuery(q);
    if (!q.trim()) {
      setSearchHits([]);
      return;
    }
    setSearchHits(await api.searchVault(q));
  }

  onMount(async () => {
    applyAppearance(uiSettings().appearance);

    const onGlobalKeyDown = (e: KeyboardEvent) => {
      // Do not intercept while Settings is open (e.g. shortcut rebinding)
      if (showSettings()) return;
      const sc = uiSettings().shortcuts;

      if (matchesShortcut(e, sc.closeTab)) {
        e.preventDefault();
        const curId = activeTabId();
        if (mainView() === "workspace" && curId) {
          closeTab(curId);
        }
        return;
      }

      if (matchesShortcut(e, sc.newTab)) {
        e.preventDefault();
        openEmptyTab();
        return;
      }

      if (matchesShortcut(e, sc.focusLastTab)) {
        e.preventDefault();
        const list = tabs();
        if (list.length > 0) focusTabAtIndex(list.length - 1);
        return;
      }

      // Ctrl+1..9 focuses tab at 1-based position
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        const digitMatch = /^Digit([1-9])$/.exec(e.code);
        const keyNum = digitMatch
          ? Number(digitMatch[1])
          : /^[1-9]$/.test(e.key)
            ? Number(e.key)
            : 0;
        if (keyNum >= 1 && keyNum <= 9) {
          e.preventDefault();
          focusTabAtIndex(keyNum - 1);
          return;
        }
      }

      if (matchesShortcut(e, sc.newNote)) {
        e.preventDefault();
        setCreateInput("");
        setCreateModal({ kind: "note", parentFolder: "" });
        return;
      }

      if (matchesShortcut(e, sc.focusSearch)) {
        e.preventDefault();
        searchInputEl?.focus();
        searchInputEl?.select();
        return;
      }

      if (matchesShortcut(e, sc.toggleSource)) {
        if (mainView() === "workspace" && activeTab()?.kind === "note") {
          e.preventDefault();
          setSourceMode((v) => !v);
        }
        return;
      }

      if (matchesShortcut(e, sc.openSettings)) {
        e.preventDefault();
        setShowSettings((v) => !v);
        return;
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);

    const defaultPath = await api.getDefaultVaultPath();
    await loadVault(defaultPath);

    const unlistenChanged = await api.onVaultChanged(() => {
      void refreshSidebar();
    });

    const unlistenUpdated = await api.onNoteUpdated(async ({ file_path }) => {
      const openTab = tabs().find(
        (t): t is NoteTab => t.kind === "note" && t.file_path === file_path
      );
      if (openTab && !openTab.dirty) {
        const doc = await api.readNote(file_path);
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === "note" && t.file_path === file_path
              ? {
                  ...t,
                  content: doc.content,
                  title: doc.title,
                  tags: doc.tags,
                  icon: doc.icon,
                  cover: doc.cover,
                  parent_note_id: doc.parent_note_id,
                }
              : t
          )
        );
      }
    });

    let blurTimer: number | undefined;
    const onBlur = () => {
      window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(() => {
        void api.setWindowFocus(false);
      }, 15_000);
    };
    const onFocus = () => {
      window.clearTimeout(blurTimer);
      void api.setWindowFocus(true);
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);

    // Periodic sync with source files on disk every 20 seconds
    const syncTimer = window.setInterval(async () => {
      if (!vaultPath()) return;
      try {
        await refreshSidebar();
        for (const t of tabs()) {
          if (t.kind === "note" && !t.dirty) {
            const doc = await api.readNote(t.file_path);
            if (doc.content !== t.content || doc.note_id !== t.note_id) {
              setTabs((prev) =>
                prev.map((item) =>
                  item.kind === "note" && item.file_path === t.file_path && !item.dirty
                    ? {
                        ...item,
                        note_id: doc.note_id,
                        content: doc.content,
                        title: doc.title,
                        tags: doc.tags,
                        icon: doc.icon,
                        cover: doc.cover,
                        parent_note_id: doc.parent_note_id,
                      }
                    : item
                )
              );
            }
          }
        }
      } catch {
        // ignore transient sync errors
      }
    }, 20_000);

    onCleanup(() => {
      window.clearInterval(syncTimer);
      window.removeEventListener("keydown", onGlobalKeyDown);
      unlistenChanged();
      unlistenUpdated();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(blurTimer);
      for (const t of saveTimers.values()) window.clearTimeout(t);
    });
  });

  const renderTabContentById = (tabId: string) => {
    const getTab = () => tabs().find((t) => t.id === tabId);
    const initial = getTab();
    if (!initial) return null;

    if (initial.kind === "empty") {
      return (
        <NewTabView
          notes={notes()}
          pdfs={pdfs()}
          onOpenNote={(p) => void openNote(p, tabId)}
          onOpenPdf={(p) =>
            openPdfTab({ filePath: p, page: 1, resetToFirstPage: true }, tabId)
          }
          onCreateNote={() => {
            setCreateInput("");
            setCreateModal({ kind: "note", parentFolder: "" });
          }}
          onCreateFolder={() => {
            setCreateInput("");
            setCreateModal({ kind: "folder", parentFolder: "" });
          }}
          onOpenReview={() => setMainView("review")}
          onOpenGraph={() => setMainView("graph")}
          onOpenHome={() => setMainView("home")}
        />
      );
    }

    if (initial.kind === "pdf") {
      const pdfTab = () => {
        const t = getTab();
        return t && t.kind === "pdf" ? t : initial;
      };
      return (
        <PdfViewerPane
          filePath={pdfTab().file_path}
          initialPage={pdfTab().page}
          highlightRect={pdfTab().highlightRect}
          activeNoteId={companionNoteTab()?.note_id ?? null}
          onInsertIntoNote={(snippet) => {
            const cur = companionNoteTab();
            if (cur) insertAtCursorOrAppend(cur, snippet);
          }}
          onPageChange={(p) => {
            setTabs((prev) =>
              prev.map((t) =>
                t.id === tabId && t.kind === "pdf" ? { ...t, page: p } : t
              )
            );
          }}
        />
      );
    }

    if (initial.kind === "canvas") {
      const canvasTab = () => {
        const t = getTab();
        return t && t.kind === "canvas" ? t : initial;
      };
      return (
        <CanvasView
          filePath={canvasTab().file_path}
          content={canvasTab().content}
          notes={notes()}
          pdfs={pdfs()}
          onChange={(nextJson) => handleCanvasChange(canvasTab().file_path, nextJson)}
          onOpenNote={(p, newTab) => void openNote(p, undefined, newTab)}
          onOpenPdf={(p, newTab) =>
            openPdfTab({ filePath: p, page: 1, resetToFirstPage: true }, undefined, newTab)
          }
        />
      );
    }

    const noteTab = () => {
      const t = getTab();
      return t && t.kind === "note" ? t : initial;
    };
    const crumbs = () => getBreadcrumbs(noteTab());
    const subnotes = () => getSubnotes(noteTab().note_id);
    const coverBgStyle = () => {
      const cur = noteTab();
      if (!cur.cover) return undefined;
      if (/^https?:\/\//i.test(cur.cover)) {
        return {
          "background-image": `url("${cur.cover}")`,
          "background-size": "cover",
          "background-position": "center",
        };
      }
      if (cur.cover.startsWith("asset:")) {
        const url = coverUrls()[cur.note_id];
        if (url) {
          return {
            "background-image": `url("${url}")`,
            "background-size": "cover",
            "background-position": "center",
          };
        }
      }
      return { background: presetCssForCover(cur.cover, cur.title) };
    };

    return (
      <div
        class="note-pane"
        onContextMenu={(e) => openEditorContextMenu(noteTab(), e)}
      >
        <Show when={!sourceMode()}>
          <Show when={noteTab().cover}>
            <div class="page-cover-banner" style={coverBgStyle()}>
              <div class="page-cover-actions">
                <button
                  class="code-btn"
                  onClick={() =>
                    setCoverPicker({
                      noteId: noteTab().note_id,
                      filePath: noteTab().file_path,
                      current: noteTab().cover,
                    })
                  }
                >
                  Change cover
                </button>
              </div>
            </div>
          </Show>

          <div class={`note-meta-bar ${noteTab().cover ? "has-cover" : ""}`}>
            <div class="page-header-row">
              <button
                class="page-hero-icon"
                title="Change page icon"
                onClick={() =>
                  setIconPicker({
                    kind: "note",
                    filePath: noteTab().file_path,
                    title: noteTab().title,
                    current: noteTab().icon,
                  })
                }
              >
                <UserIcon icon={noteTab().icon} fallback="note" size={26} />
              </button>
              <Show when={!noteTab().cover}>
                <button
                  class="meta-action-btn"
                  onClick={() =>
                    setCoverPicker({
                      noteId: noteTab().note_id,
                      filePath: noteTab().file_path,
                      current: noteTab().cover,
                    })
                  }
                >
                  <AtenasIcon name="image" size={13} /> Add cover
                </button>
              </Show>
              <Show when={crumbs().length > 0}>
                <div class="breadcrumbs">
                  <For each={crumbs()}>
                    {(crumb) => (
                      <>
                        <button
                          class="crumb-link"
                          onClick={() => void openNote(crumb.file_path)}
                        >
                          {crumb.icon ? `${crumb.icon} ` : ""}
                          {crumb.title}
                        </button>
                        <span class="crumb-sep">/</span>
                      </>
                    )}
                  </For>
                  <span class="crumb-current">{noteTab().title}</span>
                </div>
              </Show>
            </div>

            <input
              class="page-doc-title-input"
              type="text"
              placeholder="Untitled Page"
              value={noteTab().title}
              onInput={(e) => handleDocTitleChange(noteTab(), e.currentTarget.value)}
              onBlur={() => void handleDocTitleCommit(noteTab())}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
            />

            <div class="meta-row">
              <div class="parent-prop-row picker-anchor">
                <span class="parent-prop-label">↳ Parent note</span>
                {(() => {
                  const curParent = () =>
                    noteTab().parent_note_id
                      ? noteById().get(noteTab().parent_note_id!)
                      : undefined;
                  return (
                    <>
                      <button
                        type="button"
                        class="parent-picker-trigger"
                        onClick={() => {
                          setParentSearchQuery("");
                          setParentHighlightIdx(0);
                          setParentPickerOpen((v) => !v);
                        }}
                      >
                        <Show
                          when={curParent()}
                          fallback={<span class="picker-placeholder">Set parent...</span>}
                        >
                          {(p) => (
                            <span>
                              {p().icon ? `${p().icon} ` : ""}
                              {p().title}
                            </span>
                          )}
                        </Show>
                        <span class="picker-caret">▾</span>
                      </button>
                      <Show when={parentPickerOpen()}>
                        <div class="picker-dropdown">
                          <input
                            class="picker-search-input"
                            type="text"
                            placeholder="Search pages..."
                            autofocus
                            value={parentSearchQuery()}
                            onInput={(e) => {
                              setParentSearchQuery(e.currentTarget.value);
                              setParentHighlightIdx(0);
                            }}
                            onKeyDown={(e) => {
                              const items = getFilteredParentCandidates(noteTab().note_id);
                              if (e.key === "ArrowDown") {
                                e.preventDefault();
                                setParentHighlightIdx((i) =>
                                  items.length ? (i + 1) % items.length : 0
                                );
                              } else if (e.key === "ArrowUp") {
                                e.preventDefault();
                                setParentHighlightIdx((i) =>
                                  items.length ? (i - 1 + items.length) % items.length : 0
                                );
                              } else if (e.key === "Enter") {
                                e.preventDefault();
                                const chosen = items[parentHighlightIdx()];
                                if (chosen) {
                                  setParentPickerOpen(false);
                                  void handleParentNoteChange(noteTab(), chosen.note_id);
                                }
                              } else if (e.key === "Escape") {
                                setParentPickerOpen(false);
                              }
                            }}
                            onBlur={() => {
                              window.setTimeout(() => setParentPickerOpen(false), 160);
                            }}
                          />
                          <div class="picker-list">
                            <For each={getFilteredParentCandidates(noteTab().note_id)}>
                              {(candidate, idx) => (
                                <button
                                  type="button"
                                  class={`picker-item ${
                                    idx() === parentHighlightIdx() ? "highlighted" : ""
                                  } ${
                                    noteTab().parent_note_id === candidate.note_id
                                      ? "selected"
                                      : ""
                                  }`}
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    setParentPickerOpen(false);
                                    void handleParentNoteChange(noteTab(), candidate.note_id);
                                  }}
                                >
                                  <span class="picker-item-icon">
                                    <UserIcon icon={candidate.icon} fallback="note" size={14} />
                                  </span>
                                  <span class="picker-item-label">{candidate.title}</span>
                                </button>
                              )}
                            </For>
                            <Show
                              when={getFilteredParentCandidates(noteTab().note_id).length === 0}
                            >
                              <div class="picker-empty">No matching pages</div>
                            </Show>
                          </div>
                        </div>
                      </Show>
                    </>
                  );
                })()}
                <Show when={noteTab().parent_note_id}>
                  {(pid) => {
                    const parent = () => noteById().get(pid());
                    return (
                      <>
                        <Show when={parent()}>
                          {(p) => (
                            <button
                              type="button"
                              class="meta-action-btn"
                              title={`Open parent note: ${p().title}`}
                              onClick={() => void openNote(p().file_path)}
                            >
                              ↗
                            </button>
                          )}
                        </Show>
                        <button
                          type="button"
                          class="meta-action-btn"
                          title="Clear parent note"
                          onClick={() => void handleParentNoteChange(noteTab(), null)}
                        >
                          ×
                        </button>
                      </>
                    );
                  }}
                </Show>
                <Show when={noteTab().sync_group}>
                  <button
                    type="button"
                    class={`sync-badge ${noteTab().sync_primary ? "primary" : ""}`}
                    title={
                      noteTab().sync_primary
                        ? "Primary synchronized page (shown in Graph)"
                        : "Synchronized mirror page — click to set as Primary for Graph"
                    }
                    onClick={() => {
                      if (!noteTab().sync_primary) {
                        void handleSetSyncPrimary(noteTab());
                      }
                    }}
                  >
                    {noteTab().sync_primary ? "⇄ ★ Primary" : "⇄ Synced (Set Primary)"}
                  </button>
                </Show>
              </div>
            </div>

            <div class="meta-row">
              <div class="tag-pills picker-anchor">
                <For each={noteTab().tags}>
                  {(t) => (
                    <span class="tag-pill">
                      #{t}
                      <button
                        class="tag-pill-remove"
                        title="Remove tag"
                        onClick={() => void handleRemoveTag(noteTab(), t)}
                      >
                        ×
                      </button>
                    </span>
                  )}
                </For>
                <Show
                  when={addingTag()}
                  fallback={
                    <button
                      class="meta-action-btn"
                      onClick={() => {
                        setNewTagInput("");
                        setTagHighlightIdx(0);
                        setAddingTag(true);
                      }}
                    >
                      + Tag
                    </button>
                  }
                >
                  <div class="picker-anchor">
                    <form
                      class="inline-tag-form"
                      onSubmit={(e) => void handleAddTag(noteTab(), e)}
                    >
                      <input
                        class="inline-tag-input"
                        type="text"
                        placeholder="Search or create tag..."
                        autofocus
                        value={newTagInput()}
                        onInput={(e) => {
                          setNewTagInput(e.currentTarget.value);
                          setTagHighlightIdx(0);
                        }}
                        onBlur={() => {
                          window.setTimeout(() => setAddingTag(false), 160);
                        }}
                        onKeyDown={(e) => {
                          const items = getFilteredTagCandidates(noteTab());
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setTagHighlightIdx((i) =>
                              items.length ? (i + 1) % items.length : 0
                            );
                          } else if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setTagHighlightIdx((i) =>
                              items.length ? (i - 1 + items.length) % items.length : 0
                            );
                          } else if (e.key === "Escape") {
                            setAddingTag(false);
                          }
                        }}
                      />
                    </form>
                    <div class="picker-dropdown tag-picker-dropdown">
                      <div class="picker-list">
                        <For each={getFilteredTagCandidates(noteTab())}>
                          {(item, idx) => (
                            <button
                              type="button"
                              class={`picker-item ${
                                idx() === tagHighlightIdx() ? "highlighted" : ""
                              }`}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                void addTagValue(noteTab(), item.tag);
                              }}
                            >
                              <span class="picker-item-icon">
                                {item.isNew ? "＋" : "#"}
                              </span>
                              <span class="picker-item-label">
                                {item.isNew ? `Create #${item.tag}` : item.tag}
                              </span>
                            </button>
                          )}
                        </For>
                        <Show when={getFilteredTagCandidates(noteTab()).length === 0}>
                          <div class="picker-empty">Type to create a tag</div>
                        </Show>
                      </div>
                    </div>
                  </div>
                </Show>
              </div>

              <div class="subnotes-bar">
                <For each={subnotes()}>
                  {(sub) => (
                    <button
                      class="subnote-pill"
                      onClick={() => void openNote(sub.file_path)}
                    >
                      {sub.icon || "↳"} {sub.title}
                    </button>
                  )}
                </For>
                <button
                  class="meta-action-btn"
                  onClick={() => void handleInsertCodeBlock(noteTab(), "python")}
                >
                  + Python
                </button>
                <button
                  class="meta-action-btn"
                  onClick={() => void handleInsertCodeBlock(noteTab(), "cpp")}
                >
                  + C++
                </button>
                <button
                  class="meta-action-btn"
                  onClick={() => void handleInsertCodeBlock(noteTab(), "lean")}
                >
                  + Lean
                </button>
                <button
                  class="meta-action-btn"
                  onClick={() => void handleInsertCardBlock(noteTab())}
                >
                  + Cards
                </button>
                <button
                  class="meta-action-btn"
                  onClick={() => handleInsertGalleryBlock(noteTab())}
                >
                  + Gallery
                </button>
                <button
                  class="meta-action-btn"
                  onClick={() => insertAtCursorOrAppend(noteTab(), "\n- [ ] New task\n")}
                >
                  + Task
                </button>
                <button
                  class="meta-action-btn"
                  title="Insert page or text-fragment citation"
                  onClick={() => openCiteModalForTab(noteTab())}
                >
                  + Cite
                </button>
                <button
                  class="meta-action-btn"
                  title="Insert image from URL"
                  onClick={() =>
                    setImageUrlModal({ tab: noteTab(), url: "", alt: "" })
                  }
                >
                  + Image
                </button>
                <button
                  class="meta-action-btn"
                  title="Generate Markdown table"
                  onClick={() =>
                    setTableModal({
                      tab: noteTab(),
                      cols: 3,
                      rows: 3,
                      hoverCols: 0,
                      hoverRows: 0,
                    })
                  }
                >
                  + Table
                </button>
                <button
                  class="meta-action-btn"
                  title="Review note with AI agent or view hidden review notes"
                  onClick={() => {
                    const t = noteTab();
                    const sel =
                      editorActionsMap.get(normPath(t.file_path))?.getSelectedText() ?? "";
                    setAiReviewModal({ tab: t, excerpt: sel, initialTab: "activate" });
                  }}
                >
                  <AtenasIcon name="robot" size={13} /> AI Review
                </button>
                <button
                  class="meta-action-btn"
                  title="View saved hidden AI review note"
                  onClick={() =>
                    setAiReviewModal({
                      tab: noteTab(),
                      excerpt: "",
                      initialTab: "hidden",
                    })
                  }
                >
                  <AtenasIcon name="hidden" size={13} /> Hidden Notes
                </button>
                <button
                  class="meta-action-btn"
                  onClick={() => {
                    const parentSummary = noteById().get(noteTab().note_id);
                    if (parentSummary) {
                      setCreateInput("");
                      setCreateModal({
                        kind: "subnote",
                        parentNote: parentSummary,
                      });
                    }
                  }}
                >
                  + Sub-note
                </button>
              </div>
            </div>
          </div>
        </Show>

        <MarkdownEditor
          noteId={noteTab().note_id}
          filePath={noteTab().file_path}
          content={noteTab().content}
          sourceMode={sourceMode()}
          hideDocTitle={true}
          onChange={(val) => handleEditorChange(noteTab().file_path, val)}
          onOpenLink={(target) => void openLinkTarget(target)}
          onOpenPdf={(target) => openPdfTab(target)}
          onContextMenu={(e) => openEditorContextMenu(noteTab(), e)}
          onRegisterActions={(actions) => {
            const key = normPath(noteTab().file_path);
            if (actions) editorActionsMap.set(key, actions);
            else editorActionsMap.delete(key);
          }}
        />
      </div>
    );
  };

  return (
    <div class="app-shell">
      <div class="workspace">
        {/* Notion-style Collapsible Left Sidebar with file-explorer navigation */}
        <Show when={leftSidebarOpen()}>
        <aside class="sidebar" style={{ width: `${leftSidebarWidth()}px` }}>
          <div class="sidebar-workspace-header">
            <button
              class="workspace-switcher"
              title={vaultPath()}
              onClick={async () => {
                const picked = await api.pickVaultDirectory();
                if (picked) {
                  setTabs([]);
                  setActiveTabId(null);
                  setSplitTabId(null);
                  setMainView("home");
                  await loadVault(picked);
                }
              }}
            >
              <span class="workspace-avatar"><AtenasIcon name="owl" size={17} /></span>
              <span class="workspace-name">{vaultName()}</span>
              <span class="workspace-caret">▾</span>
            </button>
            <button
              class="icon-ghost-btn"
              title="New Page"
              onClick={() => {
                setCreateInput("");
                setCreateModal({ kind: "note", parentFolder: "" });
              }}
            >
              <AtenasIcon name="edit" size={14} />
            </button>
            <button
              class="icon-ghost-btn"
              title="Collapse left sidebar"
              onClick={() => setLeftSidebarOpen(false)}
            >
              «
            </button>
          </div>

          <nav class="sidebar-nav">
            <button
              class={`nav-item ${mainView() === "home" ? "active" : ""}`}
              onClick={() => switchMainView("home")}
            >
              <span class="nav-icon"><AtenasIcon name="home" size={15} /></span> Home
            </button>
            <button
              class={`nav-item ${mainView() === "review" ? "active" : ""}`}
              onClick={() =>
                switchMainView(mainView() === "review" ? "home" : "review")
              }
            >
              <span class="nav-icon"><AtenasIcon name="review" size={15} /></span> Review
            </button>
            <button
              class={`nav-item ${mainView() === "graph" ? "active" : ""}`}
              onClick={() =>
                switchMainView(mainView() === "graph" ? "home" : "graph")
              }
            >
              <span class="nav-icon"><AtenasIcon name="graph" size={15} /></span> Graph
            </button>
            <button class="nav-item" onClick={() => setShowSettings(true)}>
              <span class="nav-icon"><AtenasIcon name="settings" size={15} /></span> Settings
            </button>
          </nav>

          <div class="sidebar-section-bar">
            <div class="sidebar-mini-tabs">
              <button
                class={sidebarTab() === "files" ? "active" : ""}
                onClick={() => setSidebarTab("files")}
              >
                Files
              </button>
              <button
                class={sidebarTab() === "tags" ? "active" : ""}
                onClick={() => setSidebarTab("tags")}
              >
                Tags
              </button>
            </div>
            <div class="sidebar-mini-actions">
              <button
                class="icon-ghost-btn"
                title="New Folder"
                onClick={() => {
                  setCreateInput("");
                  setCreateModal({ kind: "folder", parentFolder: "" });
                }}
              >
                +<AtenasIcon name="folder" size={13} />
              </button>
              <button
                class="icon-ghost-btn"
                title="New Page"
                onClick={() => {
                  setCreateInput("");
                  setCreateModal({ kind: "note", parentFolder: "" });
                }}
              >
                +<AtenasIcon name="note" size={13} />
              </button>
              <button
                class="icon-ghost-btn"
                title="New Mind Map / JSON Canvas"
                onClick={() => {
                  setCreateInput("");
                  setCreateModal({ kind: "canvas", parentFolder: "" });
                }}
              >
                +<AtenasIcon name="canvas" size={13} />
              </button>
            </div>
          </div>

          <Show when={selectedTag()}>
            <div class="tag-filter-banner">
              <span>#{selectedTag()}</span>
              <button
                onClick={async () => {
                  setSelectedTag(null);
                  await refreshSidebar();
                }}
              >
                ×
              </button>
            </div>
          </Show>

          <div
            class="sidebar-list"
            onContextMenu={(e) => {
              if (sidebarTab() === "files") openExplorerBgMenu(e);
            }}
          >
            <Show
              when={sidebarTab() === "files"}
              fallback={
                <TagTree
                  notes={notes()}
                  tagConfig={tagConfig()}
                  selectedTag={selectedTag()}
                  onSelectTag={async (tagPath) => {
                    setSelectedTag(tagPath);
                    setSidebarTab("files");
                    await refreshSidebar();
                  }}
                  onCreateTag={async (tagPath, color) => {
                    const updated = await api.createTag(tagPath, color);
                    setTagConfig(updated);
                  }}
                  onOpenTagInGraph={(tagPath) => {
                    setGraphInitialTag(tagPath);
                    setMainView("graph");
                  }}
                  onContextMenuTag={(tagPath, curColor, e) =>
                    openTagMenu(tagPath, curColor, e)
                  }
                />
              }
            >
              <FileTree
                folders={folders()}
                folderIcons={folderIcons()}
                notes={notes()}
                pdfs={pdfs()}
                canvases={canvases()}
                activeFilePath={
                  mainView() === "workspace"
                    ? (() => {
                        const a = activeTab();
                        return a && a.kind !== "empty" ? a.file_path : null;
                      })()
                    : null
                }
                onOpenNote={(p, newTab) => void openNote(p, undefined, newTab)}
                onOpenPdf={(p, newTab) =>
                  openPdfTab(
                    { filePath: p, page: 1, resetToFirstPage: true },
                    undefined,
                    newTab
                  )
                }
                onOpenCanvas={(p, newTab) => void openCanvas(p, undefined, newTab)}
                onOpenFolderBase={(folderPath, newTab) =>
                  void handleOpenFolderBase(folderPath, newTab)
                }
                onMoveItem={(src, isFolder, targetFolder) =>
                  void handleMoveVaultItem(src, isFolder, targetFolder)
                }
                onCreateNoteIn={(dir) => {
                  setCreateInput("");
                  setCreateModal({ kind: "note", parentFolder: dir });
                }}
                onCreateFolderIn={(dir) => {
                  setCreateInput("");
                  setCreateModal({ kind: "folder", parentFolder: dir });
                }}
                onCreateSubnote={(parent) => {
                  setCreateInput("");
                  setCreateModal({ kind: "subnote", parentNote: parent });
                }}
                onPickFolderIcon={(folderPath) =>
                  setIconPicker({
                    kind: "folder",
                    folderPath,
                    current: folderIcons()[folderPath] ?? null,
                  })
                }
                onPickNoteIcon={(note) =>
                  setIconPicker({
                    kind: "note",
                    filePath: note.file_path,
                    title: note.title,
                    current: note.icon,
                  })
                }
                onContextMenuFolder={(folderPath, e) => openFolderMenu(folderPath, e)}
                onContextMenuNote={(note, e) => openNoteItemMenu(note, e)}
                onContextMenuPdf={(pdfPath, e) => openPdfItemMenu(pdfPath, e)}
                onContextMenuCanvas={(canvasPath, e) =>
                  openCanvasItemMenu(canvasPath, e)
                }
              />
            </Show>
          </div>
        </aside>
        <div
          class="resize-handle-vertical"
          title="Drag to resize sidebar"
          onPointerDown={startLeftSidebarResize}
        />
        </Show>

        {/* Main Content Area */}
        <main class="editor-area">
          <header class="notion-topbar">
            <Show when={!leftSidebarOpen()}>
              <button
                class="btn-subtle"
                title="Expand left sidebar"
                onClick={() => setLeftSidebarOpen(true)}
              >
                »
              </button>
            </Show>
            <div class="topbar-tabs" ref={topbarTabsEl}>
              <For each={tabs()}>
                {(tab) => (
                  <div
                    data-tab-id={tab.id}
                    class={`tab-item ${
                      mainView() === "workspace" && activeTabId() === tab.id
                        ? "active"
                        : ""
                    } ${splitTabId() === tab.id ? "split-pinned" : ""} ${
                      tabDrag()?.tabId === tab.id ? "dragging" : ""
                    }`}
                    onPointerDown={(e) => startTabPointerDrag(tab, e)}
                    onClick={() => {
                      if (suppressNextTabClick) return;
                      selectTab(tab.id);
                    }}
                    onContextMenu={(e) => {
                      if (tab.kind === "note") {
                        const summary = noteById().get(tab.note_id) ?? {
                          note_id: tab.note_id,
                          parent_note_id: tab.parent_note_id,
                          icon: tab.icon,
                          cover: tab.cover,
                          file_path: tab.file_path,
                          title: tab.title,
                          mtime: 0,
                          tags: tab.tags,
                          sync_group: tab.sync_group,
                          sync_primary: tab.sync_primary,
                        };
                        openNoteItemMenu(summary, e, tab.id);
                      } else if (tab.kind === "pdf") {
                        openPdfItemMenu(tab.file_path, e, tab.id);
                      } else if (tab.kind === "canvas") {
                        openCanvasItemMenu(tab.file_path, e, tab.id);
                      } else {
                        openContextMenu(e, [
                          {
                            kind: "item",
                            label: "Close Tab",
                            icon: "×",
                            shortcut: uiSettings().shortcuts.closeTab,
                            onSelect: () => closeTab(tab.id),
                          },
                        ]);
                      }
                    }}
                  >
                    <span class="tab-icon">
                      {tab.kind === "pdf" ? (
                        <AtenasIcon name="pdf" size={14} />
                      ) : tab.kind === "canvas" ? (
                        <AtenasIcon name="canvas" size={14} />
                      ) : tab.kind === "empty" ? (
                        <AtenasIcon name="plus" size={13} />
                      ) : (
                        <UserIcon icon={tab.icon} fallback="note" size={14} />
                      )}
                    </span>
                    <span class="tab-title">
                      {tab.title}
                      {(tab.kind === "note" || tab.kind === "canvas") && tab.dirty
                        ? " •"
                        : ""}
                    </span>
                    <div class="tab-actions">
                      <Show when={tab.kind !== "empty"}>
                        <button
                          class="tab-action-icon"
                          title={
                            splitTabId() === tab.id
                              ? "Close split view"
                              : "Open in split-screen right pane"
                          }
                          onClick={(e) => toggleSplitTab(tab.id, e)}
                        >
                          ◫
                        </button>
                        <button
                          class="tab-action-icon"
                          title="Detach tab into lightweight window"
                          onClick={(e) => void handleDetachTab(tab, e)}
                        >
                          ↗
                        </button>
                      </Show>
                      <button
                        class="tab-close"
                        title={`Close tab (${uiSettings().shortcuts.closeTab})`}
                        onClick={(e) => closeTab(tab.id, e)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                )}
              </For>
              <button
                class="tab-add-btn"
                title={`New empty tab (${uiSettings().shortcuts.newTab})`}
                onClick={() => openEmptyTab()}
              >
                +
              </button>
            </div>

            <div class="topbar-utilities">
              <div class="search-wrap">
                <input
                  ref={searchInputEl}
                  class="search-input"
                  type="text"
                  placeholder={`Search vault (${uiSettings().shortcuts.focusSearch})...`}
                  value={searchQuery()}
                  onInput={(e) => void handleSearch(e.currentTarget.value)}
                />
                <Show when={searchHits().length > 0}>
                  <div class="search-dropdown">
                    <For each={searchHits()}>
                      {(hit) => (
                        <button
                          class="search-hit"
                          onClick={async () => {
                            await openNote(hit.file_path);
                            setSearchQuery("");
                            setSearchHits([]);
                          }}
                        >
                          <div class="search-hit-title">{hit.title}</div>
                          <div class="search-hit-snippet">{hit.snippet}</div>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <StopwatchWidget />
              <span class="status-pill">{statusMsg()}</span>
              <Show when={mainView() === "workspace" && activeTab()?.kind === "note"}>
                <button class="btn-subtle" onClick={() => setSourceMode((v) => !v)}>
                  {sourceMode() ? "Live" : "Source"}
                </button>
              </Show>
              <button
                class="btn-subtle"
                title="Rebuild SQLite index"
                onClick={async () => {
                  const count = await api.rebuildIndex();
                  await refreshSidebar();
                  setStatusMsg(`Rebuilt (${count})`);
                }}
              >
                ↻
              </button>
              <button
                class={`btn-subtle ${rightSidebarOpen() ? "active-toggle" : ""}`}
                title={rightSidebarOpen() ? "Collapse right sidebar" : "Expand right sidebar"}
                onClick={() => setRightSidebarOpen((v) => !v)}
              >
                ◨
              </button>
            </div>
          </header>

          <Show when={mainView() === "home"}>
            <HomeView
              vaultPath={vaultPath()}
              notes={notes()}
              folders={folders()}
              folderIcons={folderIcons()}
              tags={tags()}
              onOpenNote={(p) => void openNote(p)}
              onCreateNote={(folder = "") => {
                setCreateInput("");
                setCreateModal({ kind: "note", parentFolder: folder });
              }}
              onCreateFolder={() => {
                setCreateInput("");
                setCreateModal({ kind: "folder", parentFolder: "" });
              }}
              onPickNoteIcon={(note) =>
                setIconPicker({
                  kind: "note",
                  filePath: note.file_path,
                  title: note.title,
                  current: note.icon,
                })
              }
              onPickFolderIcon={(folderPath) =>
                setIconPicker({
                  kind: "folder",
                  folderPath,
                  current: folderIcons()[folderPath] ?? null,
                })
              }
              onOpenReview={() => setMainView("review")}
              onOpenGraph={() => setMainView("graph")}
              onOpenPdf={() => {
                const firstPdf = pdfs()[0];
                if (firstPdf) {
                  openPdfTab({ filePath: firstPdf, page: 1, resetToFirstPage: true });
                } else {
                  setStatusMsg("Drop a .pdf file in your vault first");
                }
              }}
              onSelectTag={async (tagPath) => {
                setSelectedTag(tagPath);
                setSidebarTab("files");
                await refreshSidebar();
              }}
            />
          </Show>

          <Show when={mainView() === "review"}>
            <ReviewView
              tags={tags()}
              onOpenNote={(p) => void openNote(p)}
              onClose={() => setMainView(activeTab() ? "workspace" : "home")}
            />
          </Show>

          <Show when={mainView() === "graph"}>
            <GraphView
              notes={notes()}
              tagConfig={tagConfig()}
              initialTag={graphInitialTag()}
              onSaveTagConfig={async (cfg) => {
                const saved = await api.saveTagGraphConfig(cfg);
                setTagConfig(saved);
              }}
              onOpenNote={(p) => void openNote(p)}
              onClose={() => {
                setGraphInitialTag(null);
                setMainView(activeTab() ? "workspace" : "home");
              }}
            />
          </Show>

          <Show when={mainView() === "workspace"}>
            <div
              ref={splitWorkspaceEl}
              class={`split-workspace ${splitTab() ? "has-split" : ""}`}
            >
              <div
                class="split-pane split-pane-main"
                style={
                  splitTab()
                    ? { flex: `0 0 ${splitRatio() * 100}%` }
                    : undefined
                }
              >
                <Show
                  when={activeTab() ? activeTabId() : null}
                  keyed
                  fallback={
                    <div class="empty-state">
                      Select a note or PDF from the sidebar, or visit <strong>Home</strong>.
                    </div>
                  }
                >
                  {(id) => renderTabContentById(id)}
                </Show>
              </div>

              <Show when={splitTab() ? splitTabId() : null} keyed>
                {(sId) => {
                  const st = () => tabs().find((t) => t.id === sId);
                  return (
                    <>
                      <div
                        class="resize-handle-vertical split-resize-handle"
                        title="Drag to resize split panes"
                        onPointerDown={startSplitResize}
                      />
                      <div class="split-pane split-pane-right">
                        <div class="split-pane-header">
                          <span class="split-pane-title">
                            {st()?.kind === "pdf" ? (
                              <AtenasIcon name="pdf" size={14} />
                            ) : st()?.kind === "canvas" ? (
                              <AtenasIcon name="canvas" size={14} />
                            ) : (
                              <UserIcon
                                icon={(st() as NoteTab | undefined)?.icon}
                                fallback="note"
                                size={14}
                              />
                            )}{" "}
                            {st()?.title ?? ""}
                          </span>
                          <div class="tab-actions">
                            <button
                              class="tab-action-icon"
                              title="Detach split pane into window"
                              onClick={(e) => {
                                const cur = st();
                                if (cur) void handleDetachTab(cur, e);
                              }}
                            >
                              ↗
                            </button>
                            <button
                              class="tab-close"
                              title="Close split pane"
                              onClick={() => setSplitTabId(null)}
                            >
                              ×
                            </button>
                          </div>
                        </div>
                        {renderTabContentById(sId)}
                      </div>
                    </>
                  );
                }}
              </Show>
            </div>
          </Show>
        </main>

        {/* Collapsible Right Sidebar */}
        <Show when={rightSidebarOpen()}>
          <aside class="right-sidebar">
            <div class="right-sidebar-header">
              <span>Inspector</span>
              <button
                class="icon-ghost-btn"
                title="Collapse right sidebar"
                onClick={() => setRightSidebarOpen(false)}
              >
                »
              </button>
            </div>

            <Show
              when={mainView() === "workspace" && activeTab()?.kind === "note"}
              fallback={
                <div class="right-sidebar-empty">
                  Open a note to inspect its ID, links, and backlinks.
                </div>
              }
            >
              {(() => {
                const cur = () => activeTab() as NoteTab;
                return (
                  <div class="right-sidebar-body">
                    <div class="inspector-section">
                      <div class="links-heading">Note ID</div>
                      <code class="inspector-id-pill" title={cur().file_path}>
                        {cur().note_id}
                      </code>
                    </div>

                    <div class="inspector-section">
                      <div class="links-heading">
                        Outgoing Links ({links().outgoing.length})
                      </div>
                      <For each={links().outgoing}>
                        {(l) => (
                          <button
                            class={`link-row ${l.resolved ? "" : "unresolved"}`}
                            onClick={() =>
                              l.file_path
                                ? void openNote(l.file_path)
                                : void openLinkTarget(l.title)
                            }
                          >
                            {l.resolved ? `→ ${l.title}` : `? ${l.title}`}
                          </button>
                        )}
                      </For>
                    </div>

                    <div class="inspector-section">
                      <div class="links-heading">
                        Backlinks ({links().backlinks.length})
                      </div>
                      <For each={links().backlinks}>
                        {(l) => (
                          <button
                            class="link-row"
                            onClick={() => l.file_path && void openNote(l.file_path)}
                          >
                            ← {l.title}
                          </button>
                        )}
                      </For>
                    </div>
                  </div>
                );
              })()}
            </Show>
          </aside>
        <div
          class="resize-handle-vertical"
          title="Drag to resize sidebar"
          onPointerDown={startLeftSidebarResize}
        />
        </Show>
      </div>

      <Show when={createModal()}>
        {(modal) => (
          <div class="modal-backdrop" onClick={() => setCreateModal(null)}>
            <form
              class="modal-card"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => void submitCreateModal(e)}
            >
              <div class="modal-title">
                {modal().kind === "folder"
                  ? "New Folder"
                  : modal().kind === "canvas"
                    ? "New Mind Map / Canvas (.canvas)"
                    : modal().kind === "rename-folder"
                      ? `Rename Folder "${(modal() as { kind: "rename-folder"; currentName: string }).currentName}"`
                      : modal().kind === "rename-note"
                        ? `Rename Note "${(modal() as { kind: "rename-note"; currentTitle: string }).currentTitle}"`
                        : modal().kind === "subnote"
                          ? `New Sub-note under "${(modal() as { kind: "subnote"; parentNote: NoteSummary }).parentNote.title}"`
                          : "New Page"}
              </div>
              <Show
                when={
                  (modal().kind === "note" ||
                    modal().kind === "folder" ||
                    modal().kind === "canvas") &&
                  (modal() as { parentFolder: string }).parentFolder
                }
              >
                <div class="modal-subtitle">
                  Inside: {(modal() as { parentFolder: string }).parentFolder}/
                </div>
              </Show>
              <input
                class="modal-input"
                type="text"
                autofocus
                placeholder={
                  modal().kind === "folder"
                    ? "e.g. 20-Projects or physics/quantum"
                    : modal().kind === "rename-folder" || modal().kind === "rename-note"
                      ? "Enter new name..."
                      : "e.g. Gradient Descent"
                }
                value={createInput()}
                onInput={(e) => setCreateInput(e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Escape" && setCreateModal(null)}
              />
              <div class="modal-actions">
                <button type="button" class="btn" onClick={() => setCreateModal(null)}>
                  Cancel
                </button>
                <button type="submit" class="btn btn-primary">
                  {modal().kind === "rename-folder" || modal().kind === "rename-note"
                    ? "Rename"
                    : "Create"}
                </button>
              </div>
            </form>
          </div>
        )}
      </Show>

      <Show when={citeModal()}>
        {(cm) => {
          const filteredNotes = () => {
            const q = cm().query.trim().toLowerCase();
            return notes()
              .filter(
                (n) =>
                  n.note_id !== cm().tab.note_id &&
                  (!q ||
                    n.title.toLowerCase().includes(q) ||
                    n.file_path.toLowerCase().includes(q))
              )
              .slice(0, 40);
          };
          const toggleTitle = (title: string) => {
            setCiteModal((prev) => {
              if (!prev) return null;
              const exists = prev.selectedTitles.includes(title);
              return {
                ...prev,
                selectedTitles: exists
                  ? prev.selectedTitles.filter((t) => t !== title)
                  : [...prev.selectedTitles, title],
              };
            });
          };
          return (
            <div class="modal-backdrop" onClick={() => setCiteModal(null)}>
              <form
                class="modal-card cite-modal-card"
                onClick={(e) => e.stopPropagation()}
                onSubmit={(e) => submitCiteModal(e)}
              >
                <div class="modal-title"><AtenasIcon name="quote" size={15} /> Insert Citation</div>
                <label class="cite-field-label">
                  Cited text fragment (leave empty to insert page link(s) only)
                </label>
                <textarea
                  class="modal-input cite-fragment-input"
                  rows={2}
                  placeholder="Optional text fragment to highlight and cite..."
                  value={cm().fragment}
                  onInput={(e) =>
                    setCiteModal((prev) =>
                      prev ? { ...prev, fragment: e.currentTarget.value } : null
                    )
                  }
                />
                <Show when={cm().fragment.trim().length > 0}>
                  <div class="cite-align-row">
                    <span>Alignment:</span>
                    {(["inline", "left", "center", "right"] as const).map((al) => (
                      <button
                        type="button"
                        class={`btn btn-sm ${cm().align === al ? "btn-primary" : ""}`}
                        onClick={() =>
                          setCiteModal((prev) => (prev ? { ...prev, align: al } : null))
                        }
                      >
                        {al}
                      </button>
                    ))}
                  </div>
                </Show>
                <label class="cite-field-label">
                  Reference pages ({cm().selectedTitles.length} selected)
                </label>
                <input
                  class="modal-input"
                  type="text"
                  autofocus
                  placeholder="Search pages to cite..."
                  value={cm().query}
                  onInput={(e) =>
                    setCiteModal((prev) =>
                      prev ? { ...prev, query: e.currentTarget.value } : null
                    )
                  }
                />
                <div class="cite-picker-list">
                  <For each={filteredNotes()}>
                    {(n) => {
                      const checked = () => cm().selectedTitles.includes(n.title);
                      return (
                        <button
                          type="button"
                          class={`picker-item ${checked() ? "selected" : ""}`}
                          onClick={() => toggleTitle(n.title)}
                        >
                          <span class="picker-item-icon"><AtenasIcon name={checked() ? "checkbox-on" : "checkbox-off"} size={14} /></span>
                          <span class="picker-item-icon"><UserIcon icon={n.icon} fallback="note" size={14} /></span>
                          <span class="picker-item-label">{n.title}</span>
                        </button>
                      );
                    }}
                  </For>
                </div>
                <div class="modal-actions">
                  <button type="button" class="btn" onClick={() => setCiteModal(null)}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    class="btn btn-primary"
                    disabled={cm().selectedTitles.length === 0}
                  >
                    Insert Citation
                  </button>
                </div>
              </form>
            </div>
          );
        }}
      </Show>

      <Show when={mirrorModal()}>
        {(mm) => (
          <div class="modal-backdrop" onClick={() => setMirrorModal(null)}>
            <form
              class="modal-card"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => void submitMirrorModal(e)}
            >
              <div class="modal-title">
                {mm().kind === "note"
                  ? `⇄ Mirror Page "${(mm() as { title: string }).title}"`
                  : `⇄ Mirror Folder "${(mm() as { sourceFolder: string }).sourceFolder}"`}
              </div>
              <div class="modal-subtitle">
                Creates a bidirectionally synchronized copy in another domain folder.
              </div>
              <label class="cite-field-label">Target parent folder</label>
              <select
                class="modal-input"
                value={mm().targetFolder}
                onChange={(e) =>
                  setMirrorModal((prev) =>
                    prev ? { ...prev, targetFolder: e.currentTarget.value } : null
                  )
                }
              >
                <option value="">(Vault Root)</option>
                <For each={folders()}>
                  {(f) => <option value={f}>{f}</option>}
                </For>
              </select>
              <Show when={mm().kind === "note"}>
                <label class="cite-field-label">Mirror page title</label>
                <input
                  class="modal-input"
                  type="text"
                  value={(mm() as { newTitle: string }).newTitle}
                  onInput={(e) =>
                    setMirrorModal((prev) =>
                      prev && prev.kind === "note"
                        ? { ...prev, newTitle: e.currentTarget.value }
                        : prev
                    )
                  }
                />
              </Show>
              <div class="modal-actions">
                <button type="button" class="btn" onClick={() => setMirrorModal(null)}>
                  Cancel
                </button>
                <button type="submit" class="btn btn-primary">
                  Create Synchronized Mirror
                </button>
              </div>
            </form>
          </div>
        )}
      </Show>

      <Show when={imageUrlModal()}>
        {(im) => (
          <div class="modal-backdrop" onClick={() => setImageUrlModal(null)}>
            <form
              class="modal-card"
              onClick={(e) => e.stopPropagation()}
              onSubmit={(e) => {
                e.preventDefault();
                const m = imageUrlModal();
                if (!m) return;
                const u = m.url.trim();
                if (!/^https?:\/\/\S+/i.test(u)) return;
                const alt = m.alt.trim() || "image";
                insertAtCursorOrAppend(m.tab, `\n\n![${alt}](${u})\n\n`);
                setImageUrlModal(null);
              }}
            >
              <div class="modal-title"><AtenasIcon name="image" size={15} /> Insert Image from URL</div>
              <label class="cite-field-label">Image URL</label>
              <input
                class="modal-input"
                type="url"
                autofocus
                placeholder="https://example.com/diagram.png"
                value={im().url}
                onInput={(e) =>
                  setImageUrlModal((prev) =>
                    prev ? { ...prev, url: e.currentTarget.value } : null
                  )
                }
              />
              <label class="cite-field-label">Alt text (optional)</label>
              <input
                class="modal-input"
                type="text"
                placeholder="Description..."
                value={im().alt}
                onInput={(e) =>
                  setImageUrlModal((prev) =>
                    prev ? { ...prev, alt: e.currentTarget.value } : null
                  )
                }
              />
              <div class="modal-actions">
                <button
                  type="button"
                  class="btn"
                  onClick={() => setImageUrlModal(null)}
                >
                  Cancel
                </button>
                <button type="submit" class="btn btn-primary">
                  Insert Image
                </button>
              </div>
            </form>
          </div>
        )}
      </Show>

      <Show when={tableModal()}>
        {(tm) => {
          const activeCols = () => tm().hoverCols || tm().cols;
          const activeRows = () => tm().hoverRows || tm().rows;
          const insertTable = (cols: number, rows: number) => {
            const md = createEmptyMarkdownTable(cols, rows);
            insertAtCursorOrAppend(tm().tab, `\n\n${md}\n\n`);
            setTableModal(null);
          };
          return (
            <div class="modal-backdrop" onClick={() => setTableModal(null)}>
              <form
                class="modal-card table-modal-card"
                onClick={(e) => e.stopPropagation()}
                onSubmit={(e) => {
                  e.preventDefault();
                  insertTable(tm().cols, tm().rows);
                }}
              >
                <div class="modal-title">▦ Insert Markdown Table</div>
                <div class="modal-subtitle">
                  Hover & click the grid or enter dimensions ({activeCols()} cols × {activeRows()} rows)
                </div>
                <div
                  class="table-grid-picker"
                  onMouseLeave={() =>
                    setTableModal((prev) =>
                      prev ? { ...prev, hoverCols: 0, hoverRows: 0 } : null
                    )
                  }
                >
                  <For each={[1, 2, 3, 4, 5, 6]}>
                    {(r) => (
                      <div class="table-grid-row">
                        <For each={[1, 2, 3, 4, 5, 6, 7, 8]}>
                          {(c) => (
                            <button
                              type="button"
                              class={`table-grid-cell ${
                                c <= activeCols() && r <= activeRows() ? "active" : ""
                              }`}
                              onMouseEnter={() =>
                                setTableModal((prev) =>
                                  prev ? { ...prev, hoverCols: c, hoverRows: r } : null
                                )
                              }
                              onClick={() => insertTable(c, r)}
                              title={`${c} × ${r}`}
                            />
                          )}
                        </For>
                      </div>
                    )}
                  </For>
                </div>
                <div class="table-dims-row">
                  <label>
                    <span>Columns</span>
                    <input
                      class="modal-input"
                      type="number"
                      min={1}
                      max={12}
                      value={tm().cols}
                      onInput={(e) =>
                        setTableModal((prev) =>
                          prev
                            ? {
                                ...prev,
                                cols: Math.max(
                                  1,
                                  Math.min(12, Number(e.currentTarget.value) || 1)
                                ),
                              }
                            : null
                        )
                      }
                    />
                  </label>
                  <label>
                    <span>Rows</span>
                    <input
                      class="modal-input"
                      type="number"
                      min={1}
                      max={30}
                      value={tm().rows}
                      onInput={(e) =>
                        setTableModal((prev) =>
                          prev
                            ? {
                                ...prev,
                                rows: Math.max(
                                  1,
                                  Math.min(30, Number(e.currentTarget.value) || 1)
                                ),
                              }
                            : null
                        )
                      }
                    />
                  </label>
                </div>
                <div class="modal-actions">
                  <button
                    type="button"
                    class="btn"
                    onClick={() => setTableModal(null)}
                  >
                    Cancel
                  </button>
                  <button type="submit" class="btn btn-primary">
                    Insert {tm().cols} × {tm().rows} Table
                  </button>
                </div>
              </form>
            </div>
          );
        }}
      </Show>

      <Show when={aiReviewModal()}>
        {(rm) => (
          <AiNoteReviewModal
            noteId={rm().tab.note_id}
            filePath={rm().tab.file_path}
            noteTitle={rm().tab.title}
            selectedExcerpt={rm().excerpt}
            initialTab={rm().initialTab}
            onInsertIntoNote={(snippet) => insertAtCursorOrAppend(rm().tab, snippet)}
            onClose={() => setAiReviewModal(null)}
          />
        )}
      </Show>

      <Show when={iconPicker()}>
        {(picker) => (
          <IconPicker
            title={
              picker().kind === "folder"
                ? (picker() as { folderPath: string }).folderPath
                : (picker() as { title: string }).title
            }
            currentIcon={picker().current}
            onSelect={(ic) => void handleIconSelected(ic)}
            onClose={() => setIconPicker(null)}
          />
        )}
      </Show>

      <Show when={coverPicker()}>
        {(picker) => (
          <CoverPicker
            noteId={picker().noteId}
            currentCover={picker().current}
            onSelect={(cv) => void handleCoverSelected(cv)}
            onClose={() => setCoverPicker(null)}
          />
        )}
      </Show>

      <Show when={showSettings()}>
        <SettingsModal
          uiSettings={uiSettings()}
          onUpdateUiSettings={updateUiSettings}
          onClose={() => setShowSettings(false)}
        />
      </Show>

      <Show when={tagColorModal()}>
        {(tc) => (
          <div class="modal-backdrop" onClick={() => setTagColorModal(null)}>
            <div class="modal-card" onClick={(e) => e.stopPropagation()}>
              <div class="modal-title">Tag Color</div>
              <div class="tag-color-preview-wrap">
                <span
                  class="tag-color-preview-pill"
                  style={{
                    "border-color": tc().color,
                    color: tc().color,
                  }}
                >
                  <span
                    class="ctx-color-swatch"
                    style={{ background: tc().color }}
                  />
                  #{tc().tagPath}
                </span>
              </div>
              <div class="tag-palette-mini" style={{ gap: "8px", "margin-bottom": "10px" }}>
                <For each={TAG_PALETTE}>
                  {(c) => (
                    <button
                      type="button"
                      class={`marker-dot ${tc().color === c ? "selected" : ""}`}
                      style={{ background: c, width: "22px", height: "22px" }}
                      onClick={() => setTagColorModal({ ...tc(), color: c })}
                    />
                  )}
                </For>
              </div>
              <div class="accent-picker-row">
                <input
                  type="color"
                  class="accent-color-input"
                  value={tc().color}
                  onInput={(e) =>
                    setTagColorModal({ ...tc(), color: e.currentTarget.value })
                  }
                />
                <span class="accent-hex">{tc().color}</span>
              </div>
              <div class="modal-actions">
                <button
                  type="button"
                  class="btn"
                  onClick={() => setTagColorModal(null)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  class="btn btn-primary"
                  onClick={async () => {
                    await saveTagColor(tc().tagPath, tc().color);
                    setTagColorModal(null);
                  }}
                >
                  Apply Color
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>

      <Show when={contextMenu()}>
        {(menu) => (
          <ContextMenu menu={menu()} onClose={() => setContextMenu(null)} />
        )}
      </Show>

      <Show when={tabDrag()}>
        {(drag) => (
          <div
            class={`tab-drag-ghost ${drag().outsideBar && drag().canDetach ? "tear-off" : ""}`}
            style={{
              left: `${drag().x + 14}px`,
              top: `${drag().y + 14}px`,
            }}
          >
            <div class="tab-drag-ghost-head">
              <span>{drag().icon}</span>
              <span class="tab-drag-ghost-title">{drag().title}</span>
            </div>
            <Show when={drag().outsideBar && drag().canDetach}>
              <div class="tab-drag-ghost-hint">
                ↗ Release to detach into new window
              </div>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
