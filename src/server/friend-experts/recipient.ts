import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {DatabaseSync} from 'node:sqlite';
import {constants,closeSync,lstatSync,existsSync,openSync} from 'node:fs';
import {realpath} from 'node:fs/promises';
import {join,parse} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {brainCanonical,brainUuid} from '../../shared/brain-messages.js';
import {expertBindingSchema,expertOfferSchema,expertResultSchema,expertRunSchema,type ExpertGrant,type ExpertResult,type ExpertWireMessage} from '../../shared/friend-experts.js';
import {ExpertFiles,expertArtifactSchema,expertPrivatePath,pathWithin} from './tools.js';
const fail=(text:string,status=409)=>Object.assign(Error(text),{status});
const hash=(v:unknown)=>createHash('sha256').update(brainCanonical(v)).digest('hex');
const receiptId=(runId:string,toolId:string)=>{const h=hash({runId,toolId});return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);};
type Artifact={id:string;name:string};
interface Options {dataDir:string;session:(id:string)=>{id:string;cwd:string;nativeThreadId:string|null}|null;artifact:(sessionId:string,name:string,text:string,requestId:string)=>Promise<Artifact>;infer:(grant:ExpertGrant,requestId:string,messages:ExpertWireMessage[],signal:AbortSignal)=>Promise<ExpertResult>;authorize:(grant:ExpertGrant)=>Promise<void>}
export class RecipientExperts {
 private databases=new Map<string,DatabaseSync>();private running=new Map<string,{controller:AbortController;work:Promise<void>}>();private closed=false;
 constructor(private o:Options){}
 private db(accountId:string){brainUuid.parse(accountId);if(this.closed)throw fail('专家服务已关闭。',503);let db=this.databases.get(accountId);if(db)return db;
  let directory=this.o.dataDir;for(const part of ['account-experts',accountId]){directory=join(directory,part);if(!existsSync(directory))secureDirectory(directory);const st=lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||!privatePath(directory,st))throw fail('专家存储目录权限不正确。');}
  const path=join(directory,'experts.sqlite');try{closeSync(openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600));}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  const st=lstatSync(path);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||!privatePath(path,st))throw fail('专家存储权限不正确。');
  db=new DatabaseSync(path);db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=3000;CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,grantId TEXT NOT NULL,sessionId TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,transcript TEXT NOT NULL,artifacts TEXT NOT NULL,note TEXT);CREATE TABLE IF NOT EXISTS tools(runId TEXT NOT NULL,id TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,result TEXT,PRIMARY KEY(runId,id));UPDATE runs SET state='needs_review',note='服务重启中断，未自动重跑，请核对已完成操作。' WHERE state='running';UPDATE tools SET state='needs_review' WHERE state='running';`);this.databases.set(accountId,db);return db;
 }
 async accept(accountId:string,input:ExpertGrant){
  const g=structuredClone(input);brainUuid.parse(g.id);brainUuid.parse(accountId);expertOfferSchema.parse({id:g.id,recipientAccountId:g.recipientAccountId,providerBrainId:g.providerBrainId,name:g.name,instructions:g.instructions,skills:g.skills,modelId:g.modelId,expiresAt:g.expiresAt,maxCalls:g.maxCalls,maxOutputTokens:g.maxOutputTokens});
  if(g.recipientAccountId!==accountId||g.state==='revoked'||g.expiresAt<=Date.now()||!g.binding)throw fail('接收方专家授权不正确。',403);g.binding=expertBindingSchema.parse(g.binding);const session=this.o.session(g.binding.sessionId);if(!session||session.id!==g.binding.sessionId||!session.nativeThreadId)throw fail('请选择当前主机上已存在且已连接的 Session。');
  const cwd=await realpath(session.cwd),privateRoot=await realpath(this.o.dataDir),roots=[];for(const root of g.binding.roots){const p=await realpath(root);if(expertPrivatePath(p)||!pathWithin(cwd,p)||pathWithin(privateRoot,p)||p===parse(p).root||p===await realpath(homedir()))throw fail('专家只能读取所选 Session 下明确授权且不含凭据的目录。',403);roots.push(p);}g.binding.roots=roots;
  const db=this.db(accountId),prior=db.prepare('SELECT body FROM bindings WHERE id=?').get(g.id);if(prior){const old=JSON.parse(String(prior.body)) as ExpertGrant;if(old.profileHash!==g.profileHash||brainCanonical(old.binding)!==brainCanonical(g.binding)||old.providerAccountId!==g.providerAccountId)throw fail('专家或 Session 绑定已变化，请重新授权。');}else db.prepare('INSERT INTO bindings VALUES(?,?)').run(g.id,brainCanonical(g));return g.binding;
 }
 async start(accountId:string,grant:ExpertGrant,input:{id:string;text:string}){const request=expertRunSchema.parse(input);await this.o.authorize(grant);const binding=await this.accept(accountId,grant),db=this.db(accountId),fingerprint=hash({grantId:grant.id,profileHash:grant.profileHash,binding,request});const old=db.prepare('SELECT * FROM runs WHERE id=?').get(request.id);if(old){if(old.fingerprint!==fingerprint)throw fail('任务编号已用于其他内容。');return this.state(accountId,request.id);}if(this.running.size>=4)throw fail('当前有四个专家任务，请稍后再试。',429);
  db.prepare("INSERT INTO runs VALUES(?,?,?,?,'running','[]','[]',NULL)").run(request.id,grant.id,binding.sessionId,fingerprint);const controller=new AbortController();
  const work=Promise.resolve().then(()=>this.run(accountId,{...grant,binding},request,controller.signal)).catch(e=>{const status=controller.signal.aborted?'stopped':'needs_review';db.prepare('UPDATE runs SET state=?,note=? WHERE id=?').run(status,controller.signal.aborted?'任务已停止，已完成的工具结果保留；未自动重放。':(e as Error).message??'任务中断，请核对结果。',request.id);}).finally(()=>this.running.delete(accountId+':'+request.id));this.running.set(accountId+':'+request.id,{controller,work});return this.state(accountId,request.id);
 }
 private async run(accountId:string,g:ExpertGrant,request:{id:string;text:string},signal:AbortSignal){const db=this.db(accountId),messages:ExpertWireMessage[]=[{role:'user',content:[{type:'text',text:request.text}]}],artifacts:Artifact[]=[],files=new ExpertFiles(g.binding!.roots,[await realpath(this.o.dataDir)]);
  const persist=()=>db.prepare('UPDATE runs SET transcript=?,artifacts=? WHERE id=?').run(brainCanonical(messages),brainCanonical(artifacts),request.id);
  for(let step=0;step<g.maxCalls;step++){
   signal.throwIfAborted();await this.o.authorize(g);const result=expertResultSchema.parse(await this.o.infer(g,request.id+':'+step,messages,signal));messages.push({role:'assistant',content:result.content});persist();signal.throwIfAborted();
   const toolCalls=result.content.filter(b=>b.type==='tool_use');if(result.stopReason==='end_turn'){
    if(toolCalls.length)throw fail('模型工具状态不一致，未执行。');const text=result.content.filter(b=>b.type==='text').map(b=>b.text).join('\n');await this.o.authorize(g);signal.throwIfAborted();
    // Final artifact is itself a side effect: an interrupted result is never rerun.
    const name='专家结果-'+request.id.slice(0,8)+'.md';artifacts.push(await this.o.artifact(g.binding!.sessionId,name,text,receiptId(request.id,'final')));persist();db.prepare("UPDATE runs SET state='completed' WHERE id=?").run(request.id);return;
   }
   if(!toolCalls.length)throw fail('模型未提供完整工具请求，未继续执行。');const replies:ExpertWireMessage['content']=[];
   for(const tool of toolCalls){signal.throwIfAborted();await this.o.authorize(g);const fingerprint=hash(tool),old=db.prepare('SELECT * FROM tools WHERE runId=? AND id=?').get(request.id,tool.id);let reply:{type:'tool_result';tool_use_id:string;content:string;is_error?:boolean};
    if(old){if(old.fingerprint!==fingerprint||old.state!=='completed')throw fail('工具结果待核对，未自动重放。');reply=JSON.parse(String(old.result));}
    else{db.prepare("INSERT INTO tools VALUES(?,?,?,'running',NULL)").run(request.id,tool.id,fingerprint);try{let value:unknown;if(tool.name==='read_file')value=await files.read(tool.input);else if(tool.name==='create_artifact'){const input=expertArtifactSchema.parse(tool.input),artifact=await this.o.artifact(g.binding!.sessionId,input.name,input.text,receiptId(request.id,tool.id));artifacts.push(artifact);value=artifact;}else throw fail('此专家未获该工具授权。',403);reply={type:'tool_result',tool_use_id:tool.id,content:JSON.stringify(value)};}
     catch(e){if(tool.name==='create_artifact'){db.prepare("UPDATE tools SET state='needs_review' WHERE runId=? AND id=?").run(request.id,tool.id);throw fail('成果操作结果待核对，未自动重放。');}reply={type:'tool_result',tool_use_id:tool.id,is_error:true,content:(e as Error).message};}
     db.prepare("UPDATE tools SET state='completed',result=? WHERE runId=? AND id=?").run(brainCanonical(reply),request.id,tool.id);persist();}
    replies.push(reply);
   }
   messages.push({role:'user',content:replies});persist();
  }
  throw fail('专家调用额度已到，请查看已完成结果后决定后续。',429);
 }
 state(accountId:string,id:string){brainUuid.parse(id);const row=this.db(accountId).prepare('SELECT * FROM runs WHERE id=?').get(id);if(!row)throw fail('此账号的专家任务不存在。',404);const transcript=JSON.parse(String(row.transcript)) as ExpertWireMessage[];const names=new Map(transcript.flatMap(m=>m.content.filter(b=>b.type==='tool_use').map(b=>[b.id,b.name] as const)));const tools=this.db(accountId).prepare('SELECT id,state,result FROM tools WHERE runId=? ORDER BY rowid').all(id).map(t=>({id:String(t.id),name:names.get(String(t.id))??'tool',state:String(t.state),failed:t.result?JSON.parse(String(t.result)).is_error===true:false}));return {id,grantId:String(row.grantId),sessionId:String(row.sessionId),state:String(row.state),artifacts:JSON.parse(String(row.artifacts)) as Artifact[],tools,note:row.note===null?null:String(row.note)};}
 list(accountId:string,grantId:string,before=Number.MAX_SAFE_INTEGER){brainUuid.parse(grantId);const rows=this.db(accountId).prepare('SELECT rowid,id FROM runs WHERE grantId=? AND rowid<? ORDER BY rowid DESC LIMIT 101').all(grantId,before);return {items:rows.slice(0,100).map(r=>this.state(accountId,String(r.id))),hasMore:rows.length>100,nextBefore:rows.length?Number(rows[Math.min(rows.length,100)-1].rowid):null};}
 stop(accountId:string,id:string){this.state(accountId,id);this.running.get(accountId+':'+id)?.controller.abort();return this.state(accountId,id);}
 async settled(){await Promise.all([...this.running.values()].map(r=>r.work));}
 async close(){if(this.closed)return;for(const r of this.running.values())r.controller.abort();await this.settled();this.closed=true;for(const db of this.databases.values())db.close();this.databases.clear();}
}
