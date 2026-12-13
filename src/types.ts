export interface NoteSummary {
  note_id: string;
  parent_note_id: string | null;
  icon: string | null;
  cover: string | null;
  sync_group: string | null;
  sync_primary: boolean;
  file_path: string;
  title: string;
  mtime: number;
  tags: string[];
}

export interface NoteDocument {
  note_id: string;
  parent_note_id: string | null;
  icon: string | null;
  cover: string | null;
  sync_group: string | null;
  sync_primary: boolean;
  file_path: string;
  title: string;
  tags: string[];
  content: string;
}

export interface SearchHit {
  note_id: string;
  file_path: string;
  title: string;
  block_id: string;
  snippet: string;
}

export interface TagCount {
  tag_path: string;
  count: number;
}

export interface LinkItem {
  note_id: string | null;
  file_path: string | null;
  title: string;
  edge_type: string;
  resolved: boolean;
}

export interface NoteLinks {
  outgoing: LinkItem[];
  backlinks: LinkItem[];
}

export interface OpenVaultResult {
  vault_path: string;
  indexed_count: number;
}

export interface SaveNoteResult {
  note_id: string;
  title: string;
}

export interface PastedImageResult {
  rel_aux_path: string;
  abs_path: string;
}

export interface OpenTab {
  note_id: string;
  parent_note_id: string | null;
  icon: string | null;
  cover: string | null;
  sync_group: string | null;
  sync_primary: boolean;
  file_path: string;
  title: string;
  tags: string[];
  content: string;
  dirty: boolean;
}

export interface FsrsConfig {
  desired_retention: number;
  maximum_interval: number;
  weights: number[];
  enable_short_term: boolean;
}

export interface AiConfig {
  provider: string;
  model: string;
  base_url: string;
  system_prompt: string;
  temperature: number;
}

export interface PdfConfig {
  pdfium_lib_path: string;
  ocr_models_dir: string;
  ocr_engine: "paddleocr" | "marker" | string;
  python_path: string;
  ocr_lang: string;
  ocr_use_gpu: boolean;
}

export interface VaultSettings {
  fsrs: FsrsConfig;
  ai: AiConfig;
  pdf: PdfConfig;
  key_configured: boolean;
}

export interface CardItem {
  card_id: string;
  local_key: string;
  front_md: string;
  back_md: string;
  suspended: boolean;
  is_ai?: boolean;
}

export interface CardGroupState {
  group_id: string;
  stale: boolean;
  cards: CardItem[];
}

export interface CardRecord {
  card_id: string;
  note_id: string | null;
  source_block_id: string | null;
  local_key: string;
  prompt_hash: string;
  front_md: string;
  back_md: string;
  state: number;
  due_timestamp: number;
  last_review_timestamp: number | null;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  suspended: boolean;
  is_ai?: boolean;
  orphaned_at: number | null;
}

export interface AiAgent {
  id: string;
  name: string;
  provider: string;
  model: string;
  prompt: string;
}

export interface HiddenAiReview {
  id: string;
  agent_id: string;
  agent_name: string;
  provider: string;
  model: string;
  instructions: string;
  output_md: string;
  created_at: number;
}

export interface DueCard {
  card: CardRecord;
  note_title: string;
  file_path: string;
  preview_intervals_secs: [number, number, number, number];
}

export interface BrowseCard {
  card: CardRecord;
  group_id: string;
  note_title: string;
  file_path: string;
}

export interface DailyCount {
  label: string;
  count: number;
}

export interface SrsStats {
  total_cards: number;
  due_now: number;
  new_count: number;
  learning_count: number;
  review_count: number;
  relearning_count: number;
  suspended_count: number;
  total_reviews: number;
  reviews_today: number;
  retention_rate: number;
  avg_stability_days: number;
  avg_difficulty: number;
  avg_duration_ms: number;
  streak_days: number;
  rating_counts: [number, number, number, number];
  daily_reviews: DailyCount[];
  upcoming_due: DailyCount[];
}

