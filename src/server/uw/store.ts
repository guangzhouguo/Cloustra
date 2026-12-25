import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { ModelId } from '../../shared/types.js';
import type { UwDecision, UwDecisionInput, UwMessage, UwRequest, UwTask, UwTaskStatus } from '../../shared/uw.js';

type TaskRow = Omit<UwTask, 'attachmentIds'> & { attachmentIds: string; dispatchText: string | null; dispatchAttempted: number };
type MessageRow = Omit<UwMessage, 'attachmentIds' | 'documentId'> & { attachmentIds: string; documentId: string | null };
export type UwResult = UwDecisionInput['results'][number];
const active = "('queued','thinking','dispatching','waiting')";
const conflict = () => Object.assign(new Error('同一请求编号不能用于不同会话或内容。'), { status: 409 });
function publicTask(row: TaskRow): UwTask {
  const { dispatchText: _text, dispatchAttempted: _attempted, ...task } = row;
  return { ...task, attachmentIds: JSON.parse(row.attachmentIds) as string[] };
}

/** UW owns only its task ledger. Native Codex delivery state remains in CodexDeliveryStore. */
export class UwStore {
  private readonly db: DatabaseSync;
  private closed = false;
  // All task rows are written through this store. This is an invalidation
  // counter only: a rolled-back transaction can cause one extra scan.
  private revision = 0;
  get reconciliationRevision(): number { return this.revision; }

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS uw_tasks (
        id TEXT PRIMARY KEY, requestId TEXT NOT NULL UNIQUE, threadId TEXT NOT NULL,
        text TEXT NOT NULL, attachmentIds TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL,
        round INTEGER NOT NULL DEFAULT 0, deliveryRequestId TEXT, turnId TEXT, error TEXT,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, dispatchText TEXT,
        dispatchAttempted INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS uw_tasks_thread ON uw_tasks(threadId);
      CREATE TABLE IF NOT EXISTS uw_messages (
        id TEXT PRIMARY KEY, threadId TEXT NOT NULL, taskId TEXT NOT NULL, role TEXT NOT NULL,
        text TEXT NOT NULL, attachmentIds TEXT NOT NULL, sourceTurnId TEXT, createdAt TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS uw_messages_thread ON uw_messages(threadId);
      CREATE TABLE IF NOT EXISTS uw_decisions (
        id INTEGER PRIMARY KEY, taskId TEXT NOT NULL, round INTEGER NOT NULL, kind TEXT NOT NULL,
        text TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS uw_results (
        taskId TEXT NOT NULL, round INTEGER NOT NULL, turnId TEXT NOT NULL, status TEXT NOT NULL,
        text TEXT NOT NULL, PRIMARY KEY(taskId,round));`);
    const columns=new Set(this.db.prepare('PRAGMA table_info(uw_messages)').all().map(row=>row.name));
    if(!columns.has('documentId'))this.db.exec('ALTER TABLE uw_messages ADD COLUMN documentId TEXT');
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  /** A full Harness turn may have executed tools before its final reply. Never
   * replay its unknown outcome after restart; untouched queued work is safe. */
  interruptThinking():void {
    for(const row of this.db.prepare("SELECT * FROM uw_tasks WHERE status='thinking'").all() as unknown as TaskRow[]){
      this.finish(publicTask(row),'needs_input','服务重启中断了此任务，工具可能已经执行。请核对结果后再决定是否继续；未自动重跑。');
    }
  }

  get(id: string): UwTask | null {
    const row = this.db.prepare('SELECT * FROM uw_tasks WHERE id=?').get(id) as unknown as TaskRow | undefined;
    return row ? publicTask(row) : null;
  }

  prior(threadId: string, request: UwRequest): UwTask | null {
    const row = this.db.prepare('SELECT * FROM uw_tasks WHERE requestId=?').get(request.requestId) as unknown as TaskRow | undefined;
    if (!row) return null;
    if (row.threadId !== threadId || row.text !== request.text || row.attachmentIds !== JSON.stringify(request.attachmentIds ?? [])) throw conflict();
    return publicTask(row);
  }

  create(threadId: string, request: UwRequest, model: ModelId): UwTask {
    return this.transaction(() => {
      const existing = this.prior(threadId, request);
      if (existing) return existing;
      const id = randomUUID();
      const now = new Date().toISOString();
      this.db.prepare(`INSERT INTO uw_tasks
        (id,requestId,threadId,text,attachmentIds,model,status,round,createdAt,updatedAt)
        VALUES(?,?,?,?,?,?,'queued',0,?,?)`)
        .run(id, request.requestId, threadId, request.text, JSON.stringify(request.attachmentIds ?? []), model, now, now);
      this.revision++;
      const task = this.get(id)!;
      this.addMessage(task, 'user', request.text, request.attachmentIds ?? []);
      return task;
    });
  }

  update(id: string, changes: Partial<Pick<UwTask, 'status' | 'turnId' | 'error'>>): UwTask {
    const current = this.get(id);
    if (!current) throw new Error('云舱任务不存在。');
    const next = { ...current, ...changes, updatedAt: new Date().toISOString() };
    this.db.prepare('UPDATE uw_tasks SET status=?,turnId=?,error=?,updatedAt=? WHERE id=?')
      .run(next.status, next.turnId, next.error, next.updatedAt, id);
    this.revision++;
    return next;
  }

  listTasks(threadId: string): UwTask[] {
    return (this.db.prepare('SELECT * FROM uw_tasks WHERE threadId=? ORDER BY rowid DESC LIMIT 100')
      .all(threadId) as unknown as TaskRow[]).map(publicTask);
  }
  notificationStates(){return this.db.prepare("SELECT t.id,t.threadId,t.status,t.round,t.updatedAt,t.rowid AS ordinal,EXISTS(SELECT 1 FROM uw_messages m WHERE m.taskId=t.id AND m.role='assistant' AND length(trim(m.text))>0) AS hasResult FROM uw_tasks t").all().map(row=>({id:String(row.id),sessionId:String(row.threadId),status:String(row.status),round:Number(row.round),updatedAt:String(row.updatedAt),ordinal:Number(row.ordinal),hasResult:!!row.hasResult}));}

  listMessages(threadId: string): UwMessage[] {
    return (this.db.prepare('SELECT * FROM uw_messages WHERE threadId=? ORDER BY rowid DESC LIMIT 300')
      .all(threadId) as unknown as MessageRow[]).reverse().map(({documentId,...row}) => ({ ...row, attachmentIds: JSON.parse(row.attachmentIds) as string[],...(documentId?{documentId}:{}) }));
  }

  /** Display reads use row identities; model/receipt readers above retain raw text. */
  displayMessages(threadId:string,before?:string,limit=100):{items:UwMessage[];before:string|null;hasMore:boolean} {
    const boundary=before?this.db.prepare('SELECT rowid FROM uw_messages WHERE id=? AND threadId=?').get(before,threadId):null;
    if(before&&!boundary)throw Object.assign(Error('UW 分页位置不属于此会话。'),{status:404});
    const rows=this.db.prepare('SELECT * FROM uw_messages WHERE threadId=? AND rowid<? ORDER BY rowid DESC LIMIT ?').all(threadId,boundary?.rowid??Number.MAX_SAFE_INTEGER,limit+1) as unknown as MessageRow[];
    const items=rows.slice(0,limit).reverse().map(({documentId,...row})=>({...row,attachmentIds:JSON.parse(row.attachmentIds) as string[],...(documentId?{documentId}:{})}));
    return {items,before:rows.length>limit?items[0]?.id??null:null,hasMore:rows.length>limit};
  }
  displayTasks(threadId:string,before?:string) {
    const boundary=before?this.db.prepare('SELECT rowid FROM uw_tasks WHERE id=? AND threadId=?').get(before,threadId):null;
    if(before&&!boundary)throw Object.assign(Error('UW 任务分页位置不属于此会话。'),{status:404});
    const rows=(this.db.prepare('SELECT * FROM uw_tasks WHERE threadId=? AND rowid<? ORDER BY rowid DESC LIMIT 101').all(threadId,boundary?.rowid??Number.MAX_SAFE_INTEGER) as unknown as TaskRow[]).map(publicTask);
    const items:UwTask[]=[];let bytes=0;for(const row of rows.slice(0,100)){const size=Buffer.byteLength(JSON.stringify(row));if(bytes+size>1024*1024){if(!items.length)throw Object.assign(Error('UW 任务记录过大。'),{status:413});break;}items.push(row);bytes+=size;}
    return {items,before:rows.length>items.length?items.at(-1)?.id??null:null,hasMore:rows.length>items.length};
  }
  activeTaskCount(threadId:string):number {return Number(this.db.prepare(`SELECT count(*) AS count FROM uw_tasks WHERE threadId=? AND status IN ${active}`).get(threadId)?.count??0);}
  displayMessage(threadId:string,id:string):UwMessage|null {
    const row=this.db.prepare('SELECT * FROM uw_messages WHERE threadId=? AND id=?').get(threadId,id) as unknown as MessageRow|undefined;
    if(!row)return null;const {documentId,...rest}=row;return {...rest,attachmentIds:JSON.parse(row.attachmentIds) as string[],...(documentId?{documentId}:{})};
  }

  referenceHistory(threadId: string, taskId: string, includeTask:(id:string)=>boolean=()=>true): Array<Pick<UwMessage, 'role' | 'text'>> {
    // Task insertion order is authoritative even when several requests share a timestamp.
    // Include late replies to earlier tasks, but never goals belonging to later queued tasks.
    return (this.db.prepare(`SELECT m.role,m.text,m.taskId FROM uw_messages m JOIN uw_tasks t ON t.id=m.taskId
      WHERE m.threadId=? AND t.threadId=? AND t.rowid <= (SELECT rowid FROM uw_tasks WHERE id=? AND threadId=?)
      ORDER BY m.rowid DESC LIMIT 40`).all(threadId, threadId, taskId, threadId) as unknown as Array<Pick<UwMessage, 'role' | 'text'|'taskId'>>)
      .reverse().filter(message=>includeTask(message.taskId)).map(message => ({ role: message.role, text: message.text.slice(0, 4000) }));
  }

  pendingThreads(): string[] {
    return this.db.prepare(`SELECT DISTINCT threadId FROM uw_tasks WHERE status IN ${active}`).all().map(row => String(row.threadId));
  }

  /** Receipts are observed separately from the work queue; no oldest-N cutoff may starve newer submissions. */
  submittedTasks(): UwTask[] {
    return (this.db.prepare("SELECT * FROM uw_tasks WHERE status='submitted' ORDER BY rowid")
      .all() as unknown as TaskRow[]).map(publicTask);
  }

  next(threadId: string): UwTask | null {
    const row = this.db.prepare(`SELECT * FROM uw_tasks WHERE threadId=? AND status IN ${active} ORDER BY rowid LIMIT 1`)
      .get(threadId) as unknown as TaskRow | undefined;
    return row ? publicTask(row) : null;
  }

  addMessage(task: UwTask, role: UwMessage['role'], text: string, attachmentIds: string[] = [], sourceTurnId: string | null = null, documentId?: string): UwMessage {
    const message: UwMessage = { id: randomUUID(), threadId: task.threadId, taskId: task.id, role, text,
      attachmentIds, sourceTurnId, createdAt: new Date().toISOString(),...(documentId?{documentId}:{}) };
    this.db.prepare('INSERT INTO uw_messages(id,threadId,taskId,role,text,attachmentIds,sourceTurnId,createdAt,documentId) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(message.id, message.threadId, message.taskId, role, text, JSON.stringify(attachmentIds), sourceTurnId, message.createdAt,documentId??null);
    return message;
  }

  /** Persist both the decision and fixed request identity before crossing the delivery boundary. */
  decide(task: UwTask, decision: UwDecision): UwTask {
    return this.transaction(() => {
      const current = this.get(task.id)!;
      if (current.status === 'stopped') return current;
      this.db.prepare('INSERT INTO uw_decisions(taskId,round,kind,text,createdAt) VALUES(?,?,?,?,?)')
        .run(task.id, current.round + (decision.kind === 'send' ? 1 : 0), decision.kind, decision.message, new Date().toISOString());
      if (decision.kind === 'send') {
        this.db.prepare(`UPDATE uw_tasks SET status='dispatching',round=round+1,deliveryRequestId=?,turnId=NULL,
          error=NULL,dispatchText=?,dispatchAttempted=0,updatedAt=? WHERE id=?`)
          .run(randomUUID(), decision.message, new Date().toISOString(), task.id);
        this.revision++;
      } else if(decision.kind==='open') {
        this.update(task.id,{status:'thinking',error:null});
      } else {
        this.update(task.id, { status: decision.kind === 'finish' ? 'completed' : 'needs_input', error: null });
        this.addMessage(current, 'assistant', decision.message, [], current.turnId);
      }
      return this.get(task.id)!;
    });
  }

  dispatch(id: string): { text: string; attempted: boolean } | null {
    const row = this.db.prepare('SELECT dispatchText,dispatchAttempted FROM uw_tasks WHERE id=?').get(id);
    return typeof row?.dispatchText === 'string' ? { text: row.dispatchText, attempted: row.dispatchAttempted === 1 } : null;
  }

  pendingOpen(id:string):string|null {
    const row=this.db.prepare('SELECT kind,text FROM uw_decisions WHERE taskId=? ORDER BY id DESC LIMIT 1').get(id);
    return row?.kind==='open'&&typeof row.text==='string'?row.text:null;
  }

  markAttempted(id: string): void {
    this.db.prepare('UPDATE uw_tasks SET dispatchAttempted=1,updatedAt=? WHERE id=?').run(new Date().toISOString(), id);
    this.revision++;
  }

  results(id: string): UwResult[] {
    return this.db.prepare('SELECT round,turnId,status,text FROM uw_results WHERE taskId=? ORDER BY round').all(id) as unknown as UwResult[];
  }

  saveResult(task: UwTask, status: string, text: string): UwTask {
    return this.transaction(() => {
      this.db.prepare('INSERT OR IGNORE INTO uw_results(taskId,round,turnId,status,text) VALUES(?,?,?,?,?)')
        .run(task.id, task.round, task.turnId!, status, text);
      return this.update(task.id, { status: 'thinking', error: null });
    });
  }

  finish(task: UwTask, status: Extract<UwTaskStatus, 'submitted' | 'completed' | 'failed' | 'needs_input' | 'stopped'>, message: string, documentId?: string): UwTask {
    return this.transaction(() => {
      const current = this.get(task.id)!;
      if (!['queued', 'thinking', 'dispatching', 'waiting'].includes(current.status)) return current;
      const updated = this.update(task.id, { status, error: status === 'failed' || status === 'stopped' ? message : null });
      this.addMessage(updated, status === 'stopped' ? 'system' : 'assistant', message, [], current.turnId,documentId);
      return updated;
    });
  }

  /** A late receipt updates the original acknowledgement without restarting work or adding another reply. */
  settleSubmission(id: string, status: 'completed' | 'needs_input', message: string, turnId?: string): UwTask | null {
    return this.transaction(() => {
      const current = this.get(id);
      if (current?.status !== 'submitted') return null;
      const sourceTurnId = turnId ?? current.turnId;
      const result = this.db.prepare(`UPDATE uw_tasks SET status=?,turnId=?,error=NULL,updatedAt=?
        WHERE id=? AND status='submitted'`)
        .run(status, sourceTurnId, new Date().toISOString(), id);
      if (result.changes === 0) return null;
      this.revision++;
      this.db.prepare(`UPDATE uw_messages SET text=?,sourceTurnId=? WHERE rowid=(
        SELECT rowid FROM uw_messages WHERE taskId=? AND threadId=? AND role='assistant'
        ORDER BY rowid DESC LIMIT 1)`)
        .run(message, sourceTurnId, id, current.threadId);
      return this.get(id)!;
    });
  }

  close(): void { if (!this.closed) { this.closed = true; this.db.close(); } }
}
