import {sessionTurn,codexTurnInput} from './session-context.js';
import {codexGuideConfig} from './guide-runtime.js';
import {idleCodexReceipts} from '../shared/desktop-update-work.mjs';
import {groupSupplyUnavailableMessage,groupQueueBlockedMessage} from '../shared/brain-inference.js';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type {CodexNotification,CodexQueueRead} from './codex-bridge.js';
import { CodexQueueImageMatcher } from './codex-queue-images.js';
import {nativeQueueHasDrained,nativeTurnWasSuperseded,STALE_NATIVE_RECEIPT_ERROR} from './codex-stale-delivery.js';
import type { CodexBridgeStatus, CodexDelivery, CodexSendRequest, StopReceipt, DeliveryStatus } from '../shared/codex-sync.js';
import type { CodexQueueAction, CodexQueueActionResult, CodexQueueView } from '../shared/codex-interactions.js';

export interface CodexBridgePort {
  status(): Promise<CodexBridgeStatus>;
  request<T>(method: string, params?: unknown, options?:{ordinaryWorkspaceSession?:true;beforeSend?:()=>void}): Promise<T>;
  withVerifiedQueueReads?<T>(work:(read:CodexQueueRead)=>Promise<T>):Promise<T>;
}
interface HistoryPort {
  read(id: string, limit?: number, options?:{metadataOnly?:boolean}): Promise<{session:{id:string;archived:boolean}}>;
  readTurn(threadId: string, turnId: string): Promise<{status:string}>;
  readTurnStatus?(threadId:string,turnId:string):Promise<{status:string;latestTurn?:{id:string;status:string}|null}>;
  readReceipt?(threadId:string,clientId:string):Promise<(ItemEntry&{threadId:string})|null>;
}
const conflict = (message:string) => Object.assign(new Error(message), {status:409});
const invalid = (message:string) => Object.assign(new Error(message), {status:400});
const attachmentSchema=(limit:number)=>z.array(z.string().uuid()).max(limit).refine(ids=>new Set(ids).size===ids.length);
const attachmentSchemas={10:attachmentSchema(10),16:attachmentSchema(16)};
type ImageDetail='auto'|'low'|'high'|'original';
type NativeInput={type:'text';text:string;text_elements:[]} | {type:'localImage';path:string;detail?:ImageDetail} | {type:'image';url:string;detail?:ImageDetail};
function attachmentIds(value:unknown,limit:10|16=10):string[] {
  const parsed=attachmentSchemas[limit].safeParse(value??[]);
  if(!parsed.success&&limit===16)throw invalid('图片尚未准备好。');
  if(!parsed.success)throw invalid('请重新选择图片，最多发送 10 张，且不能重复。');
  return parsed.data;
}
// Error messages can contain signed loopback paths, prompts or provider data.
// Keep only a recognized failure category, destination, status and request ID.
function nativeRequestFailure(message:unknown):string {
  const fallback='Codex 原回合失败，请查看原会话。';
  if(typeof message!=='string'||message.length>16384)return fallback;
  if(/^stream disconnected before completion\b/i.test(message)){
   const requestId=/\brequest ID ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-z_-])/i.exec(message)?.[1];
   return '模型响应流在完成前中断，本轮未完成。'+(requestId?`上游请求编号：${requestId}。`:'');
  }
  const status=/\bunexpected status ([45]\d\d)\b/i.exec(message)?.[1];
  if(!status)return fallback;
  const url=/(?:^|,\s*)url:\s*(\S+)\s*$/i.exec(message)?.[1]??'';
  let destination='模型请求';
  if(/^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9_-]{43}\/v1\/responses(?:\/compact)?$/.test(url))destination='云舱本机入口';
  else if(/^https:\/\/(?:chatgpt\.com\/backend-api\/codex|api\.openai\.com\/v1)\/responses(?:\/compact)?$/.test(url))destination='Codex 模型服务';
  if(destination==='云舱本机入口'&&status==='409'){
   if(message.includes(groupSupplyUnavailableMessage))return groupSupplyUnavailableMessage;
   if(message.includes(groupQueueBlockedMessage))return groupQueueBlockedMessage;
  }
  return `Codex 报告${destination}返回 HTTP ${status}。`;
}
function validImagePath(path:unknown):path is string {
  return typeof path==='string'&&isAbsolute(path)&&path.length<=4096&&!/[\u0000-\u001f\u007f]/u.test(path);
}
function nativeInput(value:unknown):NativeInput[]|null {
  if(!Array.isArray(value)||!value.length||value.length>11)return null;
  const result:NativeInput[]=[];
  for(const part of value){
    if(!part||typeof part!=='object'||Array.isArray(part))return null;
    if(part.type==='text'&&typeof part.text==='string'&&Object.keys(part).every(key=>['type','text','text_elements'].includes(key))
      &&(part.text_elements===undefined||(Array.isArray(part.text_elements)&&part.text_elements.length===0))){
      result.push({type:'text',text:part.text,text_elements:[]});
    } else if(part.type==='localImage'&&validImagePath(part.path)&&Object.keys(part).every(key=>['type','path','detail'].includes(key))
      &&(part.detail==null||['auto','low','high','original'].includes(part.detail))){
      result.push({type:'localImage',path:part.path,...(part.detail==null?{}:{detail:part.detail})});
    } else if(part.type==='image'&&typeof part.url==='string'&&part.url.startsWith('data:')&&part.url.length<=28_000_000&&validNativeImageUrl(part.url)
      &&Object.keys(part).every(key=>['type','url','detail'].includes(key))&&(part.detail==null||['auto','low','high','original'].includes(part.detail))){
      result.push({type:'image',url:part.url,...(part.detail==null?{}:{detail:part.detail})});
    } else return null;
  }
  return result;
}
function sameInput(value:unknown,expected:NativeInput[]|null):boolean {
  const actual=nativeInput(value);
  return actual!==null&&expected!==null&&JSON.stringify(actual)===JSON.stringify(expected);
}
function validNativeImageUrl(value:string):boolean {
  // A native receipt may contain the desktop's resized/re-encoded data URL.
  // Validate its representation without fetching it or claiming byte equality.
  if(value.startsWith('data:')) {
    const match=/^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    return !!match&&match[1].length%4===0&&Buffer.from(match[1],'base64').toString('base64')===match[1];
  }
  try {const url=new URL(value);return ['https:','http:'].includes(url.protocol)&&!!url.hostname;}
  catch{return false;}
}
const nativeDetail=z.enum(['auto','low','high','original']).nullish();
const nativeReceiptSchema=z.array(z.union([
  z.object({type:z.literal('text'),text:z.string(),text_elements:z.array(z.unknown()).optional()}).strict(),
  z.object({type:z.literal('localImage'),path:z.string().refine(validImagePath),detail:nativeDetail}).strict(),
  z.object({type:z.literal('image'),url:z.string().refine(validNativeImageUrl),detail:nativeDetail}).strict(),
  z.object({type:z.literal('image'),fileId:z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u),detail:nativeDetail}).strict(),
])).min(1).max(11);
function hasNativeReceipt(content:unknown,imageCount:number):boolean {
  const parsed=nativeReceiptSchema.safeParse(content);
  return parsed.success&&parsed.data.filter(part=>part.type!=='text').length===imageCount;
}
function validTurnId(value:unknown):value is string {
  return typeof value==='string'&&value.trim().length>0&&value.length<=4096&&!/[\u0000-\u001f\u007f]/u.test(value);
}
function withinReceiptGrace(record:CodexDelivery):boolean {
  // Keep the queue/add acknowledgement while Desktop consumes or normalizes
  // the entry and its native receipt becomes visible. Creation time is durable;
  // polling/restarts cannot keep extending this bounded handoff window.
  const elapsed=Date.now()-Date.parse(record.createdAt);
  return record.status==='queued'&&!!record.queueId&&elapsed>=0&&elapsed<15000;
}
const deliveryColumns='id,requestId,threadId,text,status,turnId,queueId,createdAt,updatedAt,error,attachmentIds';
const pendingStatus="status NOT IN ('completed','failed','interrupted','cancelled')";
type DeliveryRow=Omit<CodexDelivery,'attachmentIds'>&{attachmentIds:string};
type NativeQueuePointer={id:string;threadId:string;queueId:string;createdAt:string;updatedAt:string};
interface QueueEditRecord {threadId:string;queueId:string;requestId:string;revision:string;expectedTurnId:string|null;text:string;input:NativeInput[];status:'pending'|'unknown'|'edited'}
type QueueEditRow=Omit<QueueEditRecord,'input'>&{input:string};
const editUncertain='正在核实修改结果；不会重复提交或自动执行这条消息。';
function editResult(edit:QueueEditRecord):CodexQueueActionResult{return {threadId:edit.threadId,queueId:edit.queueId,status:edit.status==='edited'?'edited':'unknown',...(edit.status==='edited'?{}:{message:editUncertain})};}
interface QueueActionRecord extends CodexQueueAction {
  threadId:string;requestId:string;status:CodexQueueActionResult['status']|'pending';turnId:string|null;queueCleared:number;message:string|null;
}
function publicDelivery(row:DeliveryRow,limit:10|16):CodexDelivery {
  const ids=attachmentIds(JSON.parse(row.attachmentIds),limit);
  return {id:row.id,requestId:row.requestId,threadId:row.threadId,text:row.text,
    ...(ids.length?{attachmentIds:ids}:{}),status:row.status,turnId:row.turnId,queueId:row.queueId,
    createdAt:row.createdAt,updatedAt:row.updatedAt,error:row.error};
}
export class CodexDeliveryStore {
  private readonly db: DatabaseSync;
  private closed = false;
  // The host writes the delivery and queue journals through this store. A new
  // service always scans them once, including any receipts restored on startup.
  private revision=0;
  get reconciliationRevision(){return this.revision;}
  private recentTurnEnds=new Map<string,{status:DeliveryStatus;error:string|null}>();
  reserveStop(threadId:string,turnId:string,requestId:string):boolean {
    return this.db.prepare("INSERT INTO codex_turn_stops(requestId,threadId,turnId,status) VALUES (?,?,?,'unknown') ON CONFLICT(requestId) DO NOTHING").run(requestId,threadId,turnId).changes===1;
  }
  stopReceipt(threadId:string,requestId:string):StopReceipt|null {
    const row=this.db.prepare('SELECT threadId,turnId,requestId,status FROM codex_turn_stops WHERE requestId=? AND threadId=?').get(requestId,threadId);
    return row?row as unknown as StopReceipt:null;
  }
  setStopStatus(requestId:string,status:StopReceipt['status']){
    this.db.prepare('UPDATE codex_turn_stops SET status=? WHERE requestId=?').run(status,requestId);
  }
  private present=(row:DeliveryRow)=>publicDelivery(row,this.attachmentLimit);
  constructor(filename:string|DatabaseSync,nativeEventsOnly=false,private readonly attachmentLimit:10|16=10) {
    this.db = typeof filename==='string'?new DatabaseSync(filename):filename;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS codex_deliveries(
        id TEXT PRIMARY KEY, requestId TEXT UNIQUE NOT NULL, threadId TEXT NOT NULL,
        text TEXT NOT NULL, status TEXT NOT NULL, turnId TEXT, queueId TEXT,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, error TEXT);
      CREATE TABLE IF NOT EXISTS codex_turn_stops(
        requestId TEXT PRIMARY KEY, threadId TEXT NOT NULL, turnId TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS codex_queue_actions(
        threadId TEXT NOT NULL, queueId TEXT NOT NULL, requestId TEXT NOT NULL,
        action TEXT NOT NULL, expectedTurnId TEXT, revision TEXT NOT NULL,
        status TEXT NOT NULL, turnId TEXT, queueCleared INTEGER NOT NULL DEFAULT 0, message TEXT,
        PRIMARY KEY(threadId,queueId));
      CREATE TABLE IF NOT EXISTS codex_queue_edits(
        threadId TEXT NOT NULL,queueId TEXT NOT NULL,requestId TEXT NOT NULL,revision TEXT NOT NULL,expectedTurnId TEXT,
        text TEXT NOT NULL,input TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(threadId,queueId,revision));`);
    this.db.exec('CREATE INDEX IF NOT EXISTS codex_deliveries_thread_status ON codex_deliveries(threadId,status)');
    // Equal thread keys are ordered by rowid, so paging recent receipts stops at 50 rows.
    this.db.exec('CREATE INDEX IF NOT EXISTS codex_deliveries_thread ON codex_deliveries(threadId)');
    // All entries have the same true key, so SQLite can return them in rowid order.
    this.db.exec(`CREATE INDEX IF NOT EXISTS codex_deliveries_pending ON codex_deliveries((${pendingStatus})) WHERE (${pendingStatus})=1`);
    const columns=new Set(this.db.prepare('PRAGMA table_info(codex_deliveries)').all().map(row=>row.name));
    if(!columns.has('attachmentIds'))this.db.exec("ALTER TABLE codex_deliveries ADD COLUMN attachmentIds TEXT NOT NULL DEFAULT '[]'");
    // Control receipts participate in the same idle, completion and restart
    // checks as other turns but are never projected as user messages.
    if(!columns.has('resumeOfTurnId'))this.db.exec('ALTER TABLE codex_deliveries ADD COLUMN resumeOfTurnId TEXT');
    if(!columns.has('nativeInput'))this.db.exec('ALTER TABLE codex_deliveries ADD COLUMN nativeInput TEXT');
    if(!columns.has('originalText'))this.db.exec('ALTER TABLE codex_deliveries ADD COLUMN originalText TEXT');
    if(!columns.has('nativeEventsOnly'))this.db.exec('ALTER TABLE codex_deliveries ADD COLUMN nativeEventsOnly INTEGER NOT NULL DEFAULT 0');
    if(nativeEventsOnly)this.db.exec(`UPDATE codex_deliveries SET nativeEventsOnly=1 WHERE nativeEventsOnly=0 AND (${pendingStatus})=1`);
    this.db.exec('CREATE INDEX IF NOT EXISTS codex_delivery_reconciliation ON codex_deliveries(nativeEventsOnly) WHERE nativeEventsOnly=0 AND ('+pendingStatus+')=1');
    this.endLocalObservation();
    this.db.prepare("UPDATE codex_deliveries SET status='delivery_unknown',error=?,updatedAt=? WHERE status='submitting' AND nativeEventsOnly=0")
      .run('上次提交中断；送达情况待核实，不会自动重发。',new Date().toISOString());
  }
  endLocalObservation():string[] {
    this.recentTurnEnds.clear();
    const rows=this.db.prepare(`UPDATE codex_deliveries SET status='delivery_unknown',error=NULL,updatedAt=?
      WHERE nativeEventsOnly=1 AND status IN ('submitting','queued','accepted','running') RETURNING threadId`).all(new Date().toISOString());
    if(rows.length)this.revision++;
    return [...new Set(rows.map(row=>String(row.threadId)))];
  }
  usesNativeEvents(requestId:string):boolean {
    return this.db.prepare('SELECT nativeEventsOnly FROM codex_deliveries WHERE requestId=?').get(requestId)?.nativeEventsOnly===1;
  }
  observeLocalEvent(event:CodexNotification):string|undefined {
    if(!['item/started','item/completed','turn/completed'].includes(event.method))return;
    const p=event.params as {threadId?:string;turnId?:string;item?:{type?:string;clientId?:string};turn?:{id?:string;status?:string;error?:{message?:unknown}}}|undefined;
    if(!validTurnId(p?.threadId))return;
    const now=new Date().toISOString();
    if(event.method==='turn/completed'){
      const status=remoteStatus(p.turn?.status??'');
      if(!status||!['completed','failed','interrupted'].includes(status)||!validTurnId(p.turn?.id))return;
      const error=status==='failed'?nativeRequestFailure(p.turn.error?.message):null;
      // A userMessage may be delivered after its turn's terminal event. Keep
      // only terminal metadata for threads with an unbound local submission.
      if(this.db.prepare("SELECT 1 FROM codex_deliveries WHERE threadId=? AND turnId IS NULL AND status IN ('submitting','queued','delivery_unknown') LIMIT 1").get(p.threadId)){
        const key=JSON.stringify([p.threadId,p.turn.id]);
        this.recentTurnEnds.set(key,{status,error});
        if(this.recentTurnEnds.size>256)this.recentTurnEnds.delete(this.recentTurnEnds.keys().next().value!);
      }
      const result=this.db.prepare(`UPDATE codex_deliveries SET status=?,updatedAt=?,error=?
        WHERE threadId=? AND turnId=? AND status IN ('accepted','running','delivery_unknown')`).run(status,now,error,p.threadId,p.turn.id);
      if(result.changes){this.revision++;return p.threadId;}
    }else if(p.item?.type==='userMessage'&&validTurnId(p.item.clientId)&&validTurnId(p.turnId)){
      const end=this.recentTurnEnds.get(JSON.stringify([p.threadId,p.turnId]));
      const result=this.db.prepare(`UPDATE codex_deliveries SET status=?,turnId=?,updatedAt=?,error=?
        WHERE nativeEventsOnly=1 AND threadId=? AND requestId=? AND (turnId IS NULL OR turnId=?) AND status IN ('submitting','queued','accepted','delivery_unknown')`).run(end?.status??'running',p.turnId,now,end?.error??null,p.threadId,p.item.clientId,p.turnId);
      if(result.changes){this.revision++;return p.threadId;}
    }
  }
  get(requestId:string): CodexDelivery | null {
    const row=this.db.prepare(`SELECT ${deliveryColumns} FROM codex_deliveries WHERE requestId=?`).get(requestId) as unknown as DeliveryRow|undefined;
    return row?this.present(row):null;
  }
  expectedInput(requestId:string):NativeInput[]|null {
    const row=this.db.prepare('SELECT text,attachmentIds,nativeInput FROM codex_deliveries WHERE requestId=?').get(requestId) as {text:string;attachmentIds:string;nativeInput:string|null}|undefined;
    if(!row)return null;
    try {
      if(row.nativeInput!==null)return nativeInput(JSON.parse(row.nativeInput));
      // Historical rows predate image delivery. Never synthesize images or lose
      // them by falling back to text when private persisted input is missing.
      return !attachmentIds(JSON.parse(row.attachmentIds),this.attachmentLimit).length&&row.text.trim()
        ? [{type:'text',text:row.text,text_elements:[]}]:null;
    } catch{return null;}
  }
  rememberQueuedInput(requestId:string,input:NativeInput[]):void {
    this.db.prepare('UPDATE codex_deliveries SET nativeInput=? WHERE requestId=?').run(JSON.stringify(input),requestId);
    this.revision++;
  }
  resumeTarget(requestId:string):string|undefined {
    return this.db.prepare('SELECT resumeOfTurnId FROM codex_deliveries WHERE requestId=?').get(requestId)?.resumeOfTurnId as string|undefined;
  }
  reserveResume(threadId:string,turnId:string,requestId:string) {
    const now=new Date().toISOString();
    this.db.prepare(`INSERT INTO codex_deliveries(id,requestId,threadId,resumeOfTurnId,text,status,createdAt,updatedAt,attachmentIds)
      VALUES(?,?,?,?,'','submitting',?,?,'[]')`).run(randomUUID(),requestId,threadId,turnId,now,now);
    this.revision++;
    return this.get(requestId)!;
  }
  prior(threadId:string,request:CodexSendRequest):CodexDelivery|null {
    const existing=this.get(request.requestId);
    const original=this.db.prepare('SELECT originalText FROM codex_deliveries WHERE requestId=?').get(request.requestId) as {originalText:string|null}|undefined;
    if(existing&&(this.resumeTarget(request.requestId)||existing.threadId!==threadId||(original?.originalText??existing.text)!==request.text
      ||JSON.stringify(attachmentIds(existing.attachmentIds,this.attachmentLimit))!==JSON.stringify(attachmentIds(request.attachmentIds,this.attachmentLimit))))throw conflict('同一发送编号不能用于不同会话或内容。');
    return existing;
  }
  create(threadId:string,request:CodexSendRequest,input?:NativeInput[],nativeEventsOnly=false):CodexDelivery {
    const existing=this.prior(threadId,request);if(existing)return existing;
    const now=new Date().toISOString();
    this.db.prepare('INSERT INTO codex_deliveries(id,requestId,threadId,text,status,turnId,queueId,createdAt,updatedAt,error,attachmentIds,nativeInput,nativeEventsOnly) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(randomUUID(),request.requestId,threadId,request.text,'submitting',null,null,now,now,null,JSON.stringify(attachmentIds(request.attachmentIds,this.attachmentLimit)),input?JSON.stringify(input):null,Number(nativeEventsOnly));
    this.revision++;
    return this.get(request.requestId)!;
  }
  retry(requestId:string,input:NativeInput[],nativeEventsOnly=false):CodexDelivery {
    this.db.prepare("UPDATE codex_deliveries SET status='submitting',error=NULL,nativeInput=?,nativeEventsOnly=?,updatedAt=? WHERE requestId=?")
      .run(JSON.stringify(input),Number(nativeEventsOnly),new Date().toISOString(),requestId);
    this.revision++;
    return this.get(requestId)!;
  }
  update(requestId:string,changes:Partial<Pick<CodexDelivery,'status'|'turnId'|'queueId'|'error'>>):CodexDelivery {
    const current=this.get(requestId);if(!current)throw new Error('发送记录不存在。');
    // A terminal notification can race a queue/start reply or an older SQLite read.
    // Bind only the exact thread + turn returned by the native server.
    if(current.turnId&&['completed','failed','interrupted','cancelled'].includes(current.status))return current;
    const end=changes.turnId?this.recentTurnEnds.get(JSON.stringify([current.threadId,changes.turnId])):undefined;
    const next={...current,...changes,...end,updatedAt:new Date().toISOString()};
    this.db.prepare('UPDATE codex_deliveries SET status=?,turnId=?,queueId=?,error=?,updatedAt=? WHERE requestId=?')
      .run(next.status,next.turnId,next.queueId??null,next.error,next.updatedAt,requestId);
    this.revision++;
    return next;
  }
  list(threadId:string,requestIds:string[]=[]):CodexDelivery[] {
    const ids=[...new Set(requestIds)].slice(0,200);
    const recent='SELECT rowid FROM codex_deliveries WHERE threadId=? AND resumeOfTurnId IS NULL ORDER BY rowid DESC LIMIT 50';
    const requested=ids.length?` UNION SELECT rowid FROM codex_deliveries WHERE threadId=? AND resumeOfTurnId IS NULL AND requestId IN (${ids.map(()=>'?').join(',')})`:'';
    const rows=this.db.prepare(`SELECT ${deliveryColumns} FROM codex_deliveries
      WHERE rowid IN (SELECT rowid FROM (${recent})${requested}) ORDER BY rowid DESC`)
      .all(threadId,...(ids.length?[threadId,...ids]:[]));
    return (rows as unknown as DeliveryRow[]).map(this.present);
  }
  /** Uncapped, thread-scoped async answer receipts for partial-reply recovery. */
  questionReplies(threadId:string):CodexDelivery[] {
    return (this.db.prepare(`SELECT ${deliveryColumns} FROM codex_deliveries WHERE threadId=? AND status IN ('queued','submitting','delivery_unknown','accepted','running','completed','interrupted') AND text LIKE '<send_user_message_question_reply>%' ORDER BY rowid DESC`).all(threadId) as unknown as DeliveryRow[]).map(this.present);
  }
  hasPendingForArchive(threadId:string){
    // A disconnected desktop can retain historical delivery_unknown receipts
    // indefinitely. Actual running turns are checked against the live catalog.
    return !!this.db.prepare(`SELECT 1 FROM codex_deliveries WHERE threadId=?
      AND status IN ('submitting','queued','accepted','running') LIMIT 1`).get(threadId);
  }
  pending(forReconciliation=false):CodexDelivery[] {
    return (this.db.prepare(`SELECT ${deliveryColumns} FROM codex_deliveries WHERE (${pendingStatus})=1 ${forReconciliation?'AND nativeEventsOnly=0':''} ORDER BY rowid LIMIT 100`).all() as unknown as DeliveryRow[]).map(this.present);
  }
  pendingInferenceWork():number {
    const row=this.db.prepare(`SELECT
      (SELECT count(*) FROM codex_deliveries WHERE (${pendingStatus})=1)
      + (SELECT count(*) FROM codex_queue_actions WHERE queueCleared=0 OR status IN ('pending','unknown'))
      + (SELECT count(*) FROM codex_queue_edits WHERE status!='edited') AS count`).get()!;
    return Number(row.count);
  }
  unknownNativeQueuePointers():NativeQueuePointer[] {
    return this.db.prepare(`SELECT id,threadId,queueId,createdAt,updatedAt FROM codex_deliveries
      WHERE (${pendingStatus})=1 AND status='delivery_unknown' AND nativeEventsOnly=1 AND turnId IS NULL AND queueId IS NOT NULL
      ORDER BY rowid`).all() as NativeQueuePointer[];
  }
  queueAction(threadId:string,queueId:string):QueueActionRecord|null {
    return this.db.prepare('SELECT * FROM codex_queue_actions WHERE threadId=? AND queueId=?').get(threadId,queueId) as unknown as QueueActionRecord??null;
  }
  saveQueueAction(record:QueueActionRecord):QueueActionRecord {
    this.db.prepare(`INSERT INTO codex_queue_actions(threadId,queueId,requestId,action,expectedTurnId,revision,status,turnId,queueCleared,message)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(threadId,queueId) DO UPDATE SET status=excluded.status,turnId=excluded.turnId,queueCleared=excluded.queueCleared,message=excluded.message`)
      .run(record.threadId,record.queueId,record.requestId,record.action,record.expectedTurnId,record.revision,record.status,record.turnId,record.queueCleared,record.message);
    this.revision++;
    return record;
  }
  unresolvedQueueActions():QueueActionRecord[] {
    return this.db.prepare("SELECT * FROM codex_queue_actions WHERE queueCleared=0 OR status IN ('pending','unknown') ORDER BY rowid LIMIT 100").all() as unknown as QueueActionRecord[];
  }
  discardUnsentQueueAction(threadId:string,queueId:string):void {
    this.db.prepare("DELETE FROM codex_queue_actions WHERE threadId=? AND queueId=? AND status='pending'").run(threadId,queueId);
    this.revision++;
  }
  private editRow(row:QueueEditRow|undefined):QueueEditRecord|null {
    if(!row)return null;const input=nativeInput(JSON.parse(row.input));if(!input)throw new Error('Invalid saved queue edit');return {...row,input};
  }
  queueEdit(threadId:string,queueId:string,revision:string):QueueEditRecord|null {
    return this.editRow(this.db.prepare('SELECT * FROM codex_queue_edits WHERE threadId=? AND queueId=? AND revision=?').get(threadId,queueId,revision) as QueueEditRow|undefined);
  }
  latestQueueEditRevision(threadId:string,queueId:string):string|undefined {
    return (this.db.prepare("SELECT revision FROM codex_queue_edits WHERE threadId=? AND queueId=? AND status='edited' ORDER BY rowid DESC LIMIT 1").get(threadId,queueId) as {revision:string}|undefined)?.revision;
  }
  unresolvedQueueEdit(threadId:string,queueId:string):QueueEditRecord|null {
    return this.editRow(this.db.prepare("SELECT * FROM codex_queue_edits WHERE threadId=? AND queueId=? AND status!='edited' ORDER BY rowid LIMIT 1").get(threadId,queueId) as QueueEditRow|undefined);
  }
  unresolvedQueueEdits():QueueEditRecord[] {
    return (this.db.prepare("SELECT * FROM codex_queue_edits WHERE status!='edited' ORDER BY rowid LIMIT 100").all() as unknown as QueueEditRow[]).map(row=>this.editRow(row)!);
  }
  saveQueueEdit(edit:QueueEditRecord):QueueEditRecord {
    this.db.prepare(`INSERT INTO codex_queue_edits(threadId,queueId,requestId,revision,expectedTurnId,text,input,status)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(threadId,queueId,revision) DO UPDATE SET status=excluded.status`)
      .run(edit.threadId,edit.queueId,edit.requestId,edit.revision,edit.expectedTurnId,edit.text,JSON.stringify(edit.input),edit.status);
    this.revision++;
    return edit;
  }
  discardUnsentQueueEdit(edit:QueueEditRecord):void {
    this.db.prepare("DELETE FROM codex_queue_edits WHERE threadId=? AND queueId=? AND revision=? AND status='pending'").run(edit.threadId,edit.queueId,edit.revision);
    this.revision++;
  }
  confirmQueueEdit(edit:QueueEditRecord,input:NativeInput[]):QueueEditRecord {
    const delivery=this.get(edit.requestId);
    if(!delivery||delivery.threadId!==edit.threadId||delivery.queueId!==edit.queueId||delivery.turnId||delivery.status==='cancelled')throw conflict('原队列消息已发生变化。');
    // Commit the revised ledger/input and receipt together: no crash may expose
    // a confirmed edit with the old text or permit a second native update.
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare("UPDATE codex_deliveries SET originalText=COALESCE(originalText,text),text=?,nativeInput=?,status='queued',error=NULL,updatedAt=? WHERE requestId=?")
        .run(edit.text,JSON.stringify(input),new Date().toISOString(),edit.requestId);
      this.saveQueueEdit({...edit,status:'edited'});this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return {...edit,status:'edited'};
  }
  close() {if(!this.closed){this.closed=true;this.db.close();}}
}
type QueueEntry={id:string;clientUserMessageId:string;input?:unknown[]};
function canonical(value:unknown):string {
  if(value===null||typeof value!=='object')return JSON.stringify(value)??'null';
  if(Array.isArray(value))return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,value])=>`${JSON.stringify(key)}:${canonical(value)}`).join(',')}}`;
}
function queueRevision(threadId:string,entry:QueueEntry,editedFrom?:string):string {
  return createHash('sha256').update(canonical({threadId,id:entry.id,clientUserMessageId:entry.clientUserMessageId,input:entry.input,...(editedFrom?{editedFrom}:{})})).digest('hex');
}
function actionResult(record:QueueActionRecord):CodexQueueActionResult {
  return {threadId:record.threadId,queueId:record.queueId,status:record.status==='pending'?'unknown':record.status,
    ...(record.turnId?{turnId:record.turnId}:{}),...(record.message?{message:record.message}:{})};
}
type ItemEntry={turnId:string;item:{type:string;clientId?:string|null;content?:unknown[]}};
type ItemPage={data:ItemEntry[];nextCursor:string|null};
type ReceiptPageCache=Map<string,Promise<ItemPage>>;
function remoteStatus(status:string):DeliveryStatus|undefined {
  if(status==='completed')return 'completed';
  if(status==='failed')return 'failed';
  if(status==='interrupted')return 'interrupted';
  if(['inProgress','in_progress','running','active'].includes(status))return 'running';
  return undefined;
}
export class CodexDeliveryService {
  private readonly chains=new Map<string,Promise<unknown>>();
  private readonly queueReads=new Map<string,Promise<CodexQueueView>>();
  private readonly pendingQueueViews=new Set<Promise<CodexQueueView>>();
  private reconciliation:Promise<void>|null=null;
  private timerSnapshot?:{revision:number;turns:string[]};
  private readonly checkAfter=new Map<string,number>();
  private waitForEvent(threadId:string,turnId:string){
    const key=JSON.stringify([threadId,turnId]);
    this.checkAfter.set(key,Date.now()+15000);
    if(this.checkAfter.size>256)this.checkAfter.delete(this.checkAfter.keys().next().value!);
  }
  private readonly images=new CodexQueueImageMatcher();
  constructor(private options:{isArchived?:(threadId:string)=>boolean;guideForThread?:(threadId:string)=>string|{ordinaryWorkspaceSession:true}|undefined;nativeEventsOnly?:boolean;store:CodexDeliveryStore;bridge:CodexBridgePort;adapter:HistoryPort;onChange?:(threadId:string)=>void;resolveImages?:(ids:string[],threadId:string,requestId:string)=>Promise<string[]>}) {}
  private textInput(text:string):NativeInput[] {
    return text.trim()?[{type:'text',text,text_elements:[]}]:[];
  }
  async status(){
    const status=await this.options.bridge.status();
    return {...status,interruptCurrentTurn:status.canSend,resumeInterruptedTurn:status.canSend};
  }
  hasPendingForArchive(threadId:string){return this.options.store.hasPendingForArchive(threadId);}
  private assertActiveSession(threadId:string){
    if(this.options.isArchived?.(threadId))throw conflict('已归档会话不能连接执行。');
  }
  async interrupt(threadId:string,expectedTurnId:string,authorize:()=>void){
    const bridge=this.options.bridge;
    const state=await (bridge.withVerifiedQueueReads
      ?bridge.withVerifiedQueueReads(read=>this.readInputState(threadId,read))
      :this.readInputState(threadId,bridge.request.bind(bridge)));
    if(state.activeTurnId!==expectedTurnId)throw conflict('这个回合已结束或更换。');
    this.assertActiveSession(threadId);authorize();
    // Interrupt the specified turn immediately, including while a send is awaiting its receipt.
    await bridge.request('turn/interrupt',{threadId,turnId:expectedTurnId});
    return {accepted:true};
  }
  idleReceiptsForUpdate(){return idleCodexReceipts(this.options.store.pending(),this.options.bridge);}
  async pendingWorkForTransition():Promise<number> {
    const {store,bridge}=this.options;
    const pending=store.pendingInferenceWork();
    if(!pending||!bridge.withVerifiedQueueReads)return pending;
    const pointers=store.unknownNativeQueuePointers();
    if(pointers.length!==pending)return pending;
    const threads=new Map<string,number>();
    for(const pointer of pointers){
      const created=Date.parse(pointer.createdAt),updated=Date.parse(pointer.updatedAt);
      if(!validTurnId(pointer.queueId)||!validTurnId(pointer.threadId)||!Number.isFinite(created)||!Number.isFinite(updated)||updated<created)return pending;
      threads.set(pointer.threadId,Math.max(threads.get(pointer.threadId)??0,updated));
    }
    try{
      const drained=await bridge.withVerifiedQueueReads(async read=>{
        for(const [threadId,observedAt] of threads)if(!await nativeQueueHasDrained(read,threadId,observedAt))return false;
        return true;
      });
      // The journal can change while the verified RPCs are outstanding.
      const current=store.pendingInferenceWork();
      if(drained&&current===pending&&JSON.stringify(pointers)===JSON.stringify(store.unknownNativeQueuePointers()))return 0;
      return current;
    }catch{return store.pendingInferenceWork();}
  }
  private queueRevision(threadId:string,entry:QueueEntry):string {
    // Include durable edit ancestry: A -> B -> A is a new version of A, not
    // a retry of the first edit. Old request receipts remain idempotent.
    return queueRevision(threadId,entry,this.options.store.latestQueueEditRevision(threadId,entry.id));
  }
  stopReceipt(threadId:string,requestId:string){return this.options.store.stopReceipt(threadId,requestId);}
  async submitStop(threadId:string,turnId:string,requestId:string,perform:()=>Promise<unknown>):Promise<StopReceipt>{
    const store=this.options.store;
    if(!store.reserveStop(threadId,turnId,requestId)){
      const prior=store.stopReceipt(threadId,requestId);
      if(!prior||prior.turnId!==turnId)throw conflict('停止请求编号已用于另一回合。');
      return prior;
    }
    try{
      await perform();
    }catch(error){
      const status=error&&typeof error==='object'&&'status' in error?Number(error.status):0;
      if(status>=400&&status<500){
        store.setStopStatus(requestId,'declined');
        throw error;
      }
      return {threadId,turnId,requestId,status:'unknown'};
    }
    store.setStopStatus(requestId,'accepted');
    return {threadId,turnId,requestId,status:'accepted'};
  }
  list(threadId:string,requestIds:string[]=[]){return this.options.store.list(threadId,requestIds);}
  receipt(threadId:string,requestId:string):CodexDelivery|null {
    const record=this.options.store.get(requestId);
    return record?.threadId===threadId?record:null;
  }
  queue(threadId:string):Promise<CodexQueueView> {
    const pending=this.queueReads.get(threadId);if(pending)return pending;
    const observe=async():Promise<CodexQueueView>=>{
      const {state,entries}=await this.queueSnapshot(threadId);
      const items:CodexQueueView['items']=[];
      const receiptPages:ReceiptPageCache=new Map();
      for(const entry of entries){
        const record=this.ownedQueueRecord(threadId,entry);
        const action=this.options.store.queueAction(threadId,entry.id);
        const editing=this.options.store.unresolvedQueueEdit(threadId,entry.id);
        const unchanged=!!record&&await this.inputUnchanged(entry.input,this.options.store.expectedInput(record.requestId));
        // Exact native client receipts prove this input is already accepted. A
        // leftover queue record is not an invitation to run it a second time.
        if(record&&unchanged&&!editing){
          const accepted=record.turnId??await this.findTurn(record,receiptPages);
          if(accepted){
            if(!record.turnId&&this.queueReads.get(threadId)===read)this.update(record,{status:'accepted',turnId:accepted,error:null});
            continue;
          }
        }
        const actionable=!!record&&unchanged&&!record.turnId&&!action&&!editing&&record.status!=='cancelled';
        const parts=Array.isArray(entry.input)?entry.input:[];
        const text=record&&unchanged?record.text:parts.flatMap(part=>part&&typeof part==='object'&&(part as {type?:unknown}).type==='text'&&typeof (part as {text?:unknown}).text==='string'?[(part as {text:string}).text]:[]).join('\n');
        items.push({id:entry.id,clientUserMessageId:entry.clientUserMessageId,
          text:text.slice(0,50000),
          imageCount:parts.filter(part=>part&&typeof part==='object'&&['image','localImage'].includes(String((part as {type?:unknown}).type))).length,
          revision:this.queueRevision(threadId,entry),owned:!!record,canSteer:actionable&&state.canSteer,canDelete:actionable,canEdit:actionable&&state.canEdit&&text.length<=50000,
          ...(!record?{reason:'此消息来自 Codex 桌面，请在原应用操作。'}:editing?{reason:editUncertain}:action?{reason:action.message??'正在核实上次队列操作，请勿重复发送。'}:
            !unchanged?{reason:'消息已在 Codex 中修改，请在原应用操作。'}:!actionable?{reason:'此消息已提交，请刷新查看执行进度。'}:
            !state.canSteer?{reason:'Codex 当前无法接收补充，空闲后会自动发送。'}:{}),
        });
      }
      return {threadId,activeTurnId:state.activeTurnId,canSteer:state.canSteer,items};
    };
    // Observe writes already in flight. A slow view must never hold the lock needed
    // to hand a later user message to Codex. Uncertain edits recover under the
    // mutation lock in reconcile or on an explicit retry of the same edit.
    const read=(this.chains.get(threadId)??Promise.resolve()).then(observe);
    this.queueReads.set(threadId,read);
    this.pendingQueueViews.add(read);
    const clear=()=>{
      this.pendingQueueViews.delete(read);
      if(this.queueReads.get(threadId)===read)this.queueReads.delete(threadId);
    };
    void read.then(clear,clear);return read;
  }
  /** Return the confirmed steer promptly while queue cleanup keeps the same
   * session lock. Only the original queue deletion can be retried. */
  submitQueueAction(threadId:string,action:CodexQueueAction):Promise<CodexQueueActionResult> {
    if(action.action!=='steer')return this.actOnQueue(threadId,action);
    return new Promise((resolve,reject)=>{void this.actOnQueue(threadId,action,resolve).then(resolve,reject);});
  }
  actOnQueue(threadId:string,action:CodexQueueAction,onSteered?:(result:CodexQueueActionResult)=>void):Promise<CodexQueueActionResult> {
    return this.serial(threadId,async()=>{
      if(!action||!['steer','delete','edit'].includes(action.action)||!validTurnId(action.queueId)||!/^[a-f0-9]{64}$/.test(action.revision)
        ||(action.expectedTurnId!==null&&!validTurnId(action.expectedTurnId)))throw invalid('队列操作参数不正确，请刷新后重试。');
      if(action.action==='edit'){
        if(typeof action.text!=='string'||action.text.length>50000)throw invalid('修改内容不能为空或超过 50000 字。');
        return this.editQueue(threadId,{...action,text:action.text});
      }
      if(action.text!==undefined)throw invalid('此队列操作不接受修改内容。');
      if(this.options.store.unresolvedQueueEdit(threadId,action.queueId))throw conflict(editUncertain);
      const previous=this.options.store.queueAction(threadId,action.queueId);
      if(previous){
        if(previous.action!==action.action||previous.revision!==action.revision||previous.expectedTurnId!==action.expectedTurnId)throw conflict('此消息已有队列操作，正在核实结果，请刷新。');
        return actionResult(await this.recoverQueueAction(previous));
      }
      const {entries,state}=await this.queueSnapshot(threadId);
      const entry=entries.find(entry=>entry.id===action.queueId);
      const delivery=entry&&this.ownedQueueRecord(threadId,entry);
      if(!entry||!delivery||delivery.turnId||delivery.status==='cancelled'||this.queueRevision(threadId,entry)!==action.revision
        ||!await this.inputUnchanged(entry.input,this.options.store.expectedInput(delivery.requestId)))throw conflict('队列消息已变化或已开始执行，请刷新后操作。');
      if(action.action==='steer'&&(!state.canSteer||state.activeTurnId!==action.expectedTurnId))throw conflict('当前执行回合已变化，请刷新后再发送。');
      const alreadyAccepted=await this.findTurn(delivery);
      if(alreadyAccepted){
        this.update(delivery,{status:'accepted',turnId:alreadyAccepted,error:null});
        throw conflict('Codex 已收到这条消息，请刷新查看执行进度。');
      }
      let saved=this.options.store.saveQueueAction({...action,threadId,requestId:delivery.requestId,status:'pending',turnId:null,queueCleared:0,message:null});
      try {
        if(action.action==='delete'){
          const result=await this.options.bridge.request<{deleted:boolean}>('thread/queue/delete',{threadId,queuedSubmissionId:entry.id});
          if(result.deleted!==true)throw new Error('Deletion not acknowledged');
          saved=this.options.store.saveQueueAction({...saved,status:'deleted',queueCleared:1});
          this.update(delivery,{status:'cancelled',error:null});
        } else if(state.activeTurnId){
          const result=await this.options.bridge.request<{turnId:string}>('turn/steer',{threadId,expectedTurnId:state.activeTurnId,input:entry.input,clientUserMessageId:entry.clientUserMessageId});
          if(!validTurnId(result.turnId)||result.turnId!==state.activeTurnId)throw new Error('Steering receipt mismatch');
          // Commit the receipt BEFORE clearing its source queue. A crash can then
          // only retry conditional cleanup; it can never send the input twice.
          saved=this.options.store.saveQueueAction({...saved,status:'steered',turnId:result.turnId});
          this.update(delivery,{status:'accepted',turnId:result.turnId,error:null});
          onSteered?.(actionResult(saved));
          saved=await this.cleanupSteeredQueue(saved);
        } else {
          const result=await this.options.bridge.request<{turn:{id:string;status:string}}>('thread/queue/start',{threadId,queuedSubmissionId:entry.id});
          if(!validTurnId(result.turn?.id))throw new Error('Queue start receipt mismatch');
          saved=this.options.store.saveQueueAction({...saved,status:'started',turnId:result.turn.id,queueCleared:1});
          this.update(delivery,{status:remoteStatus(result.turn.status)??'accepted',turnId:result.turn.id,error:null});
        }
      } catch(error){
        // Explicit pre-dispatch failure and invalid-parameter rejection prove no
        // mutation. A timeout, disconnect or server internal error does not.
        const rejected=(error as {delivery?:string})?.delivery==='not-sent'||[-32600,-32601,-32602].includes((error as {code?:number})?.code??0);
        if(saved.status==='pending'&&rejected){this.options.store.discardUnsentQueueAction(threadId,entry.id);throw conflict('未执行队列操作，当前回合或连接已变化，请刷新后重试。');}
        if(saved.status==='pending'){
          saved=this.options.store.saveQueueAction({...saved,status:'unknown',message:'正在核实队列操作；不会重复发送或自动执行这条消息。'});
          this.update(delivery,{status:'delivery_unknown',error:saved.message});
        }
      }
      this.options.onChange?.(threadId);return actionResult(saved);
    });
  }
  private async editQueue(threadId:string,action:CodexQueueAction&{text:string}):Promise<CodexQueueActionResult> {
    const store=this.options.store,previous=store.queueEdit(threadId,action.queueId,action.revision);
    if(previous){
      if(previous.text!==action.text||previous.expectedTurnId!==action.expectedTurnId)throw conflict('同一修改编号不能用于不同内容，请先核实上次修改。');
      return editResult(await this.recoverQueueEdit(previous));
    }
    if(store.queueAction(threadId,action.queueId)||store.unresolvedQueueEdit(threadId,action.queueId))throw conflict('此消息正在处理另一项队列操作，请刷新。');
    const {entries,state}=await this.queueSnapshot(threadId),entry=entries.find(entry=>entry.id===action.queueId);
    const delivery=entry&&this.ownedQueueRecord(threadId,entry);
    if(!entry||!delivery||delivery.turnId||delivery.status==='cancelled'||this.queueRevision(threadId,entry)!==action.revision
      ||!await this.inputUnchanged(entry.input,store.expectedInput(delivery.requestId)))throw conflict('队列消息已变化或已开始执行，请刷新后修改。');
    if(!state.canEdit||state.activeTurnId!==action.expectedTurnId)throw conflict('当前执行回合已变化，请刷新后修改。');
    const accepted=await this.findTurn(delivery);
    if(accepted){this.update(delivery,{status:'accepted',turnId:accepted,error:null});throw conflict('Codex 已收到这条消息，不能修改已执行的输入。');}
    const original=nativeInput(entry.input);if(!original)throw conflict('无法核实原队列内容。');
    const images=original.filter(part=>part.type!=='text');
    if(!action.text.trim()&&!images.length)throw invalid('请输入修改后的文字，或保留原消息图片。');
    const input:NativeInput[]=[...this.textInput(action.text),...images];
    let edit=store.saveQueueEdit({threadId,queueId:entry.id,requestId:delivery.requestId,revision:action.revision,expectedTurnId:action.expectedTurnId,text:action.text,input,status:'pending'});
    try{
      // Native update preserves queue position and client identity. It has no
      // server-side revision/CAS parameter; the guarded snapshot above is the
      // strongest supported precondition, and mutations are never replayed.
      const reply=await this.options.bridge.request<{queuedSubmission:QueueEntry}>('thread/queue/update',{threadId,queuedSubmissionId:entry.id,input});
      const updated=reply.queuedSubmission;
      if(updated?.id!==entry.id||updated.clientUserMessageId!==entry.clientUserMessageId||!await this.inputUnchanged(updated.input,input))throw new Error('Unverified queue edit receipt');
      edit=store.confirmQueueEdit(edit,nativeInput(updated.input)!);
    }catch(error){
      const rejected=(error as {delivery?:string})?.delivery==='not-sent'||[-32600,-32601,-32602].includes((error as {code?:number})?.code??0);
      if(rejected){store.discardUnsentQueueEdit(edit);throw conflict('未执行修改，当前消息或连接已变化，请刷新后重试。');}
      edit=store.saveQueueEdit({...edit,status:'unknown'});this.update(delivery,{status:'delivery_unknown',error:editUncertain});
    }
    this.options.onChange?.(threadId);return editResult(edit);
  }
  private async recoverQueueEdit(edit:QueueEditRecord,knownEntries?:QueueEntry[]):Promise<QueueEditRecord> {
    if(edit.status==='edited')return edit;
    const delivery=this.options.store.get(edit.requestId);
    if(!delivery||delivery.threadId!==edit.threadId||delivery.queueId!==edit.queueId||delivery.turnId||delivery.status==='cancelled')return edit;
    const entry=(knownEntries??await this.queueEntries(edit.threadId)).find(entry=>entry.id===edit.queueId&&entry.clientUserMessageId===edit.requestId);
    if(entry){
      if(!await this.inputUnchanged(entry.input,edit.input))return edit;
      const result=this.options.store.confirmQueueEdit(edit,nativeInput(entry.input)!);this.options.onChange?.(edit.threadId);return result;
    }
    const turnId=await this.findTurn(delivery,undefined,edit.input);
    if(!turnId)return edit;
    const result=this.options.store.confirmQueueEdit(edit,edit.input);
    this.update(delivery,{status:'accepted',turnId,error:null});return result;
  }
  private async inputUnchanged(value:unknown,expected:NativeInput[]|null):Promise<boolean> {
    if(sameInput(value,expected))return true;
    const actual=nativeInput(value);if(!actual||!expected||actual.length!==expected.length)return false;
    for(let index=0;index<actual.length;index++){
      const original=expected[index],current=actual[index];
      if(original.type==='text'||current.type==='text'){
        if(original.type!=='text'||current.type!=='text'||original.text!==current.text)return false;
      } else {
        if(original.detail!==current.detail)return false;
        if(original.type==='localImage'&&current.type==='localImage'){if(original.path!==current.path)return false;continue;}
        if(current.type!=='image')return false;
        if(!await this.images.matches(original.type==='localImage'?original.path:original.url,current.url))return false;
      }
    }
    return true;
  }
  private rememberQueueAcknowledgement(requestId:string,original:NativeInput[],value:unknown):void {
    const normalized=nativeInput(value);if(!normalized||normalized.length!==original.length)return;
    // Only the response to OUR queue/add request is trusted provenance for
    // desktop resizing/lossy encoding. Never adopt a later queue/list as truth.
    for(let index=0;index<original.length;index++){
      const before=original[index],after=normalized[index];
      if(before.type==='text'||after.type==='text'){
        if(before.type!=='text'||after.type!=='text'||before.text!==after.text)return;
      } else if(before.detail!==after.detail||
        (after.type==='localImage'&&(before.type!=='localImage'||before.path!==after.path)))return;
    }
    this.options.store.rememberQueuedInput(requestId,normalized);
  }
  private ownedQueueRecord(threadId:string,entry:QueueEntry):CodexDelivery|null {
    const record=this.options.store.get(entry.clientUserMessageId);
    return record?.threadId===threadId&&record.queueId===entry.id?record:null;
  }
  private async queueEntries(threadId:string,read:CodexQueueRead=this.options.bridge.request.bind(this.options.bridge)):Promise<QueueEntry[]> {
    const entries:QueueEntry[]=[];let cursor:string|null=null;const cursors=new Set<string>();
    do {
      const result:{data:QueueEntry[];nextCursor:string|null}=await read('thread/queue/list',{threadId,limit:100,...(cursor?{cursor}:{})});
      if(!Array.isArray(result.data)||result.data.some(entry=>!entry||!validTurnId(entry.id)||!validTurnId(entry.clientUserMessageId)))throw conflict('无法核实 Codex 队列，请刷新。');
      entries.push(...result.data);cursor=result.nextCursor;
      if(cursor&&(typeof cursor!=='string'||cursors.has(cursor)||entries.length>=5000))throw conflict('Codex 队列暂未完整读取，请稍后重试。');
      if(cursor)cursors.add(cursor);
    } while(cursor);
    return entries;
  }
  private async queueSnapshot(threadId:string) {
    const detail=await this.options.adapter.read(threadId,1,{metadataOnly:true});
    this.assertActiveSession(threadId);
    if(detail.session.id!==threadId||detail.session.archived)throw conflict('此会话身份不匹配或已归档。');
    const bridge=this.options.bridge;
    return bridge.withVerifiedQueueReads?bridge.withVerifiedQueueReads(read=>this.readQueueSnapshot(threadId,read)):
      this.readQueueSnapshot(threadId,bridge.request.bind(bridge));
  }
  private async readQueueSnapshot(threadId:string,read:CodexQueueRead) {
    return {state:await this.readInputState(threadId,read),entries:await this.queueEntries(threadId,read)};
  }
  private async readInputState(threadId:string,read:CodexQueueRead) {
    const result=await read<{thread:{id:string;status:{type:string};canAcceptDirectInput?:boolean|null}}>('thread/read',{threadId,includeTurns:false});
    if(result.thread?.id!==threadId)throw conflict('原会话身份不匹配。');
    let activeTurnId:string|null=null;
    if(result.thread.status.type==='active'){
      // Native "summary" still includes user image bodies. Only lifecycle
      // metadata is needed here; loading those bodies can exceed the shared
      // socket limit and disconnect controls for every open conversation.
      const turns=await read<{data:{id:string;status:string}[]}>('thread/turns/list',{threadId,sortDirection:'desc',limit:20,itemsView:'notLoaded'});
      // Descending lifecycle rows can retain an old inProgress status after a
      // newer turn starts. Only the newest turn can be the steering target;
      // never fall back to an older active row past a finished/invalid head.
      // actOnQueue still rechecks this snapshot and sends expectedTurnId.
      const latest=turns.data[0];
      if(latest&&['inProgress','in_progress','running','active'].includes(latest.status)&&validTurnId(latest.id))activeTurnId=latest.id;
    }
    const canSteer=result.thread.canAcceptDirectInput!==false&&(result.thread.status.type==='idle'||!!activeTurnId);
    return {activeTurnId,canSteer,canEdit:result.thread.status.type==='idle'||!!activeTurnId};
  }
  private async cleanupSteeredQueue(action:QueueActionRecord):Promise<QueueActionRecord> {
    if(action.queueCleared)return action;
    const entry=(await this.queueEntries(action.threadId)).find(entry=>entry.id===action.queueId);
    if(!entry)return this.options.store.saveQueueAction({...action,queueCleared:1,message:null});
    if(this.queueRevision(action.threadId,entry)!==action.revision)return this.options.store.saveQueueAction({...action,message:'Codex 已收到这条消息，但原队列内容已变化，请在 Codex 中核对该条消息。'});
    try {
      const result=await this.options.bridge.request<{deleted:boolean}>('thread/queue/delete',{threadId:action.threadId,queuedSubmissionId:action.queueId});
      if(result.deleted)return this.options.store.saveQueueAction({...action,queueCleared:1,message:null});
    } catch { /* Confirmed steering is not a failed send; only queue cleanup remains. */ }
    return this.options.store.saveQueueAction({...action,message:'Codex 已收到这条消息，正在同步原队列状态。'});
  }
  private async recoverQueueAction(action:QueueActionRecord):Promise<QueueActionRecord> {
    const delivery=this.options.store.get(action.requestId);
    if(!delivery||delivery.threadId!==action.threadId||delivery.queueId!==action.queueId)return action;
    if(action.status==='deleted'){
      if(delivery.status!=='cancelled')this.update(delivery,{status:'cancelled',error:null});
      return action;
    }
    if(action.status==='pending'||action.status==='unknown'){
      const turnId=await this.findTurn(delivery);
      if(!turnId)return action;
      action=this.options.store.saveQueueAction({...action,status:turnId===action.expectedTurnId?'steered':'started',turnId,message:null});
    }
    if(action.turnId&&!delivery.turnId)this.update(delivery,{status:'accepted',turnId:action.turnId,error:null});
    return action.status==='steered'||action.status==='started'?this.cleanupSteeredQueue(action):action;
  }
  private serial<T>(threadId:string,work:()=>Promise<T>):Promise<T> {
    // Keep one session's mutations ordered without blocking unrelated sessions.
    // A read requested after a write must never join a pre-write observation.
    this.queueReads.delete(threadId);
    const result=(this.chains.get(threadId)??Promise.resolve()).then(work,work);
    const settled=result.then(()=>{},()=>{});
    this.chains.set(threadId,settled);
    void settled.then(()=>{if(this.chains.get(threadId)===settled)this.chains.delete(threadId);});
    return result;
  }
  private update(record:CodexDelivery,changes:Parameters<CodexDeliveryStore['update']>[1]) {
    const updated=this.options.store.update(record.requestId,changes);
    if(updated.turnId&&['running','accepted'].includes(updated.status))this.waitForEvent(updated.threadId,updated.turnId);
    this.options.onChange?.(record.threadId);return updated;
  }
  sendLocal(threadId:string,request:CodexSendRequest):Promise<CodexDelivery> {
    return this.sendPrepared(threadId,request,undefined,'send-now',true);
  }
  observeLocalEvent(event:CodexNotification){
    if(event.method==='butler/connectionClosed'){
      this.checkAfter.clear();
      for(const id of this.options.store.endLocalObservation())this.options.onChange?.(id);
      return;
    }
    const params=event.params as {threadId?:string;turnId?:string;turn?:{id?:string}}|undefined;
    const turnId=params?.turnId??params?.turn?.id;
    if(params?.threadId&&turnId){
      const key=JSON.stringify([params.threadId,turnId]);
      if(event.method==='turn/completed')this.checkAfter.delete(key);
      else if(this.checkAfter.has(key))this.waitForEvent(params.threadId,turnId);
    }
    const changedThread=this.options.store.observeLocalEvent(event);
    if(changedThread)this.options.onChange?.(changedThread);
  }
  send(threadId:string,request:CodexSendRequest,onPrepared?:(record:CodexDelivery)=>void):Promise<CodexDelivery> {
    return this.sendPrepared(threadId,request,onPrepared);
  }
  /** A durable local handoff, not confirmation that native Codex received or executed it. */
  submit(threadId:string,request:CodexSendRequest,whenBusy:'send-now'|'queue'='send-now'):Promise<CodexDelivery> {
    return new Promise((resolve,reject)=>{
      // Keep the original serial transport running after the caller receives
      // its prepared receipt. Also consume a later rejection after resolution.
      void this.sendPrepared(threadId,request,resolve,whenBusy).then(resolve,reject);
    });
  }
  private async joinThread(threadId:string){
    const {bridge}=this.options;
    // This rejoins the thread in the VERIFIED same runtime; it does not spawn a process.
    // Use the existing resume, never append instructions to the turn or send a second RPC.
    const guide=this.options.guideForThread?.(threadId);
    // A routed join must stay a plain settings read until the native router
    // has distinguished a cold load from an already running thread.
    const route:[]|[{ordinaryWorkspaceSession:true}]=typeof guide==='object'?[guide]:[];
    const resumed=await bridge.request<{thread:{id:string;status?:{type:string}}}>('thread/resume',{
      threadId,excludeTurns:true,...typeof guide==='string'?{config:codexGuideConfig(guide)}:{},
    },...route);
    if(resumed.thread?.id!==threadId)throw new Error('Wrong original thread');
    return resumed;
  }
  continueTurn(threadId:string,expectedTurnId:string,{requestId}:{requestId:string},authorize:()=>void){
    return this.serial(threadId,async()=>{
      const {store,bridge,adapter}=this.options;
      authorize();
      const prior=store.get(requestId);
      if(prior){
        if(prior.threadId!==threadId||store.resumeTarget(requestId)!==expectedTurnId)throw conflict('这个回合已结束或更换。');
        if(prior.status!=='failed'||prior.turnId)return prior;
      }
      const check=()=>{authorize();this.assertActiveSession(threadId);};
      check();
      const detail=await adapter.read(threadId,1,{metadataOnly:true});
      if(detail.session.id!==threadId||detail.session.archived)throw conflict('此会话身份不匹配或已归档，未发送。');
      const state=await bridge.status();if(!state.canSend)throw conflict(state.reason);
      check();
      const joined=await this.joinThread(threadId);
      if(joined.thread.status?.type!=='idle')throw conflict('这个回合已结束或更换。');
      const queue=await bridge.request<{data:unknown[];nextCursor?:string|null}>('thread/queue/list',{threadId,limit:1});
      if(queue.data?.length!==0||queue.nextCursor)throw conflict('请先处理原会话中的排队消息。');
      const turns=await bridge.request<{data:{id:string;status:string}[]}>('thread/turns/list',{threadId,sortDirection:'desc',itemsView:'notLoaded',limit:1});
      const last=turns.data?.[0];
      if(last?.id!==expectedTurnId||last.status!=='interrupted')throw conflict('这个回合已结束或更换。');
      check();
      const record=prior?store.update(requestId,{status:'submitting',error:null}):store.reserveResume(threadId,expectedTurnId,requestId);
      let denied=false;
      try{
        const reply=await bridge.request<{turn:{id:string;status:string}}>('turn/start',{
          threadId,turnTrigger:'resume_interrupted_task',input:[],
        },{beforeSend:()=>{try{check();}catch(e){denied=true;throw e;}}});
        if(!validTurnId(reply.turn?.id)||reply.turn.id===expectedTurnId)throw Error('Unexpected continuation receipt');
        return this.update(record,{turnId:reply.turn.id,status:remoteStatus(reply.turn.status)??'accepted',error:null});
      }catch(error){
        // An ambiguous write can already be running. Do not replay it.
        const refused=denied||(error as {delivery?:string})?.delivery==='not-sent';
        const receipt=this.update(record,{status:refused?'failed':'delivery_unknown',error:refused?'未能继续任务，请重试。':'尚未确认继续结果，请核对原会话。'});
        if(denied)throw error;
        return receipt;
      }
    });
  }
  private sendPrepared(threadId:string,request:CodexSendRequest,onPrepared?: (record:CodexDelivery)=>void,whenBusy:'send-now'|'queue'='send-now',nativeEventsOnly=this.options.nativeEventsOnly===true):Promise<CodexDelivery> {
    return this.serial(threadId,async()=>{
      const {store,bridge,adapter}=this.options;
      const ids=attachmentIds(request.attachmentIds);
      if(typeof request.text!=='string'||(!request.text.trim()&&!ids.length))throw invalid('请输入文字或选择图片。');
      const prior=store.prior(threadId,request);
      // Only an explicit retry of a definitely not-submitted attempt may submit again.
      if(prior&&!(prior.status==='failed'&&!prior.turnId&&!prior.queueId)){
        onPrepared?.(prior);return prior;
      }
      this.assertActiveSession(threadId);
      const detail=await adapter.read(threadId,1,{metadataOnly:true});
      if(detail.session.id!==threadId||detail.session.archived)throw conflict('此会话身份不匹配或已归档，未发送。');
      const status=await bridge.status();if(!status.canSend)throw conflict(status.reason);
      let paths:string[]|undefined;
      if(ids.length){
        try {
          if(!this.options.resolveImages)throw new Error('Image resolver unavailable');
          paths=await this.options.resolveImages(ids,threadId,request.requestId);
          if(!Array.isArray(paths)||paths.length!==ids.length||!paths.every(validImagePath))throw new Error('Invalid image resolution');
        } catch{throw invalid('图片暂不可读取，请重新选择后发送。');}
      }
      const turn=sessionTurn('codex',threadId,request.requestId,request.text,paths);
      const input:NativeInput[]=codexTurnInput(turn);
      this.assertActiveSession(threadId);
      let record=prior?store.retry(request.requestId,input,nativeEventsOnly):store.create(threadId,request,input,nativeEventsOnly);
      onPrepared?.(record);this.options.onChange?.(threadId);
      const result=(changes:Parameters<CodexDeliveryStore['update']>[1])=>{
        if(nativeEventsOnly){
          const observed=store.get(request.requestId)!;
          if(observed.turnId)return observed;
        }
        return this.update(record,changes);
      };
      let writeAttempted=false;
      try {
        const resumed=await this.joinThread(threadId);
        if(whenBusy==='send-now'&&resumed.thread.status?.type!=='idle'){
          const state=await this.readInputState(threadId,bridge.request.bind(bridge));
          if(state.canSteer&&state.activeTurnId){
            writeAttempted=true;
            try {
              const reply=await bridge.request<{turnId:string}>('turn/steer',{threadId,expectedTurnId:state.activeTurnId,input,clientUserMessageId:request.requestId});
              if(reply.turnId!==state.activeTurnId)throw new Error('Wrong native turn receipt');
              return result({status:'accepted',turnId:reply.turnId,error:null});
            } catch(error){
              // An explicit parameter rejection cannot have delivered the input.
              // The target may have just completed. Use the regular queue/start
              // path once; a lost reply or mismatched receipt must never replay.
              if((error as {code?:number})?.code!==-32602)throw error;
            }
          }
        }
        writeAttempted=true;
        const queued=await bridge.request<{queuedSubmission:QueueEntry}>('thread/queue/add',{
          threadId,input,clientUserMessageId:request.requestId,
        });
        if(!validTurnId(queued.queuedSubmission?.id)||queued.queuedSubmission.clientUserMessageId!==request.requestId)throw new Error('Unverified submission');
        this.rememberQueueAcknowledgement(request.requestId,input,queued.queuedSubmission.input);
        record=result({queueId:queued.queuedSubmission.id,status:'queued',error:null});
        return nativeEventsOnly?record:await this.startIfIdle(record);
      } catch(error) {
        const definitelyNotSent=!writeAttempted || (record.queueId===null && (error as {delivery?:string})?.delivery==='not-sent');
        const refusal=definitelyNotSent&&(error as {delivery?:string})?.delivery==='not-sent'&&error instanceof Error?error.message.slice(0,600):null;
        return result({status:definitelyNotSent?'failed':'delivery_unknown',error:definitelyNotSent?(refusal||'未能提交到原 Codex 会话；请检查连接。'):nativeEventsOnly?null:'送达情况待核实；系统不会自动重发，请查看原会话。'});
      }
    });
  }
  private async findTurn(record:CodexDelivery,pages?:ReceiptPageCache,expectedInput?:NativeInput[]):Promise<string|null> {
    if(this.options.store.usesNativeEvents(record.requestId))return record.turnId;
    if(this.options.adapter.readReceipt){
      // Native history embeds full image bytes. Fetching 100 recent items can
      // exceed the bridge frame limit even for a new text-only submission.
      // The same local Codex index can identify the exact receipt directly.
      const receipt=await this.options.adapter.readReceipt(record.threadId,record.requestId);
      return receipt?.threadId===record.threadId&&validTurnId(receipt.turnId)
        &&receipt.item.type==='userMessage'&&receipt.item.clientId===record.requestId
        &&hasNativeReceipt(receipt.item.content,record.attachmentIds?.length??0)
        &&(!expectedInput||await this.inputUnchanged(receipt.item.content,expectedInput))?receipt.turnId:null;
    }
    let cursor:string|null=null;
    for(let page=0;page<3;page++) {
      // A queue view may contain many messages, but all inspect the same
      // newest native history. Share each page within this one snapshot only.
      const key:string=`${record.threadId}:${cursor??''}`;
      let pending:Promise<ItemPage>|undefined=pages?.get(key);
      if(!pending){
        pending=this.options.bridge.request<ItemPage>('thread/items/list',{
          threadId:record.threadId,sortDirection:'desc',limit:100,...(cursor?{cursor}:{}),
        });
        pages?.set(key,pending);
      }
      const result:ItemPage=await pending;
      // Only a message in this thread with our exact submission identity is a
      // receipt. Desktop may edit its text or convert localImage to image; that
      // does not undo acceptance. This deliberately does NOT authorize starting
      // a modified queued input: startIfIdle still requires full input equality.
      for(const entry of result.data){
        if(validTurnId(entry.turnId)&&entry.item?.type==='userMessage'&&entry.item.clientId===record.requestId
          &&hasNativeReceipt(entry.item.content,record.attachmentIds?.length??0)
          &&(!expectedInput||await this.inputUnchanged(entry.item.content,expectedInput)))return entry.turnId;
      }
      cursor=result.nextCursor;if(!cursor)break;
    }
    return null;
  }
  private async startIfIdle(record:CodexDelivery):Promise<CodexDelivery> {
    const {bridge}=this.options;
    if(record.queueId&&(this.options.store.queueAction(record.threadId,record.queueId)||this.options.store.unresolvedQueueEdit(record.threadId,record.queueId)))return record;
    const state=await bridge.request<{thread:{id:string;status:{type:string}}}>('thread/read',{threadId:record.threadId,includeTurns:false});
    if(state.thread.id!==record.threadId)throw new Error('Wrong thread');
    const queued=await bridge.request<{data:QueueEntry[];nextCursor:string|null}>('thread/queue/list',{threadId:record.threadId,limit:100});
    const own=queued.data.find(item=>item.id===record.queueId&&item.clientUserMessageId===record.requestId);
    if(!own) {
      const turnId=await this.findTurn(record);
      if(turnId)return this.update(record,{turnId,status:'accepted',error:null});
      // A later page can contain the item. Never label it lost or start out of order.
      if(queued.nextCursor)return record;
      if(withinReceiptGrace(record))return record;
      return this.update(record,{status:'delivery_unknown',error:'原队列中暂未找到这条消息；正在核实，不会重发。'});
    }
    if(!await this.inputUnchanged(own.input,this.options.store.expectedInput(record.requestId))) {
      // Grace only defers the warning. A modified entry is never started here.
      if(withinReceiptGrace(record))return record;
      return this.update(record,{status:'delivery_unknown',error:'原队列中的消息内容已改变；未启动，请在 Codex 核对。'});
    }
    const accepted=record.turnId??await this.findTurn(record);
    if(accepted)return this.update(record,{turnId:accepted,status:'accepted',error:null});
    if(state.thread.status.type!=='idle'||queued.data[0]?.id!==own.id||this.options.isArchived?.(record.threadId))return record;
    const started=await bridge.request<{turn:{id:string;status:string}}>('thread/queue/start',{threadId:record.threadId,queuedSubmissionId:own.id});
    if(!started.turn?.id)throw new Error('No native turn ID');
    return this.update(record,{turnId:started.turn.id,status:remoteStatus(started.turn.status)??'accepted',error:null});
  }
  reconcile(trigger:'timer'|'manual'='manual'):Promise<void> {
    if(this.reconciliation)return this.reconciliation;
    const snapshot=this.timerSnapshot;
    if(trigger==='timer'&&snapshot&&snapshot.revision===this.options.store.reconciliationRevision){
      // Output extends the silence window. A disconnect or evicted key makes
      // that turn due immediately, even if no delivery row changed.
      const now=Date.now();
      if(snapshot.turns.every(key=>(this.checkAfter.get(key)??0)>now))return Promise.resolve();
    }
    this.timerSnapshot=undefined;
    const task=this.reconcilePending(trigger);this.reconciliation=task;
    void task.then(()=>{if(this.reconciliation===task)this.reconciliation=null;},()=>{if(this.reconciliation===task)this.reconciliation=null;});
    return task;
  }
  private async reconcilePending(trigger:'timer'|'manual'):Promise<void> {
    const {store,bridge,adapter}=this.options;
    const edits=store.unresolvedQueueEdits().filter(edit=>!store.usesNativeEvents(edit.requestId));
    // Conditional deletion of a queue entry after a successful, user-requested
    // steer is cleanup. An ambiguous send must never trigger a receipt lookup.
    const actions=store.unresolvedQueueActions().filter(action=>!store.usesNativeEvents(action.requestId)||!!action.turnId||!!store.get(action.requestId)?.turnId);
    // Keep the queue pump and uncertain handoffs responsive. Known live turns
    // need a status read only after silence, reconnect, or explicit recovery.
    const records=store.pending(true),turns:string[]=[],pending:CodexDelivery[]=[];
    const now=Date.now();
    for(const record of records){
      if(record.turnId&&['accepted','running'].includes(record.status)){
        const key=JSON.stringify([record.threadId,record.turnId]);
        turns.push(key);
        if(trigger==='timer'&&(this.checkAfter.get(key)??0)>now)continue;
      }
      pending.push(record);
    }
    // Only live turns can wait for events. Capture the revision before any
    // asynchronous work so concurrent ledger changes always wake the timer.
    if(!actions.length&&!edits.length&&turns.length===records.length){
      this.timerSnapshot={revision:store.reconciliationRevision,turns};
    }
    if((!pending.length&&!actions.length&&!edits.length)||!(await bridge.status()).canSend)return;
    const threads=[...new Set([...edits,...actions,...pending].map(item=>item.threadId))];
    const turnReads=new Map<string,Promise<{status:string;latestTurn?:{id:string;status:string}|null}>>();
    const reconcileThread=async(threadId:string)=>{
      const background=async(work:()=>Promise<void>)=>{
        const view=this.queueReads.get(threadId);
        if(view)await view.catch(()=>{});
        await this.serial(threadId,work);
      };
      // Release the session lock after each receipt so an interactive request
      // never waits for the whole background history sweep.
      for(const edit of edits.filter(item=>item.threadId===threadId))await background(async()=>{
        const current=store.unresolvedQueueEdit(threadId,edit.queueId);
        if(current)try{await this.recoverQueueEdit(current);}catch{/* Never replay an uncertain mutation. */}
      });
      for(const action of actions.filter(item=>item.threadId===threadId))await background(async()=>{
        const current=store.queueAction(threadId,action.queueId);
        if(current)try{await this.recoverQueueAction(current);}catch{/* Retain the durable receipt for the next check. */}
      });
      for(const saved of pending.filter(item=>item.threadId===threadId))await background(async()=>{
        // Interactive work may have completed or cancelled this record while
        // reconciliation was waiting. Re-read it under the session lock.
        let record=store.get(saved.requestId);
        if(!record||['completed','failed','interrupted','cancelled'].includes(record.status))return;
        try {
          if(record.queueId&&store.unresolvedQueueEdit(record.threadId,record.queueId))return;
          const action=record.queueId?store.queueAction(record.threadId,record.queueId):null;
          if(action){
            await this.recoverQueueAction(action);
            record=store.get(record.requestId)!;
            if(!record.turnId)return;
          }
          if(record.turnId) {
            const key=JSON.stringify([record.threadId,record.turnId]);
            let read=trigger==='timer'?turnReads.get(key):undefined;
            if(!read){
              read=adapter.readTurnStatus?.(record.threadId,record.turnId)??adapter.readTurn(record.threadId,record.turnId);
              turnReads.set(key,read);
            }
            const state=await read;
            if(trigger==='timer'&&remoteStatus(state.status)==='running')this.waitForEvent(record.threadId,record.turnId);
            const status=remoteStatus(state.status);
            if(status==='running'&&['running','accepted'].includes(record.status)&&await nativeTurnWasSuperseded(bridge,record.threadId,record.turnId,state.latestTurn)){
              // A live control or another observer may have resolved the receipt
              // while the metadata checks were awaiting the native process.
              const current=store.get(record.requestId);
              if(current?.status===record.status&&current.turnId===record.turnId&&current.queueId===record.queueId&&current.updatedAt===record.updatedAt)this.update(record,{status:'failed',error:STALE_NATIVE_RECEIPT_ERROR});
            }else if(status&&status!==record.status)this.update(record,{status,error:status==='failed'?'Codex 原回合失败，请查看原会话。':null});
          } else if(record.status==='queued') {
            await this.startIfIdle(record);
          } else if(record.status==='delivery_unknown') {
            if(store.resumeTarget(record.requestId)||record.queueId&&store.queueAction(record.threadId,record.queueId))return;
            // Prove acceptance by the native receipt's exact client ID.
            // No new queue/add request is issued during reconciliation.
            const turnId=await this.findTurn(record);
            if(turnId) this.update(record,{turnId,status:'accepted',error:null});
            else {
              let cursor:string|null=null;
              for(let page=0;page<3;page++) {
                const result:{data:QueueEntry[];nextCursor:string|null}=await bridge.request('thread/queue/list',{threadId:record.threadId,limit:100,...(cursor?{cursor}:{})});
                let entry:QueueEntry|undefined;
                for(const item of result.data){if(item.clientUserMessageId===record.requestId&&await this.inputUnchanged(item.input,store.expectedInput(record.requestId))){entry=item;break;}}
                if(entry){this.update(record,{queueId:entry.id,status:'queued',error:null});break;}
                cursor=result.nextCursor;if(!cursor)break;
              }
            }
          }
        } catch {
          if(record.status==='queued')this.update(record,{status:'delivery_unknown',error:'原会话连接中断；送达情况待核实，不会自动重发。'});
        }
      });
    };
    // Bound native RPC pressure while letting other sessions pass a slow one.
    let index=0;
    await Promise.all(Array.from({length:Math.min(4,threads.length)},async()=>{
      while(index<threads.length)await reconcileThread(threads[index++]);
    }));
  }
  async drain(){
    while(this.reconciliation||this.chains.size||this.pendingQueueViews.size)await Promise.allSettled([...(this.reconciliation?[this.reconciliation]:[]),...this.chains.values(),...this.pendingQueueViews]);
  }
}
