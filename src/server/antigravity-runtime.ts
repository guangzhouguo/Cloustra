import {createHash,createHmac,randomBytes} from 'node:crypto';
import {homedir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {AntigravityAdapter} from './adapters/antigravity.js';
import {watchHistory,type DesktopRuntime,type DesktopCandidate,type TurnOptions} from './desktop-runtime.js';
import type {AgentConnection} from '../shared/agent-connection.js';
import {antigravityModelCatalog,antigravityModelIds} from '../shared/antigravity-models.js';
import {stageAntigravityImages} from './antigravity-images.js';
import {antigravityImageTurn} from './antigravity-image-turn.js';
import {antigravityFolderMismatch} from './antigravity-project.js';
import {sidecarCall} from './antigravity-sidecar.js';

const refused=(message='Antigravity 未连接。')=>Object.assign(Error(message),{status:409,delivery:'not-sent'});
const uncertain=()=>Object.assign(Error('未确认发送结果，请刷新会话后核对。'),{status:502,delivery:'unknown'});
const fingerprint=(requestId:string,text:string)=>createHash('sha256').update(JSON.stringify([requestId,text.trim()])).digest('hex');
const step=(item:{id:string})=>Number(item.id.slice(item.id.lastIndexOf(':')+1));

type DesktopTurn=ReturnType<AntigravityAdapter['desktopTurn']>;
function steeringTarget(turn:DesktopTurn){
 if(!turn?.active)return;
 const latest=turn.items.findLast(item=>item.role==='user');
 // Native item IDs include the original desktop ID and the step index.
 // Assistant streaming and tool steps must not invalidate a follow-up.
 if(latest&&!latest.readWarning)return fingerprint(latest.id,latest.text);
}
type PendingReply={inputs:Map<number,string>;finished:Promise<boolean>};

// Files attest to history, never to a command channel. Only a current
// handshake with the user-enabled desktop worker permits a submission.
export class HostAntigravity implements DesktopRuntime {
 readonly desktop=true;
 readonly readsTurnState=true;
 private adapter:AntigravityAdapter;
 private replies=new Map<string,PendingReply>();
 private steering=new Set<string>();
 private workspace?:{cwd:string;seed:Buffer};
 constructor(private home=homedir()){this.adapter=new AntigravityAdapter(home);}
 available(){return this.adapter.desktopCatalogAvailable();}
 canCreateIn(cwd:string){return !!cwd&&cwd===this.workspace?.cwd;}
 // A room can only select the current grant. Never accept a path from the picker.
 creationWorkspace(projectId:string){
  if(!this.workspace)return;
  const {cwd,seed}=this.workspace;
  return {cwd,id:createHmac('sha256',seed).update(projectId).digest('hex')};
 }
 writable(id?:string,cwd?:string){
  if(!this.workspace||cwd&&this.workspace.cwd!==cwd)return false;
  if(!id)return true;
  const current=this.adapter.desktopTurn(id,this.workspace.cwd,true);
  return !!current&&!current.active;
 }
 steerTarget(id:string,cwd:string){
  if(this.canCreateIn(cwd))return steeringTarget(this.adapter.desktopTurn(id,cwd,true));
 }
 async connection():Promise<AgentConnection>{
  if(!this.available()){
   this.workspace=undefined;
   return {state:'unavailable',models:[]};
  }
  try{
   const {workspace:cwd,modelIds}=await sidecarCall(this.home,{op:'status'});
   if(this.workspace?.cwd!==cwd)this.workspace={cwd,seed:randomBytes(32)};
   return {state:'ready',desktop:'shared',canCreate:true,antigravityModelIds:!!modelIds,
     ...(antigravityFolderMismatch(this.home,cwd)?{antigravityFolderMismatch:true}:{}),
     // Older web clients send the selected ID verbatim, without an effort suffix.
     models:antigravityModelCatalog.slice(0,3),antigravityImages:true,
     ...(modelIds?{antigravityModels:antigravityModelCatalog}:{})};
  }catch{
   this.workspace=undefined;
   return {state:'unavailable',desktop:'history',hasHistory:this.adapter.hasDesktopHistory(),models:[]};
  }
 }
 imports(){return this.adapter.importSessions();}
 list(cwd:string){return this.adapter.localSessions(cwd);}
 history(id:string,cwd:string,limit:number,workspaceId?:string){
  if(workspaceId===id&&!this.adapter.desktopIdExists(id))
   return {items:[],totalItems:0,coverage:'visible' as const,coverageNote:''};
  return this.adapter.history(id,cwd,limit,!!workspaceId&&workspaceId!==id);
 }
 observe(id:string,cwd:string,notify:(state:string,updated?:'history')=>void,signal?:AbortSignal){
  watchHistory(signal,()=>this.adapter.desktopSnapshot(id,cwd,true),notify);
 }
 recover(_id:string,cwd:string,requestId:string,candidate?:DesktopCandidate){
  if(!candidate)return;
  const input=this.adapter.desktopTurn(candidate.id,cwd,true)?.items.find(item=>item.role==='user');
  if(input&&!input.readWarning&&fingerprint(requestId,input.text)===candidate.fingerprint)return candidate.id;
 }
 async create(id:string,cwd:string){
  await this.connection();
  if(!this.workspace)throw refused();
  if(!this.canCreateIn(cwd))throw refused('此房间与 Antigravity 的授权文件夹不一致。');
  if(this.adapter.desktopIdExists(id))throw refused('此会话不可关联或已在房间中。');
  // Native creation requires a prompt. The room stores only a draft until then.
 }
 async send(id:string,cwd:string,text:string,check:()=>void,options:TurnOptions={}){
  const {workspaceId,requestId,model,linked}=options;
  if(!requestId||!workspaceId||linked===undefined||!this.canCreateIn(cwd)||options.zcodeSettings||options.reasoningLevel)
   throw refused();
  if((!text.trim()&&!options.images?.length)||text.length>32768||Buffer.byteLength(text)>64000||/^\s*-|\0/u.test(text))
   throw refused('Antigravity 无法发送这段文字，请检查开头或长度。');
  const tier=antigravityModelIds.find(item=>item===model);
  if(model&&model!=='default'&&!tier)throw refused('所选模型已不可用，请重新选择。');
  const before=linked?this.adapter.desktopTurn(id,cwd,true):null;
  const ids=linked?null:this.adapter.desktopIds();
  if(options.steerTarget!==undefined){
   if(!linked||model!==undefined||steeringTarget(before)!==options.steerTarget)
    throw refused('当前执行回合已变化，请刷新后再发送。');
  }else if(linked?(!before||before.active):(!ids||id!==workspaceId||ids.has(id)))throw refused();
  if(options.images?.length){
   await this.connection();
   if(!this.canCreateIn(cwd))throw refused();
  }
  try{check();}catch{throw refused();}
  const staged=options.images?.length?await stageAntigravityImages(cwd,options.images):undefined;
  if(staged)text=[text.trim(),staged.reference].filter(Boolean).join('\n\n');
  try{
   if(text.length>32768||Buffer.byteLength(text)>64000)
    throw refused('Antigravity 无法发送这段文字，请检查开头或长度。');
   if(options.steerTarget)this.steering.add(id);
   const result=await this.deliver(id,cwd,text,()=>{check();staged?.validate();},options,
    requestId,linked,tier,before,ids,!!staged);
   return staged?{...result,finished:result.finished.finally(staged.cleanup)}:result;
  }catch(error){
   // An unconfirmed native turn might already be reading the images.
   if(staged){
    if((error as {delivery?:string})?.delivery==='not-sent')await staged.cleanup();
    else setTimeout(()=>void staged.cleanup(),30*60_000).unref();
   }
   throw error;
  }finally{
   if(options.steerTarget)this.steering.delete(id);
  }
 }
 private async deliver(id:string,cwd:string,text:string,check:()=>void,options:TurnOptions,
  requestId:string,linked:boolean,tier:string|undefined,before:ReturnType<AntigravityAdapter['desktopTurn']>,
  ids:Set<string>|null,images:boolean){
  let previous=before?.lastStep??-1;
  const validate=()=>{
   check();
   if(options.steerTarget){
    const current=this.adapter.desktopTurn(id,cwd,true);
    if(!current||steeringTarget(current)!==options.steerTarget||current.lastStep<previous)throw refused();
    previous=current.lastStep;
   }else if(linked&&this.adapter.desktopSnapshot(id,cwd,true)!==before!.snapshot)throw refused();
  };
  const result=await sidecarCall(this.home,linked?{op:'send',id,text,model:tier}:
    {op:'new',text,model:tier,title:options.title},validate,cwd);
  const source=result.id;
  if(!source||(linked?source!==id:!ids||ids.has(source)))throw uncertain();
  if(!linked){
   try{options.rememberCandidate?.({id:source,fingerprint:fingerprint(requestId,text)});}
   catch{throw uncertain();}
  }
  // An agentapi echo alone does not prove delivery. Require an actual new
  // explicit user step on this exact desktop ID, in the authorised folder.
  const deadline=performance.now()+15000;
  do{
   const record=this.adapter.desktopTurn(source,cwd,true);
   const input=record?.items.find(item=>step(item)>previous&&item.role==='user');
   if(input){
    if(input.readWarning||input.text.trim()!==text.trim())throw uncertain();
    const pending=options.steerTarget&&this.replies.get(source);
    const prior=before?.items.findLast(item=>item.role==='user');
    let finished:Promise<boolean>;
    if(pending&&prior&&pending.inputs.get(step(prior))===prior.text.trim()){
     // Only verified follow-ups share a final reply and image lifetime.
     pending.inputs.set(step(input),text.trim());
     finished=pending.finished;
    }else{
     const inputs=new Map([[step(input),text.trim()]]);
     finished=this.waitForReply(source,cwd,inputs).finally(()=>{
      if(this.replies.get(source)?.inputs===inputs)this.replies.delete(source);
     });
     this.replies.set(source,{inputs,finished});
    }
    return {sessionId:source,pollProgress:true,...(images?{turnId:antigravityImageTurn(input)}:{}),finished};
   }
   await delay(250);
  }while(performance.now()<deadline);
  throw uncertain();
 }
 private async waitForReply(id:string,cwd:string,inputs:Map<number,string>){
  const deadline=performance.now()+30*60_000;
  do{
   const record=this.adapter.desktopTurn(id,cwd,true);
   if(record&&!this.steering.has(id)){
    const first=inputs.keys().next().value!;
    const users=record.items.filter(item=>item.role==='user'&&step(item)>=first);
    if(users.length!==inputs.size||users.some(item=>item.readWarning||inputs.get(step(item))!==item.text.trim()))throw uncertain();
    const latest=step(users[users.length-1]);
    // Commentary followed by a tool call is not the final assistant reply.
    if(!record.active&&record.finalReplyStep!==undefined&&record.finalReplyStep>latest)return true;
   }
   await delay(1250,undefined,{ref:false});
  }while(performance.now()<deadline);
  throw uncertain();
 }
}
