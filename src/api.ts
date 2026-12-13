import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  AiAgent,
  AiConfig,
  BrowseCard,
  CardGroupState,
  CardRecord,
  DueCard,
  FsrsConfig,
  GraphData,
  HiddenAiReview,
  NoteDocument,
  NoteLinks,
  NoteSummary,
  OpenVaultResult,
  PastedImageResult,
  PdfAnnotation,
  PdfConfig,
  PdfCropResult,
  PdfDocInfo,
  PdfOcrEnvStatus,
  PdfOcrManifest,
  PdfOcrResult,
  PdfTextSpan,
  SaveNoteResult,
  SearchHit,
  SrsStats,
  TagCount,
  TagGraphConfig,
  VaultSettings,
} from "./types";

export type PtyOutputEvent =
  | { kind: "Data"; payload: number[] }
  | { kind: "Exit"; payload: number }
  | { kind: "Error"; payload: string };

export const api = {
  getDefaultVaultPath: () => invoke<string>("get_default_vault_path"),

  openVault: (vaultPath: string) =>
    invoke<OpenVaultResult>("open_vault", { vaultPath }),

  pickVaultDirectory: async (): Promise<string | null> => {
    const selected = await open({ directory: true, multiple: false });
    return typeof selected === "string" ? selected : null;
  },

  listNotes: (tagPrefix?: string | null) =>
    invoke<NoteSummary[]>("list_notes", { tagPrefix: tagPrefix ?? null }),

  listFolders: () => invoke<string[]>("list_folders"),

  createFolder: (folderPath: string) =>
    invoke<string>("create_folder", { folderPath }),

  openFolderBaseNote: (folderPath: string) =>
    invoke<string>("open_folder_base_note", { folderPath }),

  renameFolder: (folderPath: string, newName: string) =>
    invoke<string>("rename_folder", { folderPath, newName }),

  deleteFolder: (folderPath: string) =>
    invoke<void>("delete_folder", { folderPath }),

  renameNote: (filePath: string, newName: string) =>
    invoke<NoteDocument>("rename_note", { filePath, newName }),

  createSubnote: (parentNoteId: string, parentFilePath: string, title: string) =>
    invoke<NoteSummary>("create_subnote", {
      parentNoteId,
      parentFilePath,
      title,
    }),

  updateNoteTags: (filePath: string, tags: string[]) =>
    invoke<NoteDocument>("update_note_tags", { filePath, tags }),

  updateNoteIcon: (filePath: string, icon: string | null) =>
    invoke<NoteDocument>("update_note_icon", { filePath, icon }),

  updateNoteCover: (filePath: string, cover: string | null) =>
    invoke<NoteDocument>("update_note_cover", { filePath, cover }),

  updateNoteParent: (filePath: string, parentNoteId: string | null) =>
    invoke<NoteDocument>("update_note_parent", { filePath, parentNoteId }),

  getFolderIcons: () => invoke<Record<string, string>>("get_folder_icons"),

  setFolderIcon: (folderPath: string, icon: string | null) =>
    invoke<Record<string, string>>("set_folder_icon", { folderPath, icon }),

  listTags: () => invoke<TagCount[]>("list_tags"),

  readNote: (filePath: string) =>
    invoke<NoteDocument>("read_note", { filePath }),

  createNote: (filePath: string, title: string) =>
    invoke<NoteSummary>("create_note", { filePath, title }),

  saveNote: (filePath: string, content: string) =>
    invoke<SaveNoteResult>("save_note", { filePath, content }),

  deleteNote: (filePath: string) =>
    invoke<void>("delete_note", { filePath }),

  moveVaultItem: (sourcePath: string, isFolder: boolean, targetFolder: string) =>
    invoke<string>("move_vault_item", { sourcePath, isFolder, targetFolder }),

  createMirrorNote: (
    sourceFilePath: string,
    targetFolder: string,
    newTitle?: string | null
  ) =>
    invoke<NoteSummary>("create_mirror_note", {
      sourceFilePath,
      targetFolder,
      newTitle: newTitle ?? null,
    }),

  createMirrorFolder: (sourceFolder: string, targetParentFolder: string) =>
    invoke<string>("create_mirror_folder", {
      sourceFolder,
      targetParentFolder,
    }),

  setSyncPrimary: (filePath: string) =>
    invoke<void>("set_sync_primary", { filePath }),

  pasteImage: (noteId: string, bytes: Uint8Array) =>
    invoke<PastedImageResult>("paste_image", {
      noteId,
      bytes: Array.from(bytes),
    }),

  resolveAuxAssetUrl: async (noteId: string, relAuxPath: string): Promise<string> => {
    const absPath = await invoke<string>("resolve_aux_asset_path", {
      noteId,
      relAuxPath,
    });
    return convertFileSrc(absPath);
  },

  searchVault: (query: string) =>
    invoke<SearchHit[]>("search_vault", { query }),

  getNoteLinks: (noteId: string) =>
    invoke<NoteLinks>("get_note_links", { noteId }),

  rebuildIndex: () => invoke<number>("rebuild_index"),

  // Phase 2: Code runner & PTY supervisor
  createAuxCodeFile: (noteId: string, lang: string) =>
    invoke<string>("create_aux_code_file", { noteId, lang }),

  readAuxFile: (noteId: string, relPath: string) =>
    invoke<string>("read_aux_file", { noteId, relPath }),

  writeAuxFile: (noteId: string, relPath: string, content: string) =>
    invoke<void>("write_aux_file", { noteId, relPath, content }),

  runCodeBlock: (
    params: {
      tabId: string;
      blockId: string;
      noteId: string;
      relCodePath: string;
      lang: string;
      mode?: string;
      flags?: string;
    },
    onEvent: (ev: PtyOutputEvent) => void
  ) => {
    const channel = new Channel<PtyOutputEvent>();
    channel.onmessage = onEvent;
    return invoke<void>("run_code_block", {
      tabId: params.tabId,
      blockId: params.blockId,
      noteId: params.noteId,
      relCodePath: params.relCodePath,
      lang: params.lang,
      mode: params.mode ?? null,
      flags: params.flags ?? null,
      onEvent: channel,
    });
  },

  stopCodeBlock: (tabId: string, blockId: string) =>
    invoke<void>("stop_code_block", { tabId, blockId }),

  stopTabProcesses: (tabId: string) =>
    invoke<void>("stop_tab_processes", { tabId }),

  writePtyInput: (tabId: string, blockId: string, data: string) =>
    invoke<void>("write_pty_input", { tabId, blockId, data }),

  resizePty: (tabId: string, blockId: string, cols: number, rows: number) =>
    invoke<void>("resize_pty", { tabId, blockId, cols, rows }),

  setWindowFocus: (focused: boolean) =>
    invoke<void>("set_window_focus", { focused }),

  // Phase 3: Settings (FSRS + Secure Keyring AI), Cards, Review & Graph
  getSettings: () => invoke<VaultSettings>("get_settings"),

  saveSettings: (fsrs: FsrsConfig, ai: AiConfig, pdf?: PdfConfig) =>
    invoke<VaultSettings>("save_settings", { fsrs, ai, pdf: pdf ?? null }),

  setAiApiKey: (provider: string, apiKey: string) =>
    invoke<boolean>("set_ai_api_key", { provider, apiKey }),

  getAiKeyStatus: (provider: string) =>
    invoke<boolean>("get_ai_key_status", { provider }),

  deleteAiApiKey: (provider: string) =>
    invoke<boolean>("delete_ai_api_key", { provider }),

  createCardGroup: (noteId: string) =>
    invoke<string>("create_card_group", { noteId }),

  getCardGroupState: (noteId: string, filePath: string, groupId: string) =>
    invoke<CardGroupState>("get_card_group_state", {
      noteId,
      filePath,
      groupId,
    }),

  addManualCard: (
    noteId: string,
    groupId: string,
    frontMd: string,
    backMd: string,
    isAi?: boolean
  ) =>
    invoke<CardGroupState>("add_manual_card", {
      noteId,
      groupId,
      frontMd,
      backMd,
      isAi: isAi ?? null,
    }),

  updateCard: (
    noteId: string,
    groupId: string,
    cardId: string,
    frontMd: string,
    backMd: string,
    isAi?: boolean
  ) =>
    invoke<CardGroupState>("update_card", {
      noteId,
      groupId,
      cardId,
      frontMd,
      backMd,
      isAi: isAi ?? null,
    }),

  deleteCard: (noteId: string, groupId: string, cardId: string) =>
    invoke<CardGroupState>("delete_card", {
      noteId,
      groupId,
      cardId,
    }),

  moveCard: (
    fromNoteId: string,
    fromGroupId: string,
    cardId: string,
    toNoteId: string,
    toFilePath: string
  ) =>
    invoke<CardGroupState>("move_card", {
      fromNoteId,
      fromGroupId,
      cardId,
      toNoteId,
      toFilePath,
    }),

  syncCardGroupLlm: (noteId: string, filePath: string, groupId: string) =>
    invoke<CardGroupState>("sync_card_group_llm", {
      noteId,
      filePath,
      groupId,
    }),

  getDueCards: (tagPrefix?: string | null) =>
    invoke<DueCard[]>("get_due_cards", { tagPrefix: tagPrefix ?? null }),

  listAllCards: (tagPrefix?: string | null) =>
    invoke<BrowseCard[]>("list_all_cards", { tagPrefix: tagPrefix ?? null }),

  setCardSuspended: (noteId: string, cardId: string, suspended: boolean) =>
    invoke<boolean>("set_card_suspended", { noteId, cardId, suspended }),

  getSrsStats: (tagPrefix?: string | null) =>
    invoke<SrsStats>("get_srs_stats", { tagPrefix: tagPrefix ?? null }),

  submitCardReview: (cardId: string, rating: number, durationMs: number) =>
    invoke<CardRecord>("submit_card_review", { cardId, rating, durationMs }),

  getGraphData: () => invoke<GraphData>("get_graph_data"),

  // Phase 4: Native PDFium Reader, Cropping & Dual-Path OCR
  listPdfs: () => invoke<string[]>("list_pdfs"),

  openPdf: (filePath: string) => invoke<PdfDocInfo>("open_pdf", { filePath }),

  renderPdfPage: (filePath: string, page: number, widthPx: number) =>
    invoke<ArrayBuffer>("render_pdf_page", { filePath, page, widthPx }),

  cropPdfRegion: (
    noteId: string,
    filePath: string,
    page: number,
    rect: [number, number, number, number]
  ) =>
    invoke<PdfCropResult>("crop_pdf_region", {
      noteId,
      filePath,
      page,
      rect,
    }),

  resolvePdfCropUrl: async (
    noteId: string,
    filePath: string,
    page: number,
    rect: [number, number, number, number]
  ): Promise<string> => {
    const absPath = await invoke<string>("resolve_pdf_crop_image", {
      noteId,
      filePath,
      page,
      rect,
    });
    return convertFileSrc(absPath);
  },

  ocrPdfRegion: (
    filePath: string,
    page: number,
    rect: [number, number, number, number],
    mode: "text" | "latex"
  ) => invoke<PdfOcrResult>("ocr_pdf_region", { filePath, page, rect, mode }),

  getPdfPageTextSpans: (
    filePath: string,
    page: number,
    sourceMode?: "auto" | "native" | "ocr"
  ) =>
    invoke<PdfTextSpan[]>("get_pdf_page_text_spans", {
      filePath,
      page,
      sourceMode: sourceMode ?? null,
    }),

  checkPdfOcrEnv: (pythonPath?: string) =>
    invoke<PdfOcrEnvStatus>("check_pdf_ocr_env", {
      pythonPath: pythonPath ?? null,
    }),

  startPdfOcr: (filePath: string, engine?: "paddleocr" | "marker", force?: boolean) =>
    invoke<PdfOcrManifest>("start_pdf_ocr", {
      filePath,
      engine: engine ?? null,
      force: force ?? false,
    }),

  cancelPdfOcr: (filePath: string) =>
    invoke<void>("cancel_pdf_ocr", { filePath }),

  getPdfOcrStatus: (filePath: string) =>
    invoke<PdfOcrManifest | null>("get_pdf_ocr_status", { filePath }),

  exportPdfOcrNote: (filePath: string) =>
    invoke<NoteSummary>("export_pdf_ocr_note", { filePath }),

  getPdfAnnotations: (filePath: string) =>
    invoke<PdfAnnotation[]>("get_pdf_annotations", { filePath }),

  savePdfAnnotations: (filePath: string, annotations: PdfAnnotation[]) =>
    invoke<void>("save_pdf_annotations", { filePath, annotations }),

  getTagGraphConfig: () => invoke<TagGraphConfig>("get_tag_graph_config"),

  saveTagGraphConfig: (config: TagGraphConfig) =>
    invoke<TagGraphConfig>("save_tag_graph_config", { config }),

  createTag: (tagPath: string, color?: string | null) =>
    invoke<TagGraphConfig>("create_tag", {
      tagPath,
      color: color ?? null,
    }),

  deleteTag: (tagPath: string) =>
    invoke<TagGraphConfig>("delete_tag", { tagPath }),

  detachTabWindow: (
    kind: "note" | "pdf" | "canvas",
    filePath: string,
    title: string,
    page?: number
  ) =>
    invoke<void>("detach_tab_window", {
      kind,
      filePath,
      title,
      page: page ?? null,
    }),

  listCanvases: () => invoke<string[]>("list_canvases"),

  createCanvas: (relPath: string) => invoke<string>("create_canvas", { relPath }),

  readCanvas: (filePath: string) => invoke<string>("read_canvas", { filePath }),

  saveCanvas: (filePath: string, content: string) =>
    invoke<void>("save_canvas", { filePath, content }),

  deleteCanvas: (filePath: string) =>
    invoke<void>("delete_canvas", { filePath }),

  listAiAgents: () => invoke<AiAgent[]>("list_ai_agents"),

  saveAiAgent: (agent: AiAgent) =>
    invoke<AiAgent[]>("save_ai_agent", { agent }),

  deleteAiAgent: (agentId: string) =>
    invoke<AiAgent[]>("delete_ai_agent", { agentId }),

  listHiddenAiReviews: (noteId: string) =>
    invoke<HiddenAiReview[]>("list_hidden_ai_reviews", { noteId }),

  deleteHiddenAiReview: (noteId: string, reviewId: string) =>
    invoke<HiddenAiReview[]>("delete_hidden_ai_review", { noteId, reviewId }),

  runAiNoteReview: (params: {
    noteId: string;
    filePath: string;
    agentId: string;
    instructions: string;
    excerpt?: string | null;
  }) =>
    invoke<HiddenAiReview>("run_ai_note_review", {
      noteId: params.noteId,
      filePath: params.filePath,
      agentId: params.agentId,
      instructions: params.instructions,
      excerpt: params.excerpt ?? null,
    }),

  runAiPrompt: (params: {
    provider: string;
    model: string;
    prompt: string;
    systemPrompt?: string | null;
  }) =>
    invoke<string>("run_ai_prompt", {
      provider: params.provider,
      model: params.model,
      prompt: params.prompt,
      systemPrompt: params.systemPrompt ?? null,
    }),

  onVaultChanged: (cb: () => void): Promise<UnlistenFn> =>
    listen("vault:changed", () => cb()),

  onNoteUpdated: (
    cb: (payload: { file_path: string; note_id: string }) => void
  ): Promise<UnlistenFn> =>
    listen<{ file_path: string; note_id: string }>("vault:note-updated", (e) =>
      cb(e.payload)
    ),
};
