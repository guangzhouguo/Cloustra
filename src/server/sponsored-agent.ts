import{DatabaseSync}from'node:sqlite';import{mkdirSync}from'node:fs';import{join}from'node:path';import{createHash,randomBytes,randomUUID}from'node:crypto';import{z}from'zod';
import{SponsoredCodex,prepareSponsoredCodex,type SponsoredLaunch,type SponsoredRuntime,type RuntimeCallbacks,type SponsoredEvent,type ToolReply}from'./sponsored-codex.js';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
const token=z.string().regex(/^[a-f0-9]{64}$/),uuid=z.string().uuid();
export const sponsoredFileInput=z.object({operation:z.enum(['list','read','write']),path:z.string().max(500),text:z.string().max(128*1024).optional(),expectedHash:z.string().regex(/^[a-f0-9]{64}$/).nullable().optional()}).strict();
export const sponsoredCommandInput=z.object({executable:z.string().min(1).max(500),args:z.array(z.string().max(32*1024)).max(100),reason:z.string().min(1).max(2000)}).strict();
export const sponsoredReply=z.object({success:z.boolean(),contentItems:z.array(z.object({type:z.literal('inputText'),text:z.string().max(800*1024)}).strict()).max(4)}).strict();
const cancelled:ToolReply={success:false,contentItems:[{type:'inputText',text:'The session or operation was stopped. No further operation is authorized.'}]};
type Event={sequence:number;type:string;[key:string]:unknown};
interface Live {epoch:string;lastSeen:number;runtime?:SponsoredRuntime;runtimeSerial:number;stopping:boolean;busy:boolean;requestId?:string;generation:number;events:Event[];sequence:number;reported:{input:number;cachedInput:number;output:number;total:number};tools:Map<string,{id:string;tool:string;args:unknown;resolve:(r:ToolReply)=>void;timer:NodeJS.Timeout}>;replies:Map<string,string>}
export class SponsoredAgents {
 private db:DatabaseSync;private live=new Map<string,Live>();private timer:NodeJS.Timeout;private prepared?:Promise<SponsoredLaunch>;private closed=false;
 private now:()=>number;
 constructor(private options:{dataDir:string;now?:()=>number;factory?:(callbacks:RuntimeCallbacks)=>Promise<SponsoredRuntime>}){
  this.now=options.now??Date.now;mkdirSync(options.dataDir,{recursive:true,mode:0o700});this.db=new DatabaseSync(join(options.dataDir,'sponsored-agents.sqlite'));
  this.db.exec(`PRAGMA journal_mode=WAL;PRAGMA busy_timeout=3000;
  CREATE TABLE IF NOT EXISTS invitations(id TEXT PRIMARY KEY,title TEXT NOT NULL,tokenHash TEXT NOT NULL,executorHash TEXT,expiresAt INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,maxTurns INTEGER NOT NULL,maxTokens INTEGER NOT NULL,turns INTEGER NOT NULL DEFAULT 0,input INTEGER NOT NULL DEFAULT 0,cachedInput INTEGER NOT NULL DEFAULT 0,output INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS turns(inviteId TEXT NOT NULL,requestId TEXT NOT NULL,fingerprint TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(inviteId,requestId));
  UPDATE turns SET status='interrupted' WHERE status='running';`);
  this.timer=setInterval(()=>void this.sweep(),1000);this.timer.unref();
 }
 ready(){if(this.options.factory)return Promise.resolve();return (this.prepared??=prepareSponsoredCodex(this.options.dataDir)).then(()=>{}).catch(error=>{this.prepared=undefined;throw error;});}
 create(input:{title:string;maxTurns?:number;maxTokens?:number}){
  if(this.closed)throw fail(503,'服务已关闭。');const value=z.object({title:z.string().trim().min(1).max(120),maxTurns:z.number().int().min(1).max(100).default(10),maxTokens:z.number().int().min(100).max(2_000_000).default(100_000)}).strict().parse(input);
  const count=Number(this.db.prepare('SELECT count(*) AS n FROM invitations WHERE revoked=0 AND expiresAt>?').get(this.now())!.n);if(count>=20)throw fail(429,'最多保留 20 个有效邀请，请先撤销旧邀请。');
  const id=randomUUID(),secret=randomBytes(32).toString('hex'),expiresAt=this.now()+7*86400_000;this.db.prepare('INSERT INTO invitations(id,title,tokenHash,expiresAt,maxTurns,maxTokens) VALUES(?,?,?,?,?,?)').run(id,value.title,hash(secret),expiresAt,value.maxTurns,value.maxTokens);return{id,token:secret,expiresAt};
 }
 private row(id:string){uuid.parse(id);if(this.closed)throw fail(503,'服务已关闭。');const r=this.db.prepare('SELECT * FROM invitations WHERE id=?').get(id);if(!r||r.revoked||Number(r.expiresAt)<=this.now())throw fail(403,'邀请无效、过期或已撤销。');return r;}
 invitation(id:string,key:string){const r=this.row(id);if(!token.safeParse(key).success||r.tokenHash!==hash(key))throw fail(403,'邀请凭据无效。');return {id,title:String(r.title),expiresAt:Number(r.expiresAt),paired:!!r.executorHash,maxTurns:Number(r.maxTurns),maxTokens:Number(r.maxTokens)};}
 pair(id:string,key:string,executor:string){this.invitation(id,key);token.parse(executor);const row=this.row(id),wanted=hash(executor);if(row.executorHash&&row.executorHash!==wanted)throw fail(409,'这个邀请已连接另一台电脑，请向提供者申请新邀请。');this.db.prepare('UPDATE invitations SET executorHash=? WHERE id=?').run(wanted,id);return this.state(id,executor,0);}
 authorize(id:string,key:string){const r=this.row(id);if(!token.safeParse(key).success||r.executorHash!==hash(key))throw fail(403,'执行器未授权。');return r;}
 private session(id:string){let s=this.live.get(id);if(!s){s={epoch:randomUUID(),lastSeen:this.now(),runtimeSerial:0,stopping:false,busy:false,generation:0,events:[],sequence:0,reported:{input:0,cachedInput:0,output:0,total:0},tools:new Map(),replies:new Map()};this.live.set(id,s);}return s;}
 private emit(s:Live,event:Omit<Event,'sequence'>){s.events.push({...event,sequence:++s.sequence} as Event);if(s.events.length>1000)s.events.splice(0,s.events.length-1000);}
 state(id:string,key:string,after=0){const r=this.authorize(id,key),s=this.session(id);s.lastSeen=this.now();return{id,title:String(r.title),epoch:s.epoch,busy:s.busy,expiresAt:Number(r.expiresAt),limits:{turns:Number(r.maxTurns),tokens:Number(r.maxTokens)},usage:{turns:Number(r.turns),input:Number(r.input),cachedInput:Number(r.cachedInput),output:Number(r.output),total:Number(r.total)},events:s.events.filter(e=>e.sequence>after),nextAfter:s.sequence,tools:[...s.tools.values()].map(({id,tool,args})=>({id,tool,args}))};}
 startTurn(id:string,key:string,requestId:string,text:string){
  const r=this.authorize(id,key);uuid.parse(requestId);z.string().trim().min(1).max(32_000).parse(text);const fingerprint=hash(text);
  const prior=this.db.prepare('SELECT * FROM turns WHERE inviteId=? AND requestId=?').get(id,requestId);if(prior){if(prior.fingerprint!==fingerprint)throw fail(409,'请求编号已用于另一条消息。');return{requestId,status:prior.status};}
  const s=this.session(id);if(s.busy||s.stopping)throw fail(409,'上一轮仍在运行或停止中。');if(this.now()-s.lastSeen>60_000)throw fail(409,'请先重新连接本地执行器。');
  if(Number(r.turns)>=Number(r.maxTurns)||Number(r.total)>=Number(r.maxTokens))throw fail(429,'此邀请的任务或用量上限已达到。');
  if([...this.live.values()].filter(s=>s.busy).length>=2)throw fail(429,'提供方当前有两个任务正在运行，请稍后重试。');
  this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO turns VALUES(?,?,?,?)').run(id,requestId,fingerprint,'running');this.db.prepare('UPDATE invitations SET turns=turns+1 WHERE id=?').run(id);this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}
  s.busy=true;s.requestId=requestId;s.replies.clear();const generation=++s.generation;this.emit(s,{type:'started',requestId});
  void(async()=>{try{
   let runtime=s.runtime;
   if(!runtime){
    const serial=++s.runtimeSerial;s.reported={input:0,cachedInput:0,output:0,total:0};
    const callbacks:RuntimeCallbacks={onEvent:e=>{if(s.runtimeSerial===serial)this.event(id,s,e);},execute:(tool,args)=>s.runtimeSerial===serial?this.execute(id,s,tool,args):Promise.resolve(cancelled)};
    runtime=this.options.factory?await this.options.factory(callbacks):new SponsoredCodex(await(this.prepared??=prepareSponsoredCodex(this.options.dataDir)),callbacks);
    if(!s.busy||s.generation!==generation||this.closed){await runtime.close();return;}
    s.runtime=runtime;await runtime.start();
   }
   if(!s.busy||s.generation!==generation||this.closed){await runtime.close();if(s.runtime===runtime)s.runtime=undefined;return;}this.row(id);await runtime.text(text);
  }catch{if(!this.closed&&s.generation===generation){this.emit(s,{type:'error',text:'提供方 Codex 无法完成本轮；请检查会员登录、版本或网络后重新发起。'});await this.halt(id,s,'failed');}}})();
  return{requestId,status:'running'};
 }
 private event(id:string,s:Live,event:SponsoredEvent){
  if(this.closed||this.live.get(id)!==s)return;
  if(event.type==='usage'){
   const deltas={input:Math.max(0,event.input-s.reported.input),cachedInput:Math.max(0,event.cachedInput-s.reported.cachedInput),output:Math.max(0,event.output-s.reported.output),total:Math.max(0,event.total-s.reported.total)};
   for(const key of Object.keys(s.reported) as Array<keyof Live['reported']>)s.reported[key]=Math.max(s.reported[key],event[key]);
   this.db.prepare('UPDATE invitations SET input=input+?,cachedInput=cachedInput+?,output=output+?,total=total+? WHERE id=?').run(deltas.input,deltas.cachedInput,deltas.output,deltas.total,id);
   try{const r=this.row(id);if(Number(r.total)>=Number(r.maxTokens)){this.emit(s,{type:'notice',text:'用量上限已达到，本轮正在停止；进行中的模型请求可能已有额外用量。'});void this.halt(id,s,'limit');}}catch{void this.halt(id,s,'stopped');}return;
  }
  if(!s.busy)return;
  if(event.type==='delta'){this.emit(s,{...event,text:event.text.slice(0,64*1024)});return;}
  if(event.type==='complete'){this.finish(id,s,event.status);return;}
  this.emit(s,event);void this.halt(id,s,'failed');
 }
 private execute(id:string,s:Live,tool:string,args:unknown):Promise<ToolReply>{
  try{this.row(id);}catch{return Promise.resolve(cancelled);}if(this.closed||!s.busy||this.now()-s.lastSeen>60_000||s.tools.size>=8)return Promise.resolve(cancelled);
  const parsed=tool==='recipient_files'?sponsoredFileInput.safeParse(args):tool==='recipient_command'?sponsoredCommandInput.safeParse(args):null;
  if(!parsed?.success)return Promise.resolve({success:false,contentItems:[{type:'inputText',text:'Unsupported operation or invalid arguments.'}]});
  return new Promise(resolve=>{const callId=randomUUID(),timer=setTimeout(()=>{s.tools.delete(callId);resolve(cancelled);},180_000);timer.unref();s.tools.set(callId,{id:callId,tool,args:parsed.data,resolve,timer});});
 }
 resolveTool(id:string,key:string,callId:string,result:ToolReply){this.authorize(id,key);uuid.parse(callId);const parsed=sponsoredReply.parse(result);if(Buffer.byteLength(JSON.stringify(parsed))>1024*1024)throw fail(413,'工具结果过大。');const s=this.session(id),fingerprint=hash(JSON.stringify(parsed));
  const prior=s.replies.get(callId);if(prior){if(prior!==fingerprint)throw fail(409,'工具结果与原回执不一致。');return{accepted:true};}
  const call=s.tools.get(callId);if(!call||!s.busy)throw fail(409,'操作已结束或被取消。');s.tools.delete(callId);clearTimeout(call.timer);s.replies.set(callId,fingerprint);call.resolve(parsed);return{accepted:true};
 }
 private finish(id:string,s:Live,status:string){if(s.requestId)this.db.prepare('UPDATE turns SET status=? WHERE inviteId=? AND requestId=?').run(status,id,s.requestId);for(const call of s.tools.values()){clearTimeout(call.timer);call.resolve(cancelled);}s.tools.clear();s.busy=false;this.emit(s,{type:'complete',status,requestId:s.requestId});}
 private async halt(id:string,s:Live,status:string){if(s.stopping)return;s.stopping=true;s.generation++;this.finish(id,s,status);const runtime=s.runtime;s.runtime=undefined;try{await runtime?.stop();}finally{await runtime?.close();s.stopping=false;s.epoch=randomUUID();}}
 async stop(id:string,key:string){this.authorize(id,key);await this.halt(id,this.session(id),'stopped');return{stopped:true};}
 async revoke(id:string){uuid.parse(id);this.db.prepare('UPDATE invitations SET revoked=1 WHERE id=?').run(id);const s=this.live.get(id);if(s)await this.halt(id,s,'revoked');return{revoked:true};}
 list(){return this.db.prepare('SELECT id,title,expiresAt,revoked,maxTurns,maxTokens,turns,total FROM invitations ORDER BY rowid DESC LIMIT 100').all();}
 async sweep(){if(this.closed)return;for(const[id,s]of this.live){let expired=false;try{this.row(id);}catch{expired=true;}if(expired||this.now()-s.lastSeen>60_000){await this.halt(id,s,expired?'expired':'disconnected');if(expired||this.now()-s.lastSeen>60_000)this.live.delete(id);}}}
 async close(){if(this.closed)return;clearInterval(this.timer);this.closed=true;for(const[id,s]of this.live)await this.halt(id,s,'interrupted');this.closed=true;this.db.close();this.live.clear();}
}
