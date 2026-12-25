export type ModelId = string;
export type Coverage = 'complete' | 'partial' | 'visible' | 'unknown';
export interface SessionUsage {
  contextWindow: number | null;
  contextUsed: number | null;
  lastInputTokens: number | null;
  lastOutputTokens: number | null;
  cumulativeTokens: number | null;
  observedAt: string | null;
  source: string;
  note: string;
}
// Older clients dereference detail.usage even when the panel is closed.
export const EMPTY_SESSION_USAGE: SessionUsage = Object.freeze({
  contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null,
  cumulativeTokens: null, observedAt: null, source: '', note: '',
});
export interface SessionTurn {
  id: string;
  status: 'inProgress' | 'completed' | 'interrupted' | 'failed' | 'unknown';
  /** Native ordering, used to keep stale responses from undoing read receipts. */
  ordinal?: number;
  completedAt?: string;
  /** Native terminal timestamp, including failure/interruption when provided. */
  endedAt?: string;
}
export interface SessionSummary {
  id: string;
  sourceId?: string;
  provider: 'codex' | 'chatgpt' | 'harness' | 'zcode' | 'antigravity' | 'deepseek';
  title: string;
  cwd: string;
  model: string | null;
  updatedAt: string;
  archived: boolean;
  state: string;
  stateSource: string;
  latestTurn?: SessionTurn | null;
  /** Latest finished assistant reply in a Server session, including while the next turn runs. */
  lastCompletedTurn?: SessionTurn | null;
  /** Last complete UW interaction count; absent until the host has checked it. */
  pendingInteractionCount?: number;
  capabilities: { read: boolean; send: boolean; interrupt: boolean; steerTarget?: string; reason?: string };
}
export interface SessionPage {
  items: SessionSummary[];
  total: number;
  offset: number;
  limit: number;
  scope: string;
  observedAt: string;
}
export interface ActivityStep {
  kind: 'read' | 'search' | 'list' | 'command' | 'agent' | 'edit' | 'tool';
  label: string;
  fileName?: string;
  filePath?: string;
}
export interface SessionImage {
  pending?: boolean;
  thumbnail?: boolean;
  id: string;
  name: string;
  url?: string;
  sourceUrl?: string;
  unavailable?: boolean;
}
/** Adapter-only references. The HTTP image projector removes these locators. */
export interface SessionImageSource {
  id: string;
  name: string;
  path: string;
  sourceUrl?: string;
  encoding?: 'image-data-url' | 'codex-history-image';
  /** Adapter-only attestation: this image belongs to the verified native fork prefix. */
  inheritedForThreadId?:string;
  /** Server-only coordinates for an image embedded in the native history DB. */
  locator?: { threadId: string; turnId: string; itemId: string; contentIndex: number; kind?: 'generated' };
}
export interface RoomReplyContext {
  sourceMessageId:string;
  sourceQuestion:string;
  sourceAt:string;
  sourceSeq?:number;
  taskId:string;
  appSessionId:string|null;
  executorTitle:string;
  excerpts:Array<{id:string;sourceTitle:string;role:'user'|'assistant'|'reference';text:string}>;
}
export interface SessionItem {
  roomReplyContext?:RoomReplyContext;
  /** Explicit bounded saved-record preview, with authorized complete public JSON. */
  recordUrl?:string;
  id: string;
  /** Native turn identity; pair with id within the selected session. */
  turnId?: string;
  /** Native user-message client ID, shared with submission receipts. */
  clientRequestId?: string;
  /** A history page starts with a follow-up to an earlier input in this native turn. */
  continuesTurn?: true;
  /** Client presentation only. An explicit state may precede the remote receipt. */
  receiptPending?: {imageCount:number;state?:'sending'|'confirming'|'received'|'failed';error?:string;historyConfirmed?:boolean};
  /** Explicit native assistant phase; never inferred from text or message order. */
  assistantPhase?: 'commentary' | 'final';
  /** Native async choice prompts, preserving source item identity. */
  asyncQuestions?: Array<{title:string;options:string[]|null}>;
  /** Authoritative native turn metadata, when the source provides it. */
  turnStatus?: 'inProgress' | 'completed' | 'interrupted' | 'failed';
  turnStartedAt?: string;
  turnCompletedAt?: string;
  turnDurationMs?: number;
  /** Persisted update ordinal, when supplied by the source. */
  revision?: number;
  role: 'user' | 'assistant' | 'tool' | 'system';
  text: string;
  /** Original user text retained by the HTTP display projection when wrappers are hidden. */
  sourceText?: string;
  imageSources?: SessionImageSource[];
  images?: SessionImage[];
  hasUnshownAttachments?: boolean;
  kind: string;
  timestamp: string | null;
  /** Allowlisted source activity state; absence means unavailable or unknown. */
  activityStatus?: 'inProgress' | 'completed' | 'failed' | 'declined';
  /** Safe, bounded native activity description; never raw commands or arguments. */
  activityLabel?: string;
  /** Safe individual native actions, preserving file order within a tool call. */
  activitySteps?: ActivityStep[];
  /** One-level HTTP presentation group; the original records remain available. */
  activityItems?: SessionItem[];
  /** Command executions only. Never inferred from arbitrary tool output. */
  exitCode?: number;
  /** Safe display warning; does not contain the unreadable source content. */
  readWarning?: 'unreadable' | 'truncated' | 'attachment';
}
export interface NativeActivity {
  threadId:string;turnId:string|null;
  phase:'working'|'thinking'|'compacting'|'executing'|'responding'|'approval'|'input'|'reconnecting'|'retrying'|'failed';
  observedAt:string;
}
export interface SessionDetail {
  /** Verified in the desktop list for this native ID and directory, independent of delivery. */
  desktopIndex?:'indexed'|'pending';
  /** A draft selection or the last model reported by the bound native session. */
  antigravityModel?:string;
  zcodeModel?:{model:string;reasoningLevel?:string};
  /** Default for this workspace session. A turn may specify a different setting. */
  zcodeAccess?:import('./agent-connection.js').ZCodeTurnSettings['access'];
  /** Live native history can identify our own sends across snapshots. */
  historyRequestIds?:boolean;
  /** Original native transport and Mini source binding have separate lifecycles. */
  nativeInference?: {source:'owner-brain'|'group-pool';binding:'same-process'|'needs-restore'};
  workspace?:{sessionId:string;projectId:string;source:'live'|'saved';recordUrl?:string};
  /** Older-history boundary for this bounded recent snapshot; absent on older hosts. */
  historyPage?: {before:string|null;hasMore:boolean};
  nativeActivity?:NativeActivity|null;
  session: SessionSummary;
  items: SessionItem[];
  /** Latest native turn from the same history snapshot, including turns with no items.
   * Missing or null means lifecycle state cannot be established. */
  latestTurn?: SessionTurn | null;
  coverage: Coverage;
  coverageNote: string;
  totalItems: number | null;
  usage: SessionUsage;
  observedAt: string;
}
export interface SessionHistoryPage {
  threadId:string;
  items:SessionItem[];
  nextCursor:string|null;
  hasMore:boolean;
  observedAt:string;
}
export interface SystemSnapshot {
  displayName?: string | null;
  hostname: string;
  platform: string;
  architecture: string;
  uptimeSeconds: number;
  cpuCount: number;
  loadAverage: number[];
  totalMemory: number;
  freeMemory: number;
  appRoot: string;
  observedAt: string;
}
export interface AdapterStatus {
  id: string;
  name: string;
  status: 'ready' | 'partial' | 'unavailable';
  description: string;
}
export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
}
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  text: string;
  createdAt: string;
  taskId: string | null;
  attachments?: Attachment[];
  sequence?: number;
  textTruncated?: boolean;
  textUrl?: string;
}
export interface TaskRecord {
  id: string;
  requestId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  title: string;
  model: ModelId;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}
export interface ButlerSettings {
  modelService?: import('./model-service.js').ModelServiceCapability;
  model: ModelId;
  baseUrl: string;
  credentialConfigured: boolean;
  runtime: string;
}
export interface Bootstrap {
  roomDirectoryRevision?:string;
  agentControl?: {enabled:boolean;experimental:true};
  csrfToken: string;
  settings: ButlerSettings;
  system: SystemSnapshot;
  adapters: AdapterStatus[];
  messages: ChatMessage[];
  messagePage?: {before:string|null;hasMore:boolean};
  tasks: TaskRecord[];
  applications?: ApplicationInfo[];
}
export type ApplicationId = 'butler' | 'chatgpt' | 'codex' | 'zcode' | 'paint';
export interface ApplicationInfo {
  id: ApplicationId;
  name: string;
  description: string;
  mode: 'butler' | 'official-web' | 'local-sessions' | 'drawing';
  installed: boolean;
  localHistory: boolean;
  canLaunchOriginal?: boolean;
  officialUrl?: string;
  connectionNote: string;
}
export interface ChatRequest {
  requestId: string;
  text: string;
  model: ModelId;
  attachmentIds?: string[];
}