export interface GraphNode {
  id: string;
  label: string;
  file_path: string | null;
  resolved: boolean;
  primary_tag: string | null;
  tags: string[];
  avg_retrievability: number | null;
  card_count: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  edge_type: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface PdfPageLink {
  rect: [number, number, number, number];
  target_page: number;
}

export interface PdfPageDim {
  width: number;
  height: number;
  links?: PdfPageLink[];
}

export interface PdfBookmarkItem {
  title: string;
  page: number | null;
  children: PdfBookmarkItem[];
}

export interface PdfDocInfo {
  file_path: string;
  page_count: number;
  pages: PdfPageDim[];
  bookmarks?: PdfBookmarkItem[];
}

export interface PdfCropResult {
  directive: string;
  rel_aux_path: string;
  abs_path: string;
}

export interface PdfOcrResult {
  text: string;
  source: string;
}

export interface PdfTextSpan {
  text: string;
  rect: [number, number, number, number];
}

export interface PdfOcrManifest {
  file_path: string;
  engine: "paddleocr" | "marker" | string;
  status: "running" | "completed" | "partial" | "cancelled" | "error" | string;
  page_count: number;
  pages_completed: number;
  markdown_path: string | null;
  error: string | null;
  updated_at: number;
}

export interface PdfOcrProgressEvent {
  file_path: string;
  engine: string;
  page: number;
  total: number;
  percent: number;
  message: string;
}

export interface PdfOcrCompleteEvent {
  file_path: string;
  engine: string;
  page_count: number;
  markdown_path: string | null;
}

export interface PdfOcrErrorEvent {
  file_path: string;
  error: string;
}

export interface PdfOcrEnvStatus {
  python_executable: string;
  python_version: string | null;
  paddleocr_available: boolean;
  marker_available: boolean;
  error: string | null;
}

export interface PdfDeepLinkTarget {
  filePath: string;
  page: number;
  highlightRect?: [number, number, number, number];
  resetToFirstPage?: boolean;
}

export interface PdfAnnotation {
  id: string;
  kind: "highlight" | "textbox";
  page: number;
  rect?: [number, number, number, number];
  x?: number;
  y?: number;
  width?: number;
  text?: string;
  color: string;
}

export interface PdfTab {
  kind: "pdf";
  id: string;
  file_path: string;
  title: string;
  page: number;
  highlightRect?: [number, number, number, number];
}

export interface NoteTab extends OpenTab {
  kind: "note";
  id: string;
}

export type CanvasSide = "top" | "right" | "bottom" | "left";
export type CanvasEnd = "none" | "arrow";

export interface CanvasNodeBase {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface CanvasTextNode extends CanvasNodeBase {
  type: "text";
  text: string;
}

export interface CanvasFileNode extends CanvasNodeBase {
  type: "file";
  file: string;
  subpath?: string;
}

export interface CanvasLinkNode extends CanvasNodeBase {
  type: "link";
  url: string;
}

export interface CanvasGroupNode extends CanvasNodeBase {
  type: "group";
  label?: string;
  background?: string;
  backgroundStyle?: "cover" | "ratio" | "repeat";
}

export type CanvasNode =
  | CanvasTextNode
  | CanvasFileNode
  | CanvasLinkNode
  | CanvasGroupNode;

export interface CanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toNode: string;
  toSide?: CanvasSide;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
}

export interface JsonCanvasData {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

export interface CanvasTab {
  kind: "canvas";
  id: string;
  file_path: string;
  title: string;
  content: string;
  dirty: boolean;
}

export interface EmptyTab {
  kind: "empty";
  id: string;
  title: string;
}

export type WorkspaceTab = NoteTab | PdfTab | CanvasTab | EmptyTab;

export interface TagGraphConfig {
  custom_tags: string[];
  tag_colors: Record<string, string>;
  line_style: "solid" | "dashed" | "curved";
  link_distance: number;
  charge_strength: number;
}
