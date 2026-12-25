import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type {
  BrowserJob,
  BrowserSnapshot,
  BrowserStart,
  BrowserMessageInput,
  BrowserMessage,
} from "../../shared/browser.js";
import type { BrowserFile } from "./ports.js";
export interface BrowserRecord {
  job: BrowserJob;
  observations: BrowserSnapshot[];
  history: Array<{ role: "user" | "assistant"; text: string }>;
  files: BrowserFile[];
  startModel?: BrowserStart["model"];
}
const conflict = () =>
  Object.assign(Error("请求编号已使用，请核对原任务。"), { status: 409 });
export class BrowserStore {
  private db: DatabaseSync;
  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS browser_jobs(id TEXT PRIMARY KEY,requestId TEXT UNIQUE NOT NULL,record TEXT NOT NULL); CREATE TABLE IF NOT EXISTS browser_receipts(requestId TEXT PRIMARY KEY,jobId TEXT NOT NULL,signature TEXT NOT NULL);",
    );
  }
  record(id: string): BrowserRecord | null {
    const row = this.db
      .prepare("SELECT record FROM browser_jobs WHERE id=?")
      .get(id);
    return row ? this.normalize(JSON.parse(String(row.record))) : null;
  }
  get(id: string): BrowserJob | null {
    return this.record(id)?.job ?? null;
  }
  private normalize(record: BrowserRecord): BrowserRecord {
    const job=record.job;
    job.lastInteractedAt ??= job.updatedAt;
    job.currentTurnId ??= job.requestId;
    if (!job.messages) {
      job.messages=[{id:job.requestId,turnId:job.requestId,role:'user',text:job.request,createdAt:job.createdAt}];
      // Legacy storage only retained a short text history and the final view.
      // Preserve those known texts; never reconstruct missing old cards.
      record.history.forEach((message,index)=>job.messages!.push({id:`legacy-${job.id}-${index}`,turnId:job.requestId,...message,createdAt:job.updatedAt}));
      if(job.view){
        const last=job.messages.at(-1)!;
        const answer={view:structuredClone(job.view),sources:structuredClone(job.sources),artifacts:structuredClone(job.artifacts),searches:structuredClone(job.searches)};
        if(last.role==='assistant' && last.text===job.view.summary)Object.assign(last,answer);
        else job.messages.push({id:`legacy-answer-${job.id}`,turnId:job.requestId,role:'assistant',text:job.view.summary,createdAt:job.updatedAt,...answer});
      }
    }
    return record;
  }
  list(): BrowserJob[] {
    return this.db.prepare("SELECT record FROM browser_jobs ORDER BY COALESCE(json_extract(record,'$.job.lastInteractedAt'),json_extract(record,'$.job.updatedAt')) DESC, rowid DESC")
      .all().map(row=>this.normalize(JSON.parse(String(row.record))).job);
  }
  count(): number {return Number(this.db.prepare('SELECT count(*) AS n FROM browser_jobs').get()!.n);}
  private summaries(offset:number,limit:number):BrowserJob[]{
    return this.db.prepare("SELECT json_remove(json_remove(record,'$.job.messages'),'$.history') AS record FROM browser_jobs ORDER BY COALESCE(json_extract(record,'$.job.lastInteractedAt'),json_extract(record,'$.job.updatedAt')) DESC, rowid DESC LIMIT ? OFFSET ?")
      .all(limit,offset).map(row=>{const job=(JSON.parse(String(row.record)) as BrowserRecord).job;return {...job,view:null,sources:[],artifacts:[],searches:undefined,activity:undefined};});
  }
  recent():BrowserJob[]{return this.summaries(0,10);}
  archive(offset=0,limit=30):BrowserJob[]{return this.summaries(offset,limit);}
  acceptMessage(id:string,input:BrowserMessageInput):BrowserJob{
    const signature=JSON.stringify(['message',input.text,input.model,input.expectedTurnId]);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const record=this.record(id);if(!record)throw Object.assign(Error('会话已过期或不存在。'),{status:404});
      if(this.receipt(input.requestId,id,signature)){this.db.exec('COMMIT');return record.job;}
      if(record.job.currentTurnId!==input.expectedTurnId)throw Object.assign(Error('会话已更新，请读取最新对话后再发送。'),{status:409});
      if(['queued','running'].includes(record.job.status)||record.job.verification)throw Object.assign(Error('请等待当前回合结束，或先停止。'),{status:409});
      this.reserve(input.requestId,id,signature);
      record.startModel ??= record.job.model;
      record.job.messages!.push({id:input.requestId,turnId:input.requestId,role:'user',text:input.text,createdAt:new Date().toISOString()});
      record.job={...record.job,model:input.model,currentTurnId:input.requestId,lastInteractedAt:new Date().toISOString(),status:'queued',view:null,error:null,verification:undefined,step:0,activity:[],plan:[],progress:'等待继续研究'};
      const next=this.save(record);this.db.exec('COMMIT');return next;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  appendUser(id:string,text:string,requestId:string):BrowserJob{
    const record=this.record(id)!;
    record.job.messages!.push({id:requestId,turnId:requestId,role:'user',text,createdAt:new Date().toISOString()});
    record.job.currentTurnId=requestId;record.job.lastInteractedAt=new Date().toISOString();record.job.activity=[];record.job.plan=[];record.job.step=0;
    return this.save(record);
  }
  finishTurn(id:string,text?:string):void{
    const record=this.record(id);if(!record)return;
    const job=record.job;
    if(job.messages!.some(m=>m.role==='assistant'&&m.turnId===job.currentTurnId))return;
    const message:BrowserMessage={id:randomUUID(),turnId:job.currentTurnId!,role:'assistant',text:text??job.view?.summary??job.error??job.progress,createdAt:new Date().toISOString(),
      ...(text===undefined&&job.view?{view:structuredClone(job.view)}:{}),sources:structuredClone(job.sources),artifacts:structuredClone(job.artifacts),searches:structuredClone(job.searches),activity:structuredClone(job.activity)};
    job.messages!.push(message);this.save(record);
  }
  touch(id:string):void{this.update(id,{lastInteractedAt:new Date().toISOString()});}
  pruneExpired(now=Date.now()):BrowserRecord[]{
    const cutoff=new Date(now-30*24*60*60*1000).toISOString();
    const records=this.db.prepare("SELECT record FROM browser_jobs WHERE COALESCE(json_extract(record,'$.job.lastInteractedAt'),json_extract(record,'$.job.updatedAt')) <= ? AND json_extract(record,'$.job.status') NOT IN ('queued','running')").all(cutoff).map(row=>this.normalize(JSON.parse(String(row.record))));
    if(!records.length)return records;
    this.db.exec('BEGIN IMMEDIATE');
    try{for(const record of records){this.db.prepare('DELETE FROM browser_receipts WHERE jobId=?').run(record.job.id);this.db.prepare('DELETE FROM browser_jobs WHERE id=?').run(record.job.id);}this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return records;
  }
  prior(input: BrowserStart): BrowserJob | null {
    const row = this.db
      .prepare("SELECT record FROM browser_jobs WHERE requestId=?")
      .get(input.requestId);
    if (!row) return null;
    const { job, startModel } = this.normalize(JSON.parse(String(row.record)) as BrowserRecord);
    if (job.request !== input.text || (startModel ?? job.model) !== input.model)
      throw conflict();
    return job;
  }
  create(input: BrowserStart): BrowserJob {
    const previous = this.prior(input);
    if (previous) return previous;
    const now = new Date().toISOString();
    const job: BrowserJob = {
      id: randomUUID(),
      requestId: input.requestId,
      request: input.text,
      model: input.model,
      status: "queued",
      step: 0,
      progress: "等待网页助手",
      view: null,
      sources: [],
      artifacts: [],
      error: null,
      createdAt: now,
      updatedAt: now,
      lastInteractedAt: now,
      currentTurnId: input.requestId,
      messages: [{id:input.requestId,turnId:input.requestId,role:"user",text:input.text,createdAt:now}],
      activity: [],
      plan: [],
    };
    this.db
      .prepare("INSERT INTO browser_jobs(id,requestId,record) VALUES(?,?,?)")
      .run(
        job.id,
        job.requestId,
        JSON.stringify({
          job,
          observations: [],
          history: [],
          files: [],
        } satisfies BrowserRecord),
      );
    return job;
  }
  save(record: BrowserRecord): BrowserJob {
    record.job.updatedAt = new Date().toISOString();
    this.db
      .prepare("UPDATE browser_jobs SET record=? WHERE id=?")
      .run(JSON.stringify(record), record.job.id);
    return record.job;
  }
  update(id: string, changes: Partial<BrowserJob>): BrowserJob {
    const record = this.record(id);
    if (!record)
      throw Object.assign(Error("网页任务不存在。"), { status: 404 });
    record.job = {
      ...record.job,
      ...changes,
      id: record.job.id,
      requestId: record.job.requestId,
    };
    return this.save(record);
  }
  receipt(requestId: string, jobId: string, signature: string): boolean {
    const row = this.db
      .prepare("SELECT jobId,signature FROM browser_receipts WHERE requestId=?")
      .get(requestId);
    if (!row) return false;
    if (row.jobId !== jobId || row.signature !== signature) throw conflict();
    return true;
  }
  reserve(requestId: string, jobId: string, signature: string): void {
    if (this.receipt(requestId, jobId, signature)) return;
    this.db
      .prepare(
        "INSERT INTO browser_receipts(requestId,jobId,signature) VALUES(?,?,?)",
      )
      .run(requestId, jobId, signature);
  }
  recover(): void {
    for (const row of this.db
      .prepare("SELECT record FROM browser_jobs")
      .all()) {
      const record = this.normalize(JSON.parse(String(row.record)) as BrowserRecord);
      if(record.job.status==='waiting'&&record.job.verification){
        // Keep the original search recoverable, but never reuse a receipt from
        // the previous browser lifetime or reopen a page without a human action.
        record.job.verification={...record.job.verification,id:randomUUID()};
        record.job.error='服务已重新连接，请重新加载验证页。之前的操作不会自动重放。';
        record.job.progress='等待你重新打开验证页';
        this.save(record);continue;
      }
      if (
        ["queued", "running"].includes(record.job.status) ||
        record.job.verification
      ) {
        record.job.verification = undefined;
        record.job.status = "failed";
        record.job.error =
          "服务已重新启动。网页操作未自动重放，请更新网页信息后核对。";
        record.job.progress = "需要核对";
        this.save(record);
      }
      if(record.job.status==='failed')this.finishTurn(record.job.id,record.job.error??'本轮执行已中断，请补充要求后继续。');
    }
  }
  close(): void {
    this.db.close();
  }
}
