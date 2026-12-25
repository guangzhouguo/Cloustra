import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { SessionDetail } from '../shared/types.js';
import { sessionItemKey, type SessionSyncResponse } from '../shared/session-sync.js';

import {shareSessionReads} from './shared-session-read.js';
export {shareSessionReads} from './shared-session-read.js';

interface Snapshot {
  key: string;
  cursor: string;
  detail: SessionDetail;
  fingerprint: string;
  bytes: number;
  expiresAt: number;
  revision?: number;
}
interface Options {
  revision?:(id:string)=>number;
  read: (threadId: string, limit: number, signal?:AbortSignal) => Promise<SessionDetail>;
  maxEntries?: number;
  maxBytes?: number;
  ttlMs?: number;
  now?: () => number;
}

/** Keeps bounded, immutable baselines so each phone can advance from its own cursor. */
export class SessionSync {
  private snapshots = new Map<string, Snapshot>();
  private newest = new Map<string, Snapshot>();
  private superseded = new Set<string>();
  private readonly loadShared: ReturnType<typeof shareSessionReads<string,Snapshot>>;
  private bytes = 0;
  constructor(private options: Options) {
    this.loadShared=shareSessionReads((_app,id,limit,signal)=>this.load(id,limit,JSON.stringify([id,limit]),signal),options.revision);
  }

  hasLiveBaseline(threadId:string,limit:number,cursor:string){
    const entry=this.snapshots.get(cursor);
    return !!entry&&entry.expiresAt>this.now()&&entry.key===JSON.stringify([threadId,limit])
      &&entry.detail.session.provider==='codex'&&!entry.detail.session.archived
      &&entry.detail.workspace?.source!=='saved';
  }
  // Only the live socket can reuse a cursor, after successful journal
  // continuation. A normal read still consults the authoritative history.
  resumeNative(threadId:string,limit:number,cursor:string){
    if(!this.options.revision||!this.hasLiveBaseline(threadId,limit,cursor))return;
    const entry=this.snapshots.get(cursor)!;
    if(entry!==this.newest.get(entry.key)||entry.revision!==this.options.revision(threadId))return;
    return {type:'unchanged' as const,cursor,observedAt:entry.detail.observedAt};
  }
  private now() { return (this.options.now ?? Date.now)(); }
  private remove(cursor: string) {
    const entry = this.snapshots.get(cursor);
    if (!entry) return;
    this.bytes -= entry.bytes;
    if (this.newest.get(entry.key) === entry) this.newest.delete(entry.key);
    this.superseded.delete(cursor);
    this.snapshots.delete(cursor);
  }
  private prune() {
    const now = this.now();
    // Expiry follows insertion order. Evict redundant versions before another session's only base.
    for (const [cursor, entry] of this.snapshots) {
      if (entry.expiresAt > now) break;
      this.remove(cursor);
    }
    while (this.snapshots.size > (this.options.maxEntries ?? 512) || this.bytes > (this.options.maxBytes ?? 32 * 1024 * 1024)) {
      const cursor = this.superseded.values().next().value ?? this.snapshots.keys().next().value;
      if (!cursor) break;
      this.remove(cursor);
    }
  }
  private async load(threadId: string, limit: number, key: string, signal:AbortSignal): Promise<Snapshot> {
      const revision=this.options.revision?.(threadId);
      const source=await this.options.read(threadId, limit,signal);signal.throwIfAborted();
      const detail = structuredClone(source);
      if (detail.session.id !== threadId) throw new Error('会话同步返回了不同的会话。');
      // An unreadable source is not evidence of an empty conversation, even
      // when this process no longer retains the phone's earlier baseline.
      if (detail.coverage === 'unknown' && detail.totalItems === null && detail.items.length === 0) {
        throw Object.assign(new Error('本地会话历史暂不可读取，请稍后重试。'), { status: 503 });
      }
      // Only this field is generated on every read. Source turn timestamps
      // are meaningful metadata and must remain part of the comparison.
      const { observedAt: _observedAt, ...content } = detail;
      const serialized = JSON.stringify(content);
      const fingerprint = createHash('sha256').update(serialized).digest('hex');
      this.prune();
      const previous = this.newest.get(key);
      if (previous?.fingerprint === fingerprint) {
        previous.revision=revision;
        return { ...previous, detail };
      }
      const entry: Snapshot = { key, revision, cursor: randomBytes(24).toString('base64url'), detail, fingerprint,
        bytes: Buffer.byteLength(serialized), expiresAt: this.now() + (this.options.ttlMs ?? 5 * 60 * 1000) };
      if (entry.bytes > (this.options.maxBytes ?? 32 * 1024 * 1024)) return entry;
      if (previous) this.superseded.add(previous.cursor);
      this.newest.set(key, entry);
      this.snapshots.set(entry.cursor, entry);
      this.bytes += entry.bytes;
      this.prune();
      return entry;
  }
  async read(threadId: string, limit: number, cursor?: string, textAppends = false,signal?:AbortSignal): Promise<SessionSyncResponse> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('Invalid session sync limit');
    const key = JSON.stringify([threadId, limit]);
    this.prune();
    const baseline = cursor ? this.snapshots.get(cursor) : undefined;
    const current = await this.loadShared('session',threadId,limit,signal);
    const snapshot = (): SessionSyncResponse => ({ type: 'snapshot', cursor: current.cursor, detail: structuredClone(current.detail) });
    if (!baseline || baseline.key !== key || baseline.expiresAt <= this.now()) return snapshot();
    const oldKeys = baseline.detail.items.map(sessionItemKey);
    const order = current.detail.items.map(sessionItemKey);
    if (new Set(oldKeys).size !== oldKeys.length || new Set(order).size !== order.length) return snapshot();
    if (baseline.fingerprint === current.fingerprint) return { type: 'unchanged', cursor: baseline.cursor, observedAt: current.detail.observedAt };
    const before = new Map(baseline.detail.items.map(item => [sessionItemKey(item), item]));
    const after = new Set(order);
    const { items, ...meta } = current.detail;
    const upserts: SessionDetail['items'] = [], appends = [];
    for (const item of items) {
      const key = sessionItemKey(item), prior = before.get(key);
      if (isDeepStrictEqual(prior, item)) continue;
      // The cursor identifies the base. Offsets count UTF-16 units on both ends.
      if (textAppends && prior && prior.text.length >= 64 && item.text.length > prior.text.length
          && item.text.startsWith(prior.text) && isDeepStrictEqual({...prior, text:item.text}, item)) {
        appends.push({key, from:prior.text.length, text:item.text.slice(prior.text.length)});
      } else upserts.push(item);
    }
    return { type: 'delta', cursor: current.cursor, baseCursor: baseline.cursor, meta: structuredClone(meta), order,
      upserts: structuredClone(upserts), ...(appends.length ? {appends} : {}),
      removed: oldKeys.filter(key => !after.has(key)) };
  }
}
