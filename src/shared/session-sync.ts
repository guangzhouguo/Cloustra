import type { SessionDetail, SessionItem } from './types.js';

/** Native display only. History paging, exports and model input are independent. */
export const CODEX_RECENT_LIMIT = 20;

export type SessionSyncResponse =
  | { type: 'snapshot'; cursor: string; detail: SessionDetail }
  | { type: 'delta'; cursor: string; baseCursor: string; meta: Omit<SessionDetail, 'items'>; order: string[]; upserts: SessionItem[]; appends?: Array<{key:string;from:number;text:string}>; removed: string[] }
  | { type: 'unchanged'; cursor: string; observedAt: string };

export function sessionItemKey(item: Pick<SessionItem, 'id' | 'turnId'>): string {
  return `${item.turnId ?? ''}:${item.id}`;
}

export type ServerEvent =
  | { type: 'state.changed' }
  | { type: 'directory.changed' }
  | { type: 'session.changed'; app: 'codex'; threadId?: string }
  | { type: 'session.deleted'; app:'codex'; threadId:string }
  | { type: 'documents.changed'; threadId?: string }
  | { type: 'heartbeat' };
