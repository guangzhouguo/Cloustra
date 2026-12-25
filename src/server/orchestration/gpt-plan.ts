import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {mkdirSync,lstatSync,chmodSync,writeFileSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {executionPlanSchema} from '../../shared/gpt-plan-schema.js';
import {leadRequestId,leadHash} from './dsh-lead.js';
import type {GptExecutionPlan,GptPlanCapabilities,GptPlanDetail,GptPlanRecord,GptPlanResult,GptPlanScope} from '../../shared/gpt-plan.js';

export const planError=(code:string,status=409)=>Object.assign(Error(code),{code,status});
const name=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),uuid=z.string().uuid();
export {executionPlanSchema} from '../../shared/gpt-plan-schema.js';
export const planScopeSchema=z.object({text:z.boolean(),profileIds:z.array(name).max(32),maxTasksPerDay:z.number().int().min(1).max(20)}).strict();
export const planSubmitSchema=z.object({requestId:uuid,plan:executionPlanSchema}).strict();
export const planReviseSchema=planSubmitSchema.extend({planId:uuid,expectedRevision:z.number().int().min(1).max(3),reason:z.string().trim().min(1).max(1000)}).strict();
export interface PlanBackend {
 profiles():GptPlanCapabilities['profiles'];
 prepare(plan:GptExecutionPlan,requestId:string):string;
 findPrepared(plan:GptExecutionPlan,requestId:string):string|null;
 result(plan:GptExecutionPlan,taskId:string):GptPlanResult;
 action(plan:GptExecutionPlan,taskId:string,action:'start'|'cancel'|'reconcile',requestId:string,reason?:string):Promise<void>;
 accept(plan:GptExecutionPlan,taskId:string,input:unknown):Promise<void>;
}
interface Grant {id:string;tokenHash:string;scope:GptPlanScope;expiresAt:number;lastToolAt:number|null}
/** GPT proposes. Only an enrolled backend can execute; model text never becomes shell code. */
export class GptPlanService {
 intakeGuard?: (id:string,plan:GptExecutionPlan,owner:string)=>void;
 readonly credentialPath:string;
 private db:DatabaseSync;private active=new Map<string,Promise<void>>();private closed=false;
 constructor(dataDir:string,private backend:PlanBackend){
  this.credentialPath=join(dataDir,'gpt-plan-connection.json');
  createPrivateDirectory(dataDir);const d=lstatSync(dataDir);
  if(!d.isDirectory()||d.isSymbolicLink()||!privatePath(dataDir,d))throw planError('PLAN_UNSAFE_STORAGE');
  const file=join(dataDir,'gpt-plans.sqlite');try{const f=lstatSync(file);if(!f.isFile()||f.isSymbolicLink()||f.nlink!==1||!privatePath(file,f))throw planError('PLAN_UNSAFE_STORAGE');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  this.db=new DatabaseSync(file);chmodSync(file,0o600);this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)>1)throw planError('PLAN_SCHEMA_UNSUPPORTED');
  this.db.exec(`CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, hash TEXT NOT NULL, target TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
   PRAGMA user_version=1;`);
 }
 private grant():Grant|null{const r=this.db.prepare('SELECT body FROM settings WHERE id=1').get();return r?JSON.parse(String(r.body)):null;}
 capabilities():GptPlanCapabilities{const g=this.grant();return {available:true,enabled:!!g&&g.expiresAt>Date.now(),scope:g?.scope??{text:false,profileIds:[],maxTasksPerDay:5},expiresAt:g?.expiresAt??null,lastToolAt:g?.lastToolAt??null,maxRevisions:3,profiles:this.backend.profiles()};}
 configure(raw:unknown){const scope=planScopeSchema.parse(raw),profiles=this.backend.profiles();if(scope.profileIds.some(id=>!profiles.some(p=>p.id===id)))throw planError('PLAN_PROFILE_DENIED',403);
  const token=randomBytes(32).toString('base64url'),g:Grant={id:randomUUID(),tokenHash:leadHash(token),scope,expiresAt:Date.now()+30*86400000,lastToolAt:null};
  const temp=this.credentialPath+'.'+randomUUID();writeFileSync(temp,JSON.stringify({token}),{mode:0o600,flag:'wx'});
  this.db.prepare('INSERT INTO settings VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(JSON.stringify(g));renameSync(temp,this.credentialPath);return this.capabilities();
 }
 revoke(){this.db.prepare('DELETE FROM settings').run();return this.capabilities();}
 owner(){const g=this.grant();if(!g||g.expiresAt<=Date.now())throw planError('PLAN_DISABLED',403);return g.id;}
 authorizeOwner(owner:string){if(this.owner()!==owner)throw planError('PLAN_ACCESS_DENIED',401);return owner;}
 catalog(owner:string){this.authorizeOwner(owner);const c=this.capabilities();return {...c,profiles:c.profiles.filter(p=>c.scope.profileIds.includes(p.id))};}
 authorize(token:string):string{const g=this.grant(),actual=Buffer.from(leadHash(token)),expected=Buffer.from(g?.tokenHash??'0'.repeat(64));if(!g||g.expiresAt<=Date.now()||!timingSafeEqual(actual,expected))throw planError('PLAN_ACCESS_DENIED',401);g.lastToolAt=Date.now();this.db.prepare('UPDATE settings SET body=? WHERE id=1').run(JSON.stringify(g));return g.id;}
 private assertScope(plan:GptExecutionPlan,owner:string){const g=this.grant();if(!g||g.id!==owner||g.expiresAt<=Date.now())throw planError('PLAN_ACCESS_DENIED',403);
  if(plan.target.kind==='text'){if(!g.scope.text)throw planError('PLAN_TEXT_DENIED',403);}
  else{const t=plan.target,p=this.backend.profiles().find(p=>p.id===t.profileId);if(!g.scope.profileIds.includes(t.profileId)||!p)throw planError('PLAN_PROFILE_DENIED',403);if(p.digest!==t.profileDigest)throw planError('PLAN_CONTRACT_CHANGED');}
 }
 private read(id:string,owner?:string):GptPlanRecord{const r=this.db.prepare('SELECT owner,body FROM plans WHERE id=?').get(id);if(!r||owner&&r.owner!==owner)throw planError('PLAN_NOT_FOUND',404);return JSON.parse(String(r.body));}
 private write(r:GptPlanRecord,message?:string){r.updatedAt=Date.now();if(message)r.events.push({at:r.updatedAt,message});this.db.prepare('UPDATE plans SET body=? WHERE id=?').run(JSON.stringify(r),r.id);}
 private replay(id:string,payload:unknown){const r=this.db.prepare('SELECT hash,target FROM receipts WHERE id=?').get(id);if(r&&r.hash!==leadHash(payload))throw planError('PLAN_REQUEST_CONFLICT');return r?String(r.target):null;}
 private tx(fn:()=>void){this.db.exec('BEGIN IMMEDIATE');try{fn();this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}}
 private saveRequest(id:string,payload:unknown,target:string){this.db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(id,leadHash(payload),target);}
 submittedId(requestId:string,owner:string){const r=this.db.prepare('SELECT target FROM receipts WHERE id=?').get(requestId);if(!r)return null;const p=this.db.prepare('SELECT id FROM plans WHERE id=? AND owner=?').get(String(r.target),owner);return p?String(p.id):null;}
 detail(id:string,owner?:string):GptPlanDetail{const r=this.read(id,owner),v=r.revisions.at(-1)!;let taskId=v.taskId;
  // Read-only lookup closes a crash after child creation but before our ACK. No new work here.
  if(!taskId&&v.phase==='preparing')taskId=this.backend.findPrepared(v.plan,v.prepareRequestId);
  return {...r,result:taskId?this.backend.result(v.plan,taskId):null};
 }
 taskRecords():GptPlanRecord[]{return this.db.prepare('SELECT body FROM plans ORDER BY rowid DESC LIMIT 50').all().map(row=>{const r:GptPlanRecord=JSON.parse(String(row.body));const v=r.revisions.at(-1)!;if(!v.taskId&&v.phase==='preparing')v.taskId=this.backend.findPrepared(v.plan,v.prepareRequestId);return r;});}
 list(){return this.db.prepare('SELECT id FROM plans ORDER BY rowid DESC LIMIT 50').all().map(r=>this.detail(String(r.id)));}
 private revision(plan:GptExecutionPlan,index:number,reason:string|null){const key=randomUUID();return {revision:index,plan,createdAt:Date.now(),reason,taskId:null,prepareRequestId:leadRequestId(key+':prepare'),startRequestId:leadRequestId(key+':start'),phase:'preparing' as const,error:null};}
 async submit(raw:unknown,owner:string){const input=planSubmitSchema.parse(raw),payload={owner,action:'submit',input},old=this.replay(input.requestId,payload);if(old)return this.detail(old,owner);
  this.intakeGuard?.(input.requestId,input.plan,owner);
  this.assertScope(input.plan,owner);const now=Date.now(),r:GptPlanRecord={id:randomUUID(),createdAt:now,updatedAt:now,cancelled:false,revisions:[this.revision(input.plan,1,null)],events:[]};
  this.tx(()=>{const count=this.db.prepare('SELECT body FROM plans WHERE owner=?').all(owner).map(v=>JSON.parse(String(v.body)) as GptPlanRecord).flatMap(p=>p.revisions).filter(v=>v.createdAt>now-86400000).length;if(count>=this.grant()!.scope.maxTasksPerDay)throw planError('PLAN_DAILY_LIMIT');this.db.prepare('INSERT INTO plans VALUES(?,?,?)').run(r.id,owner,JSON.stringify(r));this.saveRequest(input.requestId,payload,r.id);this.write(r,'结构化计划已保存，交由 DSH 按既有权限执行；本机试运行不代表真实 GPT 调用。');});
  await this.launch(r.id);return this.detail(r.id,owner);
 }
 async revise(raw:unknown,owner:string){const input=planReviseSchema.parse(raw),payload={owner,action:'revise',input},old=this.replay(input.requestId,payload);if(old)return this.detail(old,owner);
  const r=this.read(input.planId,owner),v=r.revisions.at(-1)!,d=this.detail(r.id,owner);this.assertScope(input.plan,owner);
  if(r.cancelled||this.active.has(r.id)||v.revision!==input.expectedRevision||v.revision>=3||!d.result||d.result.active||d.result.cancelPending||!['completed','failed'].includes(d.result.status))throw planError('PLAN_REVISION_BLOCKED');
  if(leadHash(input.plan.target)!==leadHash(v.plan.target))throw planError('PLAN_SCOPE_IMMUTABLE');
  const count=this.db.prepare('SELECT body FROM plans WHERE owner=?').all(owner).flatMap(v=>(JSON.parse(String(v.body)) as GptPlanRecord).revisions).filter(v=>v.createdAt>Date.now()-86400000).length;if(count>=this.grant()!.scope.maxTasksPerDay)throw planError('PLAN_DAILY_LIMIT');
  r.revisions.push(this.revision(input.plan,v.revision+1,input.reason));this.tx(()=>{this.write(r,'已保存修订版本；旧计划、任务和结果保持不变。');this.saveRequest(input.requestId,payload,r.id);});await this.launch(r.id);return this.detail(r.id,owner);
 }
 private async launch(id:string){if(this.active.has(id))throw planError('PLAN_BUSY');const promise=this.run(id);this.active.set(id,promise);try{await promise;}finally{this.active.delete(id);}}
 private async run(id:string){let r=this.read(id),v=r.revisions.at(-1)!;if(r.cancelled)return;
  try{if(!v.taskId){v.taskId=this.backend.prepare(v.plan,v.prepareRequestId);v.phase='ready';this.write(r,'受控执行任务已建立。');}
   v.phase='starting';this.write(r,'开始意图已落盘；使用固定请求编号，未知结果不自动重发。');
   await this.backend.action(v.plan,v.taskId,'start',v.startRequestId);
   r=this.read(id);v=r.revisions.at(-1)!;if(!r.cancelled){v.phase='started';v.error=null;this.write(r,'已交给 DSH。请查询执行状态；接单不等于任务完成。');}
  }catch(e){r=this.read(id);v=r.revisions.at(-1)!;if(!r.cancelled){v.error=/^[A-Z][A-Z0-9_]{0,79}$/.test(String((e as any)?.code))?(e as any).code:'PLAN_EXECUTION_UNCONFIRMED';this.write(r,'执行尚未确认，保留原请求身份；请核对或明确继续。');}}
 }
 async action(id:string,raw:unknown,owner?:string){const input=z.object({requestId:uuid,action:z.enum(['continue','reconcile','cancel']),reason:z.string().trim().min(1).max(1000).optional()}).strict().parse(raw),payload={id,input,owner:owner??'host'},old=this.replay(input.requestId,payload);let r=this.read(id,owner),v=r.revisions.at(-1)!;
  if(old&&input.action!=='cancel')return this.detail(id,owner);
  if(input.action!=='cancel'&&this.active.has(id))throw planError('PLAN_BUSY');
  if(input.action==='cancel'){
   if(!old)this.tx(()=>{r.cancelled=true;this.write(r,'停止意图已保存，禁止继续及修订。');this.saveRequest(input.requestId,payload,id);});
   v.taskId??=this.backend.findPrepared(v.plan,v.prepareRequestId);if(v.taskId){this.write(r);const d=this.backend.result(v.plan,v.taskId);if(d.canCancel||d.cancelPending)await this.backend.action(v.plan,v.taskId,'cancel',leadRequestId(id+':cancel'),input.reason??'由已授权计划连接停止');}
   return this.detail(id,owner);
  }
  if(r.cancelled)throw planError('PLAN_CANCELLED');
  if(input.action==='continue'){
   const row=this.db.prepare('SELECT owner FROM plans WHERE id=?').get(id)!;this.assertScope(v.plan,String(row.owner));
   v.taskId??=this.backend.findPrepared(v.plan,v.prepareRequestId);
   if(v.taskId){const d=this.backend.result(v.plan,v.taskId);if(!d.canStart||d.status==='unknown')throw planError('PLAN_RECOVERY_REQUIRED');v.phase='ready';v.startRequestId=leadRequestId(input.requestId+':start');}
   this.tx(()=>{this.write(r);this.saveRequest(input.requestId,payload,id);});await this.launch(id);
  }else{
   v.taskId??=this.backend.findPrepared(v.plan,v.prepareRequestId);if(v.taskId)await this.backend.action(v.plan,v.taskId,'reconcile',leadRequestId(input.requestId+':reconcile'));
   this.tx(()=>{this.write(r,'已核对已有回执，没有重发模型请求。');this.saveRequest(input.requestId,payload,id);});
  }
  return this.detail(id,owner);
 }
 async accept(id:string,input:unknown){const r=this.read(id),v=r.revisions.at(-1)!;if(!v.taskId||r.cancelled)throw planError('PLAN_NOT_ACCEPTABLE');await this.backend.accept(v.plan,v.taskId,input);return this.detail(id);}
 async close(){if(this.closed)return;await Promise.all(this.active.values());this.closed=true;this.db.close();}
}
