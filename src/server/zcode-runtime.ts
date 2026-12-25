import type {AgentConnection} from '../shared/agent-connection.js';
import {ZCodeNative} from './zcode-native.js';
import {randomUUID} from 'node:crypto';
import {existsSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {sessionAgents} from '../shared/agent-workspace.js';
import {desktopError,type ZCodeOwner} from './zcode-desktop.js';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {ZCodeAdapter} from './adapters/zcode.js';

import {watchHistory,type DesktopRuntime,type TurnOptions} from './desktop-runtime.js';

function cliPath(){
  const configured=process.env.CLOUSTRA_ZCODE_CLI;
  return [configured,'/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs',
    join(homedir(),'Applications/ZCode.app/Contents/Resources/glm/zcode.cjs'),
    '/opt/ZCode/resources/glm/zcode.cjs','/opt/zcode/resources/glm/zcode.cjs',
    process.env.LOCALAPPDATA&&join(process.env.LOCALAPPDATA,'Programs','ZCode','resources/glm/zcode.cjs'),
    process.env.ProgramFiles&&join(process.env.ProgramFiles,'ZCode','resources/glm/zcode.cjs')]
    .find((p):p is string=>!!p&&isAbsolute(p)&&existsSync(p));
}

const identity=z.string().regex(sessionAgents.zcode.sourceId);
const operation=z.object({sessionId:identity,commandId:z.string().min(1).max(4096)});
const submission=z.object({id:identity,accepted:z.boolean(),operation:operation.optional()});
const connection=z.object({models:z.array(z.object({id:z.string().min(1),name:z.string()}))});
const status=z.object({state:z.enum(['running','idle','needs_attention','unknown']),updatedAt:z.string().optional(),executionId:z.string().min(1).optional()});
const event=z.object({state:z.enum(['running','completed','failed','interrupted','unknown'])});

function directory(cwd:string){
 try{if(isAbsolute(cwd)&&realpathSync(cwd)===cwd)return;}catch{}
 throw desktopError('PROJECT');
}
type Notify=(state:string,updated?:'history')=>void;
type Observer={cwd:string;executionId?:string;signal?:AbortSignal;expires:number;notify:Notify};

/** ZCode owns the task and its execution. Only history is read from disk.
 * A failed resume must never be converted to a new conversation. */
export class HostZCode implements DesktopRuntime {
 readonly desktop=true;
 readonly readsTurnState=true;
 private checking?:Promise<AgentConnection>;
 private adapter:ZCodeAdapter;
 private readonly native?:ZCodeNative;
 private watching=new Map<string,Observer>();
 constructor(home=homedir(),private locate=cliPath,private readonly owner?:ZCodeOwner){
  this.adapter=new ZCodeAdapter({zcodeHome:join(home,'.zcode')});
  if(!owner)this.native=new ZCodeNative(home,locate,this.adapter);
 }
 // Never retry a failed operation via a different transport.
 private request(body:Parameters<ZCodeOwner['request']>[0],check?:()=>void){
  if(!this.owner?.available())throw desktopError('SETUP');
  return this.owner.request(body,check);
 }
 private shared=false;
 available(){return this.owner?.available()||!!this.locate()||this.adapter.desktopCatalogAvailable();}
 writable(id?:string,cwd?:string,workspaceId?:string){
  return this.native?this.native.writable(id,cwd,workspaceId):this.shared&&!!this.owner?.available();
 }
 imports(){return this.adapter.importSessions();}
 list(cwd:string){return this.adapter.localSessions(cwd);}
 connection(_refresh=false):Promise<AgentConnection>{
  return this.checking??=this.probe().finally(()=>{this.checking=undefined;});
 }
 async creationModels(){
  if(this.native)return this.native.models();
  return (await this.connection()).models;
 }
 private async probe():Promise<AgentConnection>{
  if(this.owner?.available()){
   try{
    const {models}=connection.parse(await this.request({op:'status'}));
    this.shared=models.length>0;
    return {state:this.shared?'ready':'model-required',desktop:'shared',models};
   }catch{/* Never launch a new process or change application settings on a failed probe. */}
  }
  this.shared=false;
  if(this.native?.writable())return {state:'ready',desktop:'resume',canCreate:true,zcodeModes:await this.native.supportsModes(),models:[]};
  if(this.adapter.hasDesktopHistory())return {state:'unavailable',desktop:'history',models:[]};
  return {state:this.available()?'unavailable':'not-installed',models:[]};
 }
 private localState(id:string,cwd:string){
  if(!identity.safeParse(id).success)throw desktopError('SESSION');
  try{
   const state=this.adapter.localState(id,cwd);
   if(state!=='blocked')return state;
  }catch{}
  throw desktopError('SESSION');
 }
 ownsTurn(id:string,cwd:string){return !!this.native?.ownsTurn(id,cwd);}
 history(id:string,cwd:string,limit:number,workspaceId?:string):ReturnType<DesktopRuntime['history']>{
  if(this.native){
   const data=this.adapter.nativeHistory(id,cwd,limit,workspaceId,this.native.activeInput(id,cwd));
   if(!data)throw desktopError('SESSION');
   return {...data,historyRequestIds:true};
  }
  return this.localState(id,cwd)==='missing'?{items:[],coverage:'visible' as const,totalItems:0,coverageNote:''}:this.adapter.history(id,limit);
 }
 recover(id:string,cwd:string,requestId:string){
  try{
   directory(cwd);
   if(this.native)return this.native.recover(id,cwd,requestId);
   if(!this.owner?.available())return;
   const native=this.owner.recover?.(id,cwd,requestId);
   if(native&&this.localState(native,cwd)==='ready')return native;
  }catch{/* Keep an unconfirmed binding closed until desktop persistence catches up. */}
 }
 async create(_id:string,cwd:string){
  directory(cwd);
  if(this.native?.writable())return;
  const result=await this.connection();
  if(result.desktop!=='shared')throw desktopError('SETUP');
  if(result.state!=='ready')throw Object.assign(Error('ZCode 暂无可用模型。'),{status:409,delivery:'not-sent'});
 }
 async rename(id:string,cwd:string,title:string,check:()=>void,workspaceId?:string){
  directory(cwd);
  if(!this.native)throw desktopError('SETUP');
  await this.native.rename(id,cwd,title,check,workspaceId);
 }
 async stop(id:string,cwd:string){
  if(this.native)return this.native.stop(id,cwd);
  directory(cwd);this.localState(id,cwd);
  const observed=this.watching.get(id);
  if(!observed?.executionId||observed.cwd!==cwd)throw desktopError('BUSY');
  z.object({stopped:z.literal(true)}).parse(await this.request({op:'stop',id,cwd,executionId:observed.executionId,requestId:randomUUID()}));
 }
 async open(id:string,cwd:string){
  directory(cwd);this.localState(id,cwd);
  z.object({opened:z.literal(true)}).parse(await this.request({op:'open',id,cwd}));
 }
 async send(id:string,cwd:string,text:string,check:()=>void,options:TurnOptions={}){
  directory(cwd);
  if(this.native)return this.native.send(id,cwd,text,check,options);
  if(options.zcodeSettings)throw desktopError('SETTINGS');
  if(options.reasoningLevel)throw desktopError('MODEL');
  const prior=this.localState(id,cwd);
  // Never turn an imported or pre-upgrade thread into a new desktop task.
  const linked=options.linked!==false||prior==='ready';
  const prompt=[text,...(options.images??[]).map(path=>'@'+JSON.stringify(path))].filter(Boolean).join('\n');
  const value=await this.request({
   ...linked?{op:'send',id}:{op:'create',title:options.title},cwd,
   binding:options.recoverable?id:undefined,text:prompt,requestId:options.requestId??randomUUID(),model:options.model
  },check);
  const result=submission.safeParse(value);
  if(!result.success||linked&&result.data.id!==id)throw desktopError('FAILED',true);
  const {id:sessionId,operation:turn,accepted}=result.data;
  let failure='';
  const finished=(async()=>{
   if(!accepted||!turn||turn.sessionId!==sessionId){failure='delivery_unknown';return false;}
   let failures=0;
   for(;;){
    let state:string;
    try{
     state=event.parse(await this.request({op:'wait',cwd,id:sessionId,operation:turn})).state;
     failures=0;
    }catch(error){
     // Poll the same operation on reconnect. Never retry the submitted input.
     if(++failures>5||['DENIED','SESSION'].includes((error as {code?:string}).code??'')){
      failure='delivery_unknown';return false;
     }
     await delay(500*2**(failures-1));continue;
    }
    if(state==='completed')return true;
    if(state!=='running'){failure=state==='unknown'?'delivery_unknown':state;return false;}
    await delay(350);
   }
  })();
  return {sessionId,finished,failure:()=>failure};
 }
 observe(id:string,cwd:string,notify:Notify,signal?:AbortSignal){
  if(signal?.aborted)return;
  if(!this.owner?.available()){
   watchHistory(signal,()=>this.adapter.desktopSnapshot(id,cwd),notify);
   return;
  }
  let current=this.watching.get(id);
  if(current){
   if(current.cwd!==cwd||current.signal)return;
   current.expires=Date.now()+75000;
   if(!signal)return;
   current.notify=notify;
   current.signal=signal;
  }else{
   if(!signal&&this.watching.size>=32)return;
   current={cwd,expires:Date.now()+75000,notify,signal};
   this.watching.set(id,current);
   const observer=current;
   void this.watch(id,observer).finally(()=>{if(this.watching.get(id)===observer)this.watching.delete(id);});
  }
  signal?.addEventListener('abort',()=>{
   if(this.watching.get(id)===current)this.watching.delete(id);
  },{once:true});
 }
 private async watch(id:string,observer:Observer){
  let last='',backoff=1000;
  const active=()=>this.watching.get(id)===observer&&(observer.signal?!observer.signal.aborted:observer.expires>Date.now());
  while(active()){
   try{
    const row=status.parse(await this.request({op:'state',id,cwd:observer.cwd}));
    if(!active())return;
    observer.executionId=row.executionId;
    const key=row.state+'|'+(row.updatedAt??'')+'|'+(row.executionId??'');
    if(key!==last||row.state==='running'){last=key;observer.notify(row.state);}
    backoff=1000;
    await delay(row.state==='running'?1500:5000,undefined,{ref:false});
   }catch{
    if(!active()||!observer.signal)return;
    observer.executionId=undefined;
    this.shared=false;
    const current=this.adapter.desktopSnapshot(id,observer.cwd)??'offline';
    if(last!==current){last=current;observer.notify('unknown');}
    await delay(backoff,undefined,{ref:false});
    backoff=Math.min(10000,backoff*2);
   }
  }
 }
}
