import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,existsSync,lstatSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {acceptanceView,type AcceptanceRecord,type AcceptanceSource,type AcceptanceEvidence,type AcceptanceCase,type AcceptanceReview,type AcceptanceView} from '../../shared/acceptance.js';
import {acceptanceRequest,type AutomaticReport} from './automatic.js';
import type {AgentTaskOverview} from '../../shared/agent-task-center.js';
import type {AgentTaskTarget} from '../../shared/agent-task-center.js';

const identifier=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),uuid=z.string().uuid();
const base={requestId:uuid,expectedRevision:z.number().int().min(0)};
const kind=z.enum(['screenshot','video','text']);
export const checkSchema=z.object({id:identifier,title:z.string().trim().min(1).max(300),method:z.string().trim().min(1).max(2000),expected:z.string().trim().min(1).max(2000),requiredEvidence:z.array(kind).min(1).max(3).refine(v=>new Set(v).size===v.length)}).strict();
export const planSchema=z.object({...base,checks:z.array(checkSchema).min(1).max(50).refine(v=>new Set(v.map(c=>c.id)).size===v.length)}).strict();
const evidenceSchema=z.object({name:z.string().regex(/^[^/\\\x00-\x1f]{1,180}$/),mime:z.enum(['image/png','image/jpeg','image/webp','video/webm','video/mp4','text/plain','text/markdown','application/json']),base64:z.string().max(12_000_000),description:z.string().trim().min(1).max(2000),inspected:z.boolean()}).strict();
export const roundSchema=z.object({...base,sourceVersion:z.string().min(1).max(500),provenance:z.object({entry:z.string().trim().min(1).max(2000),environment:z.string().trim().min(1).max(1000),commit:z.string().regex(/^[a-f0-9]{7,64}$/).optional(),capturedAt:z.iso.datetime({offset:true})}).strict(),cases:z.array(z.object({id:identifier,status:z.enum(['pass','fail','blocked']),observation:z.string().trim().min(1).max(4000),surface:z.enum(['web','desktop','cli','mobile','bot']),evidence:z.array(evidenceSchema).max(12)}).strict()).min(1).max(50).refine(v=>new Set(v.map(c=>c.id)).size===v.length)}).strict();
export const reviewSchema=z.object({...base,checkId:identifier,roundId:uuid,decision:z.enum(['accept','request_changes']),reason:z.string().trim().min(1).max(2000),region:z.object({evidenceId:uuid,x:z.number().min(0).max(1),y:z.number().min(0).max(1),width:z.number().positive().max(1),height:z.number().positive().max(1)}).strict().refine(r=>r.x+r.width<=1.000001&&r.y+r.height<=1.000001).optional()}).strict();
export function acceptanceError(code:string,status=409){return Object.assign(Error(code),{code,status});}
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const key=(target:AgentTaskTarget)=>target.kind+':'+target.id;
export interface AcceptanceBackend {source(target:AgentTaskTarget):AcceptanceSource;repair?(target:AgentTaskTarget,requestId:string,text:string):Promise<unknown>;automatic?(target:AgentTaskTarget,source:AcceptanceSource,previous?:AcceptanceRecord):AutomaticReport|null;finish?(target:AgentTaskTarget,requestId:string,version:string):Promise<unknown>}

