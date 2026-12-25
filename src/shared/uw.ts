import type { ModelId, SessionImage, SessionItem, SessionSummary } from './types.js';

// Includes history lookup and the renderer's bounded 90-second Office conversion.
export const UW_ARTIFACT_READ_MS = 115_000;
export type UwTaskStatus = 'queued' | 'thinking' | 'dispatching' | 'waiting' | 'submitted' | 'needs_input' | 'completed' | 'failed' | 'stopped';
export interface UwRequest { requestId: string; text: string; attachmentIds?: string[] }
export interface UwTask {
  id: string; requestId: string; threadId: string; text: string; attachmentIds: string[];
  model: ModelId; status: UwTaskStatus; round: number; deliveryRequestId: string | null;
  turnId: string | null; error: string | null; createdAt: string; updatedAt: string;
}
export interface UwMessage {
  id: string; threadId: string; taskId: string; role: 'user' | 'assistant' | 'system';
  text: string; attachmentIds: string[]; sourceTurnId: string | null; createdAt: string;
  documentId?: string;
  textTruncated?:boolean; textUrl?:string;
  images?: SessionImage[];
  source?: { turnId: string; items: SessionItem[]; truncated?:boolean; originalUrl?:string };
}
export interface UwView {
  modelSource?:{scope:'managed'|'personal'|'project'|'session';model:string;name?:string;reminder?:boolean};
  threadId: string; messages: UwMessage[]; tasks: UwTask[];
  canSend: boolean; reason: string; session?: SessionSummary;
  messagePage?:{before:string|null;hasMore:boolean}; taskPage?:{before:string|null;hasMore:boolean}; activeTaskCount?:number;
}
export type UwDecision = { kind: 'send' | 'finish' | 'ask' | 'open'; message: string };
export interface UwDecisionInput {
  task: UwTask;
  history: Array<Pick<UwMessage, 'role' | 'text'>>;
  original: { title: string; cwd: string; text: string; coverageNote: string };
  results: Array<{ round: number; turnId: string; status: string; text: string }>;
}
export interface UwDriver { decide(input: UwDecisionInput): Promise<UwDecision>; close(): Promise<void> }
export type UwDriverFactory = (options: { projectRoot: string; cwd?: string; dataDir: string; model: ModelId; connection?: import('./model-service.js').ModelConnection }) => Promise<UwDriver>;

export interface UwPdfPreview {
  kind?: 'pdf' | 'docx' | 'pptx' | 'xlsx';
  id: string; sourceItemId: string; name: string; sourceLabel: string; pageCount: number | null;
  pages: Array<{ page: number; url: string }>;
  originalUrl?: string; error?: string;
}
