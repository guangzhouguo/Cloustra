import {ItineraryStore} from './itinerary.js';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Attachment, ChatMessage, ChatRequest, ModelId, TaskRecord } from '../shared/types.js';

type UploadReceiptKind = 'codex-images' | 'attachments';
const receiptCutoff = () => new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

export class Store {
  private db: DatabaseSync;
  private closed = false;
  private tripStore?: ItineraryStore;
  get itinerary() {
    return this.tripStore ??= new ItineraryStore(this.db);
  }
  constructor(filename: string) {
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, requestId TEXT UNIQUE NOT NULL, fingerprint TEXT NOT NULL,
        status TEXT NOT NULL, title TEXT NOT NULL, model TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, error TEXT);
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, role TEXT NOT NULL, text TEXT NOT NULL, createdAt TEXT NOT NULL, taskId TEXT, attachments TEXT);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY, name TEXT NOT NULL, mimeType TEXT NOT NULL, size INTEGER NOT NULL, path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS upload_receipts(uploadId TEXT PRIMARY KEY, kind TEXT NOT NULL, attachmentId TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS upload_receipts_created ON upload_receipts(createdAt);`);
    this.pruneUploadReceipts();
  }
  createTask(request: ChatRequest): { task: TaskRecord; created: boolean } {
    const fingerprint = JSON.stringify({ text: request.text, model: request.model, attachmentIds: request.attachmentIds ?? [] });
    const prior = this.db.prepare('SELECT * FROM tasks WHERE requestId=?').get(request.requestId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('同一请求编号不能用于不同内容。');
      return { task: this.taskFrom(prior), created: false };
    }
    const now = new Date().toISOString();
    const task: TaskRecord = { id: randomUUID(), requestId: request.requestId, status: 'queued', title: request.text.slice(0, 100), model: request.model, createdAt: now, updatedAt: now, error: null };
    const attachments = (request.attachmentIds ?? []).map(id => {
      const attachment = this.getAttachment(id);
      if (!attachment) throw new Error('附件不存在，请重新上传。');
      const { path: _, ...publicAttachment } = attachment;
      return publicAttachment;
    });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?)').run(task.id, task.requestId, fingerprint, task.status, task.title, task.model, now, now, null);
      this.addMessage('user', request.text, task.id, attachments);
      this.db.exec('COMMIT');
      return { task, created: true };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  priorTask(request:ChatRequest):TaskRecord|null {
    const row=this.db.prepare('SELECT * FROM tasks WHERE requestId=?').get(request.requestId);if(!row)return null;
    if(row.fingerprint!==JSON.stringify({text:request.text,model:request.model,attachmentIds:request.attachmentIds??[]}))throw new Error('同一请求编号不能用于不同内容。');
    return this.taskFrom(row);
  }
  private taskFrom(row: Record<string, unknown>): TaskRecord {
    const { fingerprint: _, ...task } = row;
    return task as unknown as TaskRecord;
  }
  getTask(id: string): TaskRecord | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
    return row ? this.taskFrom(row) : null;
  }
  listTasks(): TaskRecord[] { return this.db.prepare('SELECT * FROM tasks ORDER BY rowid DESC LIMIT 40').all().map(row => this.taskFrom(row)); }
  notificationStates(){return this.db.prepare("SELECT t.id,t.status,t.updatedAt,t.rowid AS ordinal,EXISTS(SELECT 1 FROM messages m WHERE m.taskId=t.id AND m.role='assistant' AND length(trim(m.text))>0) AS hasResult FROM tasks t").all().map(row=>({id:String(row.id),sessionId:String(row.id),title:'云舱任务',status:String(row.status),updatedAt:String(row.updatedAt),ordinal:Number(row.ordinal),hasResult:!!row.hasResult}));}
  hasActiveTasks():boolean {return !!this.db.prepare("SELECT 1 FROM tasks WHERE status IN ('queued','running') LIMIT 1").get();}
  updateTask(id: string, status: TaskRecord['status'], error: string | null = null): void {
    this.db.prepare('UPDATE tasks SET status=?,error=?,updatedAt=? WHERE id=?').run(status, error, new Date().toISOString(), id);
  }
  recoverInterrupted(): void {
    this.db.prepare("UPDATE tasks SET status='interrupted', error='上次运行已中断，未自动重放。', updatedAt=? WHERE status IN ('queued','running')").run(new Date().toISOString());
  }
  addMessage(role: ChatMessage['role'], text: string, taskId: string | null = null, attachments: Attachment[] = []): ChatMessage {
    const message: ChatMessage = { id: randomUUID(), role, text, createdAt: new Date().toISOString(), taskId, attachments };
    this.db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run(message.id, role, text, message.createdAt, taskId, JSON.stringify(attachments));
    return message;
  }
  listMessages(limit = 200): ChatMessage[] {
    return this.db.prepare('SELECT * FROM (SELECT rowid AS ordinal,* FROM messages ORDER BY rowid DESC LIMIT ?) ORDER BY ordinal').all(limit).map(row => ({
      id: String(row.id), role: row.role as ChatMessage['role'], text: String(row.text), createdAt: String(row.createdAt), taskId: row.taskId as string | null,
      attachments: JSON.parse(String(row.attachments ?? '[]')) as Attachment[],
    }));
  }
  /** Display pages only. Model/tool callers keep listMessages and full text. */
  messagePage(before?:string,limit=200):{items:ChatMessage[];before:string|null;hasMore:boolean} {
    const boundary=before?this.db.prepare('SELECT rowid FROM messages WHERE id=?').get(before):undefined;
    if(before&&!boundary)throw Object.assign(Error('消息分页位置不存在，请刷新。'),{status:404});
    const rows=this.db.prepare(`SELECT rowid AS ordinal,id,role,substr(text,1,32769) AS text,length(text)>32768 AS truncated,createdAt,taskId,attachments FROM messages ${boundary?'WHERE rowid < ?':''} ORDER BY rowid DESC LIMIT ?`).all(...(boundary?[Number(boundary.rowid)]:[]),limit+1);
    const items:ChatMessage[]=[];let bytes=1024;
    for(const row of rows.slice(0,limit)){
      const raw=String(row.text),text=raw.slice(0,32768).replace(/[\uD800-\uDBFF]$/u,'');
      const message:ChatMessage={id:String(row.id),role:row.role as ChatMessage['role'],text,createdAt:String(row.createdAt),taskId:row.taskId as string|null,sequence:Number(row.ordinal),attachments:JSON.parse(String(row.attachments??'[]')),
        ...(row.truncated||raw.length>text.length?{textTruncated:true,textUrl:`/api/messages/${row.id}/text`}:{})};
      const size=Buffer.byteLength(JSON.stringify(message));if(bytes+size>4*1024*1024){if(!items.length)throw Object.assign(Error('消息附件描述过大。'),{status:413});break;}items.push(message);bytes+=size;
    }
    const hasMore=rows.length>items.length;
    return {items:items.reverse(),before:hasMore?items[0]?.id??null:null,hasMore};
  }
  messageText(id:string):string|null {
    const row=this.db.prepare('SELECT text FROM messages WHERE id=?').get(id);return row?String(row.text):null;
  }
  getModel(): ModelId { return (this.db.prepare("SELECT value FROM settings WHERE key='model'").get()?.value as ModelId | undefined) ?? 'deepseek-v4-flash'; }
  setModel(model: ModelId): void { this.db.prepare("INSERT INTO settings VALUES('model',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(model); }
  addAttachment(attachment: Omit<Attachment, 'url'> & { path: string }): Attachment {
    this.db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?)').run(attachment.id, attachment.name, attachment.mimeType, attachment.size, attachment.path);
    const { path: _, ...result } = attachment;
    return { ...result, url: `/api/attachments/${attachment.id}` };
  }
  getAttachment(id: string): (Attachment & { path: string }) | null {
    const row = this.db.prepare('SELECT * FROM attachments WHERE id=?').get(id);
    return row ? { ...(row as unknown as Attachment & { path: string }), url: `/api/attachments/${id}` } : null;
  }
  private pruneUploadReceipts(): void {
    this.db.prepare('DELETE FROM upload_receipts WHERE createdAt < ?').run(receiptCutoff());
    this.db.exec('DELETE FROM upload_receipts WHERE uploadId IN (SELECT uploadId FROM upload_receipts ORDER BY createdAt DESC, rowid DESC LIMIT -1 OFFSET 10000)');
  }
  hasUploadReceipt(uploadId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM upload_receipts WHERE uploadId=? AND createdAt>=?').get(uploadId, receiptCutoff());
  }
  recordUploadReceipt(uploadId: string, kind: UploadReceiptKind, attachmentId: string): void {
    if (!this.getAttachment(attachmentId)) throw new Error('上传结果不存在。');
    this.pruneUploadReceipts();
    // A concurrent upload can finish after the route's collision check. Never
    // replace the first saved result, and never delete either attachment here.
    this.db.prepare('INSERT OR IGNORE INTO upload_receipts VALUES(?,?,?,?)').run(uploadId, kind, attachmentId, new Date().toISOString());
    const saved = this.db.prepare('SELECT kind,attachmentId FROM upload_receipts WHERE uploadId=?').get(uploadId);
    if (saved?.kind !== kind || saved.attachmentId !== attachmentId) throw Object.assign(new Error('此上传编号已使用，请查询原上传结果。'), {status:409});
    this.pruneUploadReceipts();
  }
  getUploadReceipt(uploadId: string, kind: UploadReceiptKind): Attachment | null {
    const receipt = this.db.prepare('SELECT attachmentId FROM upload_receipts WHERE uploadId=? AND kind=? AND createdAt>=?').get(uploadId, kind, receiptCutoff());
    const attachment = receipt ? this.getAttachment(String(receipt.attachmentId)) : null;
    if (!attachment) return null;
    const {path: _, ...result} = attachment;
    return result;
  }
  close(): void { if (!this.closed) { this.db.close(); this.closed = true; } }
}
