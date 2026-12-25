import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import {FriendStore} from './store.js';
import {FriendExecutors,validateFriendRoot} from './executor.js';
import {SponsoredCodex,prepareSponsoredCodex,type RuntimeCallbacks,type SponsoredRuntime,type ToolReply,type SponsoredLaunch,type SponsoredEvent} from '../sponsored-codex.js';
import {sponsoredFileInput,sponsoredCommandInput,sponsoredReply} from '../sponsored-agent.js';
import type {Friend,FriendMessage,FriendTask,FriendsView,FriendSource,FriendGrant,FriendEvent} from '../../shared/friends.js';
export const friendError=(status:number,message:string)=>Object.assign(Error(message),{status});
const secret=()=>randomBytes(32).toString('hex');const hash=(text:string)=>createHash('sha256').update(text).digest('hex');
const token=z.string().regex(/^[a-f0-9]{64}$/);const uuid=z.string().uuid();const label=z.string().trim().min(1).max(120);
export function friendBase(value:string){const u=new URL(value);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))||!/^\/(?:computers\/[a-f0-9-]{36}\/?|_developer-preview\/?)?$/.test(u.pathname))throw friendError(400,'请使用云舱 HTTPS 入口；本机测试可用 loopback HTTP。');return u.origin+u.pathname.replace(/\/$/,'').replace(/\/_developer-preview$/,'');}
const baseSchema=z.string().max(500).transform(friendBase);
const identity=z.object({id:uuid,name:label,baseUrl:baseSchema,key:token}).strict();
const inviteSchema=z.object({v:z.literal(1),id:uuid,name:label,baseUrl:baseSchema,token}).strict();
type StoredFriend=Friend&{inHash:string;outKey:string};
type StoredCall={id:string;taskId:string;fingerprint:string;success?:boolean};
type Invitation={tokenHash:string;expires:number|null;baseUrl:string;reusable?:boolean;request?:string;response?:z.infer<typeof identity>};
const sourceSchema=z.object({kind:z.enum(['dm','session']),id:z.string().min(1).max(200),title:label}).strict();
const taskInput=z.object({id:uuid,text:z.string().trim().min(1).max(16000)}).strict();
const eventInput=z.object({id:uuid,type:z.enum(['assistant','usage','status']),text:z.string().max(64000),createdAt:z.string().datetime()}).strict();
const terminal=z.enum(['completed','answered','review','failed','stopped','interrupted','unknown']);
const denied:ToolReply={success:false,contentItems:[{type:'inputText',text:'远程任务已停止或不可用。'}]};
export class FriendsService {
 readonly store:FriendStore;readonly self:{id:string;name:string};private closed=false;private executors:FriendExecutors;
 private runtimes=new Map<string,{runtime?:SponsoredRuntime;stopped:boolean;uncertain:boolean;answer:string;usage?:string;finishing?:Promise<void>}>();private prepared?:Promise<SponsoredLaunch>;
 private cachedView?:FriendsView;
 constructor(readonly options:{onChange?:()=>void;directory:string;name:string;projectRoot:string;factory?:(callbacks:RuntimeCallbacks)=>Promise<SponsoredRuntime>}){
  this.store=new FriendStore(options.directory,()=>{this.cachedView=undefined;options.onChange?.();});this.self=this.store.get('self','identity')??{id:randomUUID(),name:label.parse(options.name)};this.store.put('self','identity',this.self);
  for(const task of this.store.all<FriendTask>('task'))if(task.status==='running'){task.status='interrupted';this.store.put('task',task.id,task);}
  this.executors=new FriendExecutors(options.directory,options.projectRoot,id=>this.peer(id).grant);
 }
 view():FriendsView {return this.cachedView??={contactCards:true,self:this.self,friends:this.store.all<StoredFriend>('friend').map(({inHash,outKey,...peer})=>peer),messages:this.store.all<FriendMessage>('message').slice(-1000),tasks:this.store.all<FriendTask>('task').slice(-200).reverse(),prototype:true};}
 invite(baseUrl:string){baseUrl=friendBase(baseUrl);const id=randomUUID(),key=secret();this.store.put('invite',id,{tokenHash:hash(key),expires:Date.now()+86400000,baseUrl});return JSON.stringify({v:1,id,name:this.self.name,baseUrl,token:key});}
 contactCard(baseUrl:string,replace=false){
  baseUrl=friendBase(baseUrl);const previous=this.store.get<z.infer<typeof inviteSchema>>('contact-card','active');
  if(previous&&previous.baseUrl===baseUrl&&!replace)return JSON.stringify(previous);
  if(previous){const old=this.store.get<Invitation>('invite',previous.id);if(old)this.store.put('invite',previous.id,{...old,expires:0});}
  const card={v:1 as const,id:randomUUID(),name:this.self.name,baseUrl,token:secret()};
  this.store.put('invite',card.id,{tokenHash:hash(card.token),expires:null,baseUrl,reusable:true});this.store.put('contact-card','active',card);return JSON.stringify(card);
 }
 private peer(id:string){const value=this.store.get<StoredFriend>('friend',uuid.parse(id));if(!value)throw friendError(404,'好友不存在。');return value;}
 private authorized(key:string){if(!token.safeParse(key).success)throw friendError(403,'好友连接未授权。');const peer=this.store.all<StoredFriend>('friend').find(p=>p.inHash===hash(key));if(!peer)throw friendError(403,'好友连接未授权。');return peer;}
 private saveFriend(remote:z.infer<typeof identity>,key:string){if(remote.id===this.self.id)throw friendError(400,'不能添加这台电脑自己。');const old=this.store.get<StoredFriend>('friend',remote.id);if(old){if(old.inHash!==hash(key)||old.outKey!==remote.key)throw friendError(409,'这位好友已配对，请使用原连接。');return old;}
  if(this.store.all('friend').length>=50)throw friendError(429,'第一版最多添加 50 位好友。');
  const value:StoredFriend={id:remote.id,name:remote.name,baseUrl:remote.baseUrl,inHash:hash(key),outKey:remote.key,grant:{root:'',files:false,commands:false},createdAt:new Date().toISOString()};this.store.put('friend',remote.id,value);return value;
 }
 accept(key:string,input:unknown){const body=z.object({inviteId:uuid,peer:identity}).strict().parse(input);const invitation=this.store.get<Invitation>('invite',body.inviteId);if(!invitation||invitation.expires!==null&&invitation.expires<Date.now()||!token.safeParse(key).success||hash(key)!==invitation.tokenHash)throw friendError(403,'好友名片无效、已更换，或旧邀请已过期。');
  const receiptKind=invitation.reusable?'contact-accept':'invite',receiptId=invitation.reusable?body.inviteId+':'+body.peer.id:body.inviteId;
  const receipt=invitation.reusable?this.store.get<Pick<Invitation,'request'|'response'>>(receiptKind,receiptId):invitation;
  const fingerprint=hash(JSON.stringify(body));if(receipt?.request&&receipt.request!==fingerprint)throw friendError(409,'邀请或连接编号已用于另一项连接。');if(receipt?.response)return receipt.response;
  const response={...this.self,baseUrl:invitation.baseUrl,key:secret()};this.saveFriend(body.peer,response.key);this.store.put(receiptKind,receiptId,{...(invitation.reusable?{}:invitation),request:fingerprint,response});return response;
 }
 private async post(baseUrl:string,path:string,key:string,body:unknown,timeout=15000):Promise<any>{
  const response=await fetch(friendBase(baseUrl)+'/friend-link/'+path,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json','X-Butler-Friend-Key':key,Origin:new URL(baseUrl).origin},body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)}).catch(()=>{throw friendError(502,'好友连接不可达，结果尚未确认；请检查双方云舱和连接地址。');});
  const text=await response.text();if(text.length>1200000)throw friendError(502,'好友返回内容过大。');let value;try{value=JSON.parse(text);}catch{throw friendError(502,'该地址未提供好友连接接口，请确认双方已更新此版本。');}if(!response.ok)throw friendError(response.status,typeof value.error==='string'?value.error.slice(0,300):'好友拒绝了此请求。');return value;
 }
 async connect(bundle:string,baseUrl:string){const invitation=inviteSchema.parse(JSON.parse(bundle));baseUrl=friendBase(baseUrl);const pendingId=hash(bundle);let local=this.store.get<z.infer<typeof identity>>('pending',pendingId);if(!local){local={...this.self,baseUrl,key:secret()};this.store.put('pending',pendingId,local);}if(local.baseUrl!==baseUrl)throw friendError(409,'重试连接时请保持原本机地址。');
  const remote=identity.parse(await this.post(invitation.baseUrl,'accept',invitation.token,{inviteId:invitation.id,peer:local}));if(remote.baseUrl!==invitation.baseUrl)throw friendError(502,'好友返回的地址与邀请不一致。');this.saveFriend(remote,local.key);return this.view();
 }
 async message(peerId:string,id:string,text:string){uuid.parse(id);text=z.string().trim().min(1).max(16000).parse(text);const peer=this.peer(peerId),prior=this.store.get<FriendMessage>('message',id);
  if(prior&&(prior.peerId!==peerId||prior.direction!=='outgoing'||prior.text!==text))throw friendError(409,'消息编号已用于另一条消息。');if(prior?.status==='sent')return prior;
  const item:FriendMessage=prior??{id,peerId,text,direction:'outgoing',status:'unknown',createdAt:new Date().toISOString()};this.store.put('message',id,item);await this.post(peer.baseUrl,'rpc/message',peer.outKey,{id,text});item.status='sent';this.store.put('message',id,item);return item;
 }
 private task(id:string,peerId?:string,direction?:FriendTask['direction']){const task=this.store.get<FriendTask>('task',uuid.parse(id));if(!task||peerId&&task.peerId!==peerId||direction&&task.direction!==direction)throw friendError(404,'任务不属于此好友连接。');return task;}
 private event(id:string,type:FriendEvent['type'],text:string,eventId:string=randomUUID()){
  text=text.length>64000?text.slice(0,63950)+'\n[记录过长，展示已截断；完整执行回执保存在执行端。]':text;const task=this.task(id),old=task.events.find(e=>e.id===eventId);if(old){if(old.type!==type||old.text!==text)throw friendError(409,'回执编号与原操作不一致。');return old;}
  if(task.events.length>=1000)throw friendError(429,'本次任务记录已达上限，请新建任务。');const event={id:eventId,type,text:text.slice(0,64000),createdAt:new Date().toISOString()};task.events.push(event);this.store.put('task',id,task);return event;
 }
 private status(id:string,status:FriendTask['status']){const task=this.task(id);task.status=status;this.store.put('task',id,task);}
 private call(taskId:string,id:string,tool:string,args:unknown){
  const fingerprint=hash(JSON.stringify({tool,args})),old=this.store.get<StoredCall>('call',id);
  if(old&&(old.taskId!==taskId||old.fingerprint!==fingerprint))throw friendError(409,'工具编号已用于另一项操作。');
  const call=old??{id,taskId,fingerprint};this.store.put('call',id,call);return call;
 }
 private outcome(id:string,status:FriendTask['status']):FriendTask['status']{
  if(!['completed','answered','review'].includes(status))return status;
  const calls=this.store.all<StoredCall>('call').filter(call=>call.taskId===id);
  if(!calls.length)return 'answered';if(calls.some(call=>call.success===undefined))return 'unknown';return calls.some(call=>!call.success)?'review':'completed';
 }
 async grant(peerId:string,input:FriendGrant){const value=z.object({root:z.string().max(2000),files:z.boolean(),commands:z.boolean()}).strict().parse(input),peer=this.peer(peerId);if(value.files||value.commands)value.root=validateFriendRoot(value.root);
  peer.grant=value;this.store.put('friend',peerId,peer);await this.executors.reset(peerId);
  for(const task of this.store.all<FriendTask>('task'))if(task.peerId===peerId&&task.direction==='incoming'&&task.status==='running'){this.status(task.id,'stopped');this.event(task.id,'status','设备主人更改了授权，当前任务已停止。');}return this.view();
 }
 async beginTask(peerId:string,id:string,source:FriendSource,text:string){
  const input=taskInput.parse({id,text});source=sourceSchema.parse(source);const peer=this.peer(peerId);const prior=this.store.get<FriendTask>('task',id);
  if(prior){if(prior.peerId!==peerId||prior.direction!=='outgoing'||prior.text!==input.text||JSON.stringify(prior.source)!==JSON.stringify(source))throw friendError(409,'任务编号已用于另一项任务。');return prior;}
  if(this.store.all<FriendTask>('task').some(t=>t.peerId===peerId&&t.direction==='outgoing'&&t.status==='running'))throw friendError(409,'此好友已有任务正在运行。');
  const task:FriendTask={...input,peerId,source,direction:'outgoing',status:'running',createdAt:new Date().toISOString(),events:[]};this.store.put('task',id,task);
  try{const result=await this.post(peer.baseUrl,'rpc/task-start',peer.outKey,input);this.event(id,'accepted',JSON.stringify(result));return this.task(id);}catch(error){this.status(id,typeof error==='object'&&error&&'status'in error&&Number(error.status)<500?'failed':'unknown');this.event(id,'status',error instanceof Error?error.message:'对方是否接收任务尚未确认。');throw error;}
 }
 async tool(peerId:string,taskId:string,id:string,tool:string,args:unknown):Promise<ToolReply>{
  const task=this.task(taskId,peerId,'outgoing');if(task.status!=='running')throw friendError(409,'任务已经结束。');const peer=this.peer(peerId);uuid.parse(id);const parsed=tool==='recipient_files'?sponsoredFileInput.parse(args):tool==='recipient_command'?sponsoredCommandInput.parse(args):undefined;if(!parsed)throw friendError(400,'不支持此工具。');
  const call=this.call(taskId,id,tool,parsed);this.event(taskId,'tool',JSON.stringify({tool,args:parsed}),id);
  const result=sponsoredReply.parse(await this.post(peer.baseUrl,'rpc/tool',peer.outKey,{taskId,id,tool,args:parsed},140000));
  this.store.put('call',id,{...call,success:result.success});const resultId=hash(id+'result').slice(0,32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');this.event(taskId,'result',JSON.stringify(result),resultId);return result;
 }
 async startTask(peerId:string,id:string,source:FriendSource,text:string){
  if(this.store.get('task',id)){await this.beginTask(peerId,id,source,text);return this.task(id);}if(this.runtimes.size>=2)throw friendError(429,'当前已有两个远程任务，请稍后再试。');
  const live:{runtime?:SponsoredRuntime;stopped:boolean;uncertain:boolean;answer:string;usage?:string;finishing?:Promise<void>}={stopped:false,uncertain:false,answer:''};this.runtimes.set(id,live);
  try{await this.beginTask(peerId,id,source,text);}catch(error){this.runtimes.delete(id);throw error;}if(live.stopped){await this.finishRemote(id,'stopped');this.runtimes.delete(id);return this.task(id);}
  const finish=(status:FriendTask['status'])=>live.finishing??=(async()=>{live.stopped=true;
   try{if(live.answer)this.event(id,'assistant',live.answer);if(live.usage)this.event(id,'usage',live.usage);const outcome=live.uncertain?'unknown':status;await this.finishRemote(id,outcome);}
   finally{await live.runtime?.close();this.runtimes.delete(id);}})();
  void(async()=>{try{const callbacks:RuntimeCallbacks={execute:async(tool,args)=>{if(live.stopped||live.uncertain)return denied;try{return await this.tool(peerId,id,randomUUID(),tool,args);}catch(error){live.uncertain=true;this.event(id,'status','工具回执未确认，已停止后续工具调用。请核对接收方记录后再发起新任务。');void finish('unknown');return {success:false,contentItems:[{type:'inputText',text:error instanceof Error?error.message:'远程工具失败。'}]};}},onEvent:(event:SponsoredEvent)=>{if(live.stopped)return;if(event.type==='delta')live.answer=(live.answer+event.text).slice(0,64000);else if(event.type==='usage')live.usage=JSON.stringify(event);else if(event.type==='complete')void finish(event.status==='completed'?'completed':'failed');else if(event.type==='error'){this.event(id,'status',event.text);void finish('failed');}}};
   const runtime=this.options.factory?await this.options.factory(callbacks):new SponsoredCodex(await(this.prepared??=prepareSponsoredCodex(this.options.directory)),callbacks,'friend-grant');live.runtime=runtime;if(live.stopped){await runtime.close();return;}await runtime.start();if(live.stopped){await runtime.close();return;}
   const environment=this.task(id).events.find(e=>e.type==='accepted')?.text??'';await runtime.text('本次操作目标是好友电脑。接收方已设置持续授权，工具端负责校验。只能使用 recipient_files 和 recipient_command。不要在思考端操作文件；不要假定目标系统。接收方环境：'+environment+'\n用户任务：'+text);
  }catch(error){if(!this.closed&&!live.stopped){this.prepared=undefined;this.event(id,'status',error instanceof Error?error.message.slice(0,1000):'本机 Codex 无法启动。');await finish('failed');}}})();return this.task(id);
 }
 private async finishRemote(id:string,status:FriendTask['status']){const task=this.task(id),peer=this.peer(task.peerId);try{const result=await this.post(peer.baseUrl,'rpc/task-finish',peer.outKey,{id,status:this.outcome(id,status),events:task.events.filter(e=>e.type==='assistant'||e.type==='usage'||e.type==='status')});this.status(id,terminal.parse(result.status));}catch{this.status(id,'unknown');this.event(id,'status','对方的最终状态尚未确认，未自动重复操作。');}}
 async stopTask(id:string){const task=this.task(id);if(!['running','unknown','interrupted'].includes(task.status))return task;const live=this.runtimes.get(id);if(live){live.stopped=true;await live.runtime?.stop();}if(task.direction==='incoming'){this.status(id,'stopped');await this.executors.cancel(task.peerId,id);this.event(id,'status','执行设备已停止任务。');}else await this.finishRemote(id,'stopped');await live?.finishing;await live?.runtime?.close();this.runtimes.delete(id);return this.task(id);}
 async receive(key:string,operation:string,body:unknown){const peer=this.authorized(key);if(operation==='message'){const input=z.object({id:uuid,text:z.string().trim().min(1).max(16000)}).strict().parse(body),old=this.store.get<FriendMessage>('message',input.id);
   if(old&&(old.peerId!==peer.id||old.direction!=='incoming'||old.text!==input.text))throw friendError(409,'消息编号已用于另一条消息。');if(!old)this.store.put('message',input.id,{...input,peerId:peer.id,direction:'incoming',status:'sent',createdAt:new Date().toISOString()});return {received:true};}
  if(operation==='task-start'){
   const input=taskInput.parse(body),old=this.store.get<FriendTask>('task',input.id);if(old){if(old.peerId!==peer.id||old.direction!=='incoming'||old.text!==input.text)throw friendError(409,'任务编号不一致。');if(old.status!=='running')throw friendError(409,'这个任务已经结束。');}
   if(!peer.grant.files&&!peer.grant.commands)throw friendError(403,'请对方先在好友页授权操作这台电脑。');
   if(!old&&this.store.all<FriendTask>('task').some(t=>t.direction==='incoming'&&t.peerId===peer.id&&t.status==='running'))throw friendError(409,'这位好友已有操作正在运行。');
   if(!old){this.store.put('task',input.id,{...input,peerId:peer.id,direction:'incoming',source:{kind:'dm',id:peer.id,title:'好友远程任务'},status:'running',createdAt:new Date().toISOString(),events:[]});this.event(input.id,'accepted','执行设备已接收。');}
   return {accepted:true,platform:process.platform,root:peer.grant.root,files:peer.grant.files,commands:peer.grant.commands};
  }
  if(operation==='tool'){
   const input=z.object({taskId:uuid,id:uuid,tool:z.enum(['recipient_files','recipient_command']),args:z.unknown()}).strict().parse(body),task=this.task(input.taskId,peer.id,'incoming');if(task.status!=='running')throw friendError(409,'执行任务已停止。');if(!(input.tool==='recipient_command'?peer.grant.commands:peer.grant.files))throw friendError(403,'该工具未获得设备授权。');
   const args=input.tool==='recipient_command'?sponsoredCommandInput.parse(input.args):sponsoredFileInput.parse(input.args),call=this.call(task.id,input.id,input.tool,args);this.event(task.id,'tool',JSON.stringify({tool:input.tool,args}),input.id);const result=await this.executors.run(peer.id,task.id,{id:input.id,tool:input.tool,args});this.store.put('call',input.id,{...call,success:result.success});
   const resultId=hash(input.id+'result').slice(0,32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');this.event(task.id,'result',JSON.stringify(result),resultId);return result;
  }
  if(operation==='task-finish'){
   const input=z.object({id:uuid,status:terminal,events:z.array(eventInput).max(30)}).strict().parse(body),task=this.task(input.id,peer.id,'incoming');
   if(task.status!=='running'&&task.status!=='unknown')return {received:true,status:task.status};
   const status=this.outcome(input.id,input.status);this.status(input.id,status);await this.executors.cancel(peer.id,input.id);for(const event of input.events)this.event(input.id,event.type,event.text,event.id);return {received:true,status};
  }
  throw friendError(404,'不支持此好友操作。');
 }
 async close(){if(this.closed)return;for(const [id,live] of this.runtimes){await this.stopTask(id);await live.finishing;}await this.executors.close();this.closed=true;this.store.close();}
}