/** Additive, private storage. Connections are short lived; domain writes and receipts commit together. */
export class AcceptanceService {
 private delivering:Promise<void>|undefined;
 constructor(private directory:string,private backend:AcceptanceBackend,private onEvidence?:(view:AcceptanceView)=>void){}
 private database<T>(fn:(db:DatabaseSync)=>T):T {
  mkdirSync(this.directory,{recursive:true,mode:0o700});
  const dir=lstatSync(this.directory);if(dir.isSymbolicLink()||!dir.isDirectory()||(dir.mode&0o077))throw acceptanceError('ACCEPTANCE_UNSAFE_STORAGE');
  const file=join(this.directory,'acceptance.sqlite');
  for(const p of [file,file+'-wal',file+'-shm'])if(existsSync(p)){const s=lstatSync(p);if(s.isSymbolicLink()||!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.())throw acceptanceError('ACCEPTANCE_UNSAFE_STORAGE');}
  const db=new DatabaseSync(file);chmodSync(file,0o600);
  try{
   db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
   if(Number(db.prepare('PRAGMA user_version').get()!.user_version)>1)throw acceptanceError('ACCEPTANCE_SCHEMA_UNSUPPORTED');
   db.exec(`CREATE TABLE IF NOT EXISTS reports(target TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY,target TEXT NOT NULL,meta TEXT NOT NULL,bytes BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS repairs(id TEXT PRIMARY KEY,target TEXT NOT NULL,hash TEXT NOT NULL,text TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS automation(target TEXT PRIMARY KEY,version TEXT NOT NULL,eligible INTEGER NOT NULL,completed TEXT,error INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS automatic_settings(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS completions(id TEXT PRIMARY KEY,target TEXT NOT NULL,version TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0);
    PRAGMA user_version=1;`);
   return fn(db);
  }finally{db.close();}
 }
 private record(db:DatabaseSync,target:AgentTaskTarget):AcceptanceRecord {
  const row=db.prepare('SELECT body FROM reports WHERE target=?').get(key(target));
  return row?JSON.parse(String(row.body)):{version:1,target,revision:0,checks:[],rounds:[],reviews:[]};
 }
 detail(target:AgentTaskTarget){const source=this.backend.source(target);return this.database(db=>{const view=acceptanceView(this.record(db,target),source),auto=db.prepare('SELECT * FROM automation WHERE target=?').get(key(target));if(auto?.eligible&&(!view.checks.length||view.automatic))view.generation=auto.error?'failed':auto.completed===source.version?'ready':'waiting';return view;});}
 assertAccepted(target:AgentTaskTarget){
  if(!existsSync(join(this.directory,'acceptance.sqlite')))return;
  const record=this.database(db=>{const r=this.record(db,target);if(!r.checks.length&&db.prepare('SELECT eligible FROM automation WHERE target=?').get(key(target))?.eligible)throw acceptanceError('ACCEPTANCE_CHECKS_PENDING');return r;});
  if(record.checks.length&&!acceptanceView(record,this.backend.source(target)).complete)throw acceptanceError('ACCEPTANCE_CHECKS_PENDING');
 }
 private write(target:AgentTaskTarget,operation:string,input:{requestId:string;expectedRevision:number},update:(record:AcceptanceRecord,db:DatabaseSync,source:AcceptanceSource)=>void,automatic=false){
  const source=this.backend.source(target);
  this.database(db=>{
   db.exec('BEGIN IMMEDIATE');
   try{
    const digest=hash(JSON.stringify({target,operation,input})),old=db.prepare('SELECT hash FROM receipts WHERE id=?').get(input.requestId);
    if(old){if(old.hash!==digest)throw acceptanceError('ACCEPTANCE_REQUEST_CONFLICT');db.exec('COMMIT');return;}
    const record=this.record(db,target);if(!automatic&&record.revision!==input.expectedRevision)throw acceptanceError('ACCEPTANCE_REVISION_CHANGED');
    update(record,db,source);record.revision++;
    const body=JSON.stringify(record);if(Buffer.byteLength(body)>8*1024*1024)throw acceptanceError('ACCEPTANCE_STORAGE_LIMIT');
    db.prepare('INSERT INTO reports VALUES(?,?) ON CONFLICT(target) DO UPDATE SET body=excluded.body').run(key(target),body);
    db.prepare('INSERT INTO receipts VALUES(?,?)').run(input.requestId,digest);db.exec('COMMIT');
   }catch(e){db.exec('ROLLBACK');throw e;}
  });
  const view=this.detail(target);
  if(this.onEvidence&&(operation==='round'||operation==='automatic'))try{this.onEvidence(structuredClone(view));}catch{/* Observation cannot change evidence, reviews or delivery. */}
  return view;
 }
 plan(target:AgentTaskTarget,raw:unknown){const input=planSchema.parse(raw);return this.write(target,'plan',input,record=>{
  if(record.rounds.length&&record.checks.some(c=>JSON.stringify(input.checks.find(i=>i.id===c.id))!==JSON.stringify(c)))throw acceptanceError('ACCEPTANCE_PLAN_FROZEN');
  record.checks=input.checks;
 });}
 round(target:AgentTaskTarget,raw:unknown){const input=roundSchema.parse(raw);return this.write(target,'round',input,(record,db,source)=>this.appendRound(target,input,record,db,source));}
 private appendRound(target:AgentTaskTarget,input:z.infer<typeof roundSchema>,record:AcceptanceRecord,db:DatabaseSync,source:AcceptanceSource){
  if(source.version!==input.sourceVersion)throw acceptanceError('ACCEPTANCE_SOURCE_CHANGED');
  if(record.rounds.length>=100)throw acceptanceError('ACCEPTANCE_ROUND_LIMIT');
  const cases:AcceptanceCase[]=[];let total=0;
  for(const item of input.cases){
   const check=record.checks.find(c=>c.id===item.id);if(!check)throw acceptanceError('ACCEPTANCE_CHECK_NOT_FOUND',400);
   const evidence:AcceptanceEvidence[]=item.evidence.map(file=>{
    const bytes=Buffer.from(file.base64,'base64');total+=bytes.length;
    if(!bytes.length||bytes.length>8*1024*1024||total>16*1024*1024||bytes.toString('base64')!==file.base64)throw acceptanceError('ACCEPTANCE_EVIDENCE_SIZE',400);
    validateMedia(bytes,file.mime);
    const meta:AcceptanceEvidence={id:randomUUID(),name:file.name,mime:file.mime,kind:file.mime.startsWith('image/')?'screenshot':file.mime.startsWith('video/')?'video':'text',bytes:bytes.length,sha256:hash(bytes),description:file.description,inspected:file.inspected};
    db.prepare('INSERT INTO evidence VALUES(?,?,?,?)').run(meta.id,key(target),JSON.stringify(meta),bytes);return meta;
   });
   const missing=check.requiredEvidence.filter(type=>!evidence.some(e=>e.kind===type&&e.inspected));
   cases.push({...item,evidence,missing,status:item.status==='pass'&&missing.length?'uncertain':item.status});
  }
  const stored=Number(db.prepare('SELECT coalesce(sum(length(bytes)),0) AS size FROM evidence WHERE target=?').get(key(target))!.size);
  if(stored>256*1024*1024)throw acceptanceError('ACCEPTANCE_STORAGE_LIMIT');
  record.rounds.push({id:randomUUID(),at:Date.now(),sourceVersion:input.sourceVersion,provenance:input.provenance,cases});
 }
 /** Persist a rollout baseline first; historical completed tasks remain read-only. */
 observe(overview:AgentTaskOverview){
  if(!this.backend.automatic||overview.warnings.length)return;
  const targets=this.database(db=>{
   db.exec('BEGIN IMMEDIATE');
   try{
    const initial=!db.prepare("SELECT id FROM automatic_settings WHERE id='enabled'").get(),pending:AgentTaskTarget[]=[];
    for(const t of overview.tasks){
     const old=db.prepare('SELECT * FROM automation WHERE target=?').get(key(t));
     const eligible=old?!!old.eligible||old.version!==t.version&&['running','review','changes'].includes(t.state):!initial||['running','ready','waiting'].includes(t.state);
     if(!old||old.version!==t.version||!!old.eligible!==eligible)db.prepare('INSERT INTO automation(target,version,eligible) VALUES(?,?,?) ON CONFLICT(target) DO UPDATE SET version=excluded.version,eligible=excluded.eligible').run(key(t),t.version,Number(eligible));
     if(eligible&&['review','changes','blocked','failed'].includes(t.state)&&!(t.kind==='super'&&old?.completed===t.version&&!old.error))pending.push({kind:t.kind,id:t.id});
    }
    db.prepare("INSERT OR IGNORE INTO automatic_settings VALUES('enabled')").run();db.exec('COMMIT');return pending;
   }catch(e){db.exec('ROLLBACK');throw e;}
  });
  for(const target of targets){
   try{
    const source=this.backend.source(target),state=this.database(db=>db.prepare('SELECT completed FROM automation WHERE target=?').get(key(target)));
    if(state?.completed===source.version)continue;
    const view=this.detail(target);if(view.checks.length&&!view.automatic)continue;
    const report=this.backend.automatic(target,source,view);if(!report)continue;
    this.publishAutomatic(target,report);
    this.database(db=>db.prepare('UPDATE automation SET completed=?,error=0 WHERE target=?').run(source.version,key(target)));
   }catch{this.database(db=>db.prepare('UPDATE automation SET error=1 WHERE target=?').run(key(target)));}
  }
 }
 publishAutomatic(target:AgentTaskTarget,report:AutomaticReport){
  const view=this.detail(target),requestId=acceptanceRequest('automatic-v1:'+key(target)+':'+report.round.sourceVersion);
  const input=roundSchema.parse({requestId,expectedRevision:view.revision,...report.round});
  const checks=planSchema.parse({requestId,expectedRevision:view.revision,checks:report.checks}).checks;
  // Deterministic receipt input survives a restart between report commit and observer checkpoint.
  return this.write(target,'automatic',{requestId,expectedRevision:0},(record,db,source)=>{
   if(record.checks.length&&!record.automatic)throw acceptanceError('ACCEPTANCE_MANUAL_PLAN');
   record.automatic??={version:1,...(report.criteria?{criteria:report.criteria}:{})};delete record.delivery;
   for(const check of checks){const old=record.checks.find(c=>c.id===check.id);if(old&&JSON.stringify(old)!==JSON.stringify(check))throw acceptanceError('ACCEPTANCE_PLAN_FROZEN');if(!old)record.checks.push(check);}
   if(record.checks.length>50)throw acceptanceError('ACCEPTANCE_STORAGE_LIMIT');
   this.appendRound(target,input,record,db,source);
  },true);
 }
 /** Review is the only human action. Native completion/repair keeps its own durable request identity. */
 async decide(target:AgentTaskTarget,raw:unknown,actor:string){
  const input=reviewSchema.parse(raw),view=this.review(target,input,actor);
  if(!view.automatic)return view;
  const operation=acceptanceRequest('decision:'+input.requestId);
  if(input.decision==='request_changes'){
   const pending=this.database(db=>db.prepare('SELECT id FROM repairs WHERE id=?').get(operation));
   if(view.source.canRepair||pending){try{await this.repair(target,{requestId:operation,expectedRevision:input.expectedRevision+1});}catch{this.delivery(target,'pending',view.source.version);throw acceptanceError('ACCEPTANCE_DELIVERY_PENDING',503);}}
   return this.delivery(target,view.source.canRepair||pending?'repairing':'recorded');
  }
  if(view.complete&&this.backend.finish){
   const saved=this.database(db=>{db.prepare('INSERT OR IGNORE INTO completions(id,target,version) VALUES(?,?,?)').run(operation,key(target),view.source.version);return db.prepare('SELECT * FROM completions WHERE id=?').get(operation)!;});
   if(!saved.done){try{await this.backend.finish(target,operation,String(saved.version));this.database(db=>db.prepare('UPDATE completions SET done=1 WHERE id=?').run(operation));}catch{this.delivery(target,'pending',view.source.version);throw acceptanceError('ACCEPTANCE_DELIVERY_PENDING',503);}}
   return this.delivery(target,'accepted',view.source.version);
  }
  return view;
 }
 /** Resume only persisted human decisions; never invent an acceptance or a repair request. */
 resumeDeliveries():Promise<void>{return this.delivering??=(async()=>{
  const pending=this.database(db=>({completions:db.prepare('SELECT * FROM completions WHERE done=0').all(),repairs:db.prepare('SELECT * FROM repairs WHERE done=0').all()}));
  for(const [kind,rows] of Object.entries(pending))for(const row of rows){
   try{
    const target=this.database(db=>{const r=db.prepare('SELECT body FROM reports WHERE target=?').get(row.target!);return r?(JSON.parse(String(r.body)) as AcceptanceRecord).target:null;});if(!target)continue;
    if(kind==='completions'){
     const view=this.detail(target);if(view.source.version!==row.version||!view.complete||!this.backend.finish)continue;
     await this.backend.finish(target,String(row.id),String(row.version));this.database(db=>db.prepare('UPDATE completions SET done=1 WHERE id=?').run(row.id!));this.delivery(target,'accepted',String(row.version));
    }else if(this.backend.repair){
     await this.backend.repair(target,String(row.id),String(row.text));this.database(db=>db.prepare('UPDATE repairs SET done=1 WHERE id=?').run(row.id!));
     // A repair may already have produced a new report before an ACK was recovered.
     if(this.detail(target).delivery==='pending')this.delivery(target,'repairing');
    }
   }catch{/* Keep the original receipt and retry later, without widening task authority. */}
  }
 })().finally(()=>{this.delivering=undefined;});}
 async waitForDelivery(){await this.delivering;}
 private delivery(target:AgentTaskTarget,value:NonNullable<AcceptanceRecord['delivery']>,version?:string){this.database(db=>{const r=this.record(db,target);if(version&&r.rounds.at(-1)?.sourceVersion!==version)return;r.delivery=value;db.prepare('UPDATE reports SET body=? WHERE target=?').run(JSON.stringify(r),key(target));});return this.detail(target);}
 review(target:AgentTaskTarget,raw:unknown,actor:string){const input=reviewSchema.parse(raw);return this.write(target,'review',input,(record,_db,source)=>{
  if(record.reviews.length>=1000)throw acceptanceError('ACCEPTANCE_REVIEW_LIMIT');
  const item=acceptanceView(record,source).items.find(i=>i.check.id===input.checkId);
  if(!item?.result||item.roundId!==input.roundId||item.state==='stale')throw acceptanceError('ACCEPTANCE_RESULT_CHANGED');
  if(input.decision==='accept'&&(!source.canReview||item.result.status!=='pass'))throw acceptanceError('ACCEPTANCE_EVIDENCE_REQUIRED');
  if(input.region&&!item.result.evidence.some(e=>e.id===input.region!.evidenceId&&e.kind==='screenshot'))throw acceptanceError('ACCEPTANCE_REGION_INVALID',400);
  const {requestId,expectedRevision,...review}=input;
  record.reviews.push({...review,id:requestId,at:Date.now(),actor});
 });}
 // Historical evidence is immutable and scoped by target; reading it must not re-run native verification.
 evidence(target:AgentTaskTarget,id:string){uuid.parse(id);return this.database(db=>{
  const row=db.prepare('SELECT meta,bytes FROM evidence WHERE id=? AND target=?').get(id,key(target));if(!row)throw acceptanceError('ACCEPTANCE_EVIDENCE_NOT_FOUND',404);
  const meta=JSON.parse(String(row.meta)) as AcceptanceEvidence,bytes=Buffer.from(row.bytes as Uint8Array);
  if(hash(bytes)!==meta.sha256)throw acceptanceError('ACCEPTANCE_EVIDENCE_CHANGED');
  return {...meta,base64:bytes.toString('base64')};
 });}
 async repair(target:AgentTaskTarget,raw:unknown){
  const input=z.object({...base}).strict().parse(raw),digest=hash(JSON.stringify({target,input}));
  const receipt=this.database(db=>db.prepare('SELECT * FROM repairs WHERE id=?').get(input.requestId));
  if(receipt&&receipt.hash!==digest)throw acceptanceError('ACCEPTANCE_REQUEST_CONFLICT');
  if(receipt?.done)return this.detail(target);
  const view=this.detail(target);
  if(!this.backend.repair)throw acceptanceError('ACCEPTANCE_REPAIR_UNAVAILABLE');
  let text=receipt?String(receipt.text):'';
  if(!receipt){
   if(!view.source.canRepair||view.revision!==input.expectedRevision)throw acceptanceError('ACCEPTANCE_REVISION_CHANGED');
   if(!view.feedback)throw acceptanceError('ACCEPTANCE_NO_FEEDBACK');
   text='请在原任务范围内修复以下验收问题，保留已通过部分，并为受影响检查补充实测证据。续修可能使用新的隔离副本：先核对当前文件；若尚未包含上一轮修改，依据原任务附带的完整上一轮产物，在原授权范围恢复这些修改，再处理退回意见。不得假定旧修改已在新副本中，也不得丢失已通过部分。\n\n'+view.feedback;
   if(view.automatic?.criteria)text+='\n\n复验必须保持下列原始 evaluation 的 id、criterion、method 完全一致，逐项引用最终版本的真实证据；不得降低或重写标准：\n'+JSON.stringify(view.automatic.criteria);
   if(text.length>3000)throw acceptanceError('ACCEPTANCE_FEEDBACK_TOO_LONG',400);
   this.database(db=>db.prepare('INSERT INTO repairs(id,target,hash,text) VALUES(?,?,?,?)').run(input.requestId,key(target),digest,text));
  }
  // Native task API owns durable deduplication. Retry only this exact request and frozen feedback.
  await this.backend.repair(target,input.requestId,text);
  this.database(db=>db.prepare('UPDATE repairs SET done=1 WHERE id=?').run(input.requestId));return this.detail(target);
 }
}

function validateMedia(b:Buffer,mime:string){
 const good=mime==='image/png'?b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
  mime==='image/jpeg'?b[0]===255&&b[1]===216&&b[2]===255:
  mime==='image/webp'?b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP':
  mime==='video/webm'?b.subarray(0,4).equals(Buffer.from([26,69,223,163])):
  mime==='video/mp4'?b.toString('ascii',4,8)==='ftyp':!b.includes(0)&&Buffer.from(b.toString('utf8')).equals(b);
 if(!good)throw acceptanceError('ACCEPTANCE_EVIDENCE_FORMAT',400);
}
