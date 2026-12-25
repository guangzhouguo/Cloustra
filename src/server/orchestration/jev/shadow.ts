import type {AgentTask} from '../../../shared/agent-task.js';
import type {AcceptanceView} from '../../../shared/acceptance.js';
import {TypeSafeJevProvider,JevError,type JevProvider} from './provider.js';
import {evidenceObservation,routingObservation,jevHash,type JevObservation} from './input.js';
import {JevStore,type JevRecord} from './store.js';

export interface JevShadowConfig {enabled:boolean;apiKey?:string;model?:string;dailyLimit?:number;timeoutMs?:number}
export function jevShadowConfig(env:NodeJS.ProcessEnv):JevShadowConfig {
 return {enabled:env.MAC_BUTLER_JEV_SHADOW_ENABLED==='1',apiKey:env.TYPESAFE_API_KEY,model:env.MAC_BUTLER_JEV_MODEL??'jev-latest',
  dailyLimit:env.MAC_BUTLER_JEV_DAILY_LIMIT===undefined?50:Number(env.MAC_BUTLER_JEV_DAILY_LIMIT)};
}
export interface JevShadowPort {readonly enabled:boolean;observeRouting(task:AgentTask,requiresVerification?:boolean):void;observeEvidence(view:AcceptanceView):void;report():unknown;close():Promise<void>}
/** One-way observer: it receives copies and has no execution or acceptance ports. */
export class JevShadow implements JevShadowPort {
 private store?:JevStore;private provider?:JevProvider;private queue:JevObservation[]=[];private queued=new Set<string>();
 private running?:Promise<void>;private controller?:AbortController;private closed=false;
 private reason:string;private lastError?:string;private dropped=0;
 private model:string;private dailyLimit:number;private timeoutMs:number;
 constructor(directory:string,config:JevShadowConfig={enabled:false},provider?:JevProvider){
  this.model=config.model??'jev-latest';this.dailyLimit=config.dailyLimit??50;this.timeoutMs=config.timeoutMs??5000;
  this.reason=!config.enabled?'DISABLED':!config.apiKey?.trim()&&!provider?'MISSING_API_KEY':'READY';
  if(this.reason!=='READY')return;
  if(!/^[A-Za-z0-9._-]{1,100}$/.test(this.model)||!Number.isInteger(this.dailyLimit)||this.dailyLimit<1||this.dailyLimit>1000||!Number.isInteger(this.timeoutMs)||this.timeoutMs<1||this.timeoutMs>30000){this.reason='INVALID_CONFIG';return;}
  try{this.store=new JevStore(directory);this.provider=provider??new TypeSafeJevProvider(config.apiKey!.trim(),this.model);}
  catch{this.reason='STORAGE_UNAVAILABLE';}
 }
 get enabled(){return this.reason==='READY'&&!this.closed;}
 observeRouting(task:AgentTask,requiresVerification=false){this.capture(()=>routingObservation(task,requiresVerification));}
 observeEvidence(view:AcceptanceView){this.capture(()=>evidenceObservation(view));}
 private capture(make:()=>JevObservation|null){
  if(this.closed||this.reason!=='READY')return;
  try{
   const observation=make();if(!observation)return;
   const key=this.key(observation);if(this.queued.has(key))return;
   if(this.queue.length>=32){this.dropped++;return;}
   this.queue.push(observation);this.queued.add(key);
   this.kick();
  }catch{this.lastError='OBSERVATION_UNAVAILABLE';}
 }
 private kick(){
  if(this.running||!this.queue.length||!this.enabled)return;
  // Defer work beyond the business response. Recheck arrivals during promise settlement.
  this.running=new Promise<void>(resolve=>setImmediate(resolve)).then(()=>this.drain()).finally(()=>{this.running=undefined;this.kick();});
 }
 private key(o:JevObservation){return jevHash({schema:1,task:o.taskId,stage:o.stage,version:o.version});}
 private async drain(){
  while(this.queue.length&&!this.closed){
   const o=this.queue.shift()!,id=this.key(o);
   try{
    const record:JevRecord={id,schema:1,taskId:o.taskId,stage:o.stage,version:o.version,inputHash:jevHash(o.state),requestedModel:this.model,observedAt:Date.now(),status:'pending',facts:o.facts};
    const reserved=this.store!.reserve(record,this.dailyLimit);
    if(reserved==='full'){this.reason='STORAGE_LIMIT';this.queue=[];break;}
    if(reserved!=='call')continue;
    const controller=this.controller=new AbortController(),start=Date.now();let timer:ReturnType<typeof setTimeout>|undefined;
    try{
     // Race also bounds a broken/test transport that ignores AbortSignal.
     const stopped=new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',()=>reject(new JevError(this.closed?'CLOSED':'TIMEOUT')),{once:true}));
     timer=setTimeout(()=>controller.abort(),this.timeoutMs);timer.unref();
     record.response=await Promise.race([this.provider!.evaluate(o.stage,o.state,controller.signal),stopped]);record.status='recorded';
    }catch(e){record.status='failed';record.reason=e instanceof JevError&&/^(HTTP_\d{3}|INPUT_LIMIT|RESPONSE_LIMIT|INVALID_RESPONSE|NETWORK|ABORTED|CLOSED|TIMEOUT)$/.test(e.code)?e.code:'PROVIDER_FAILED';}
    finally{if(timer)clearTimeout(timer);this.controller=undefined;record.completedAt=Date.now();record.latencyMs=record.completedAt-start;}
    this.store!.finish(record);
   }catch{this.lastError='STORAGE_UNAVAILABLE';this.reason='STORAGE_UNAVAILABLE';this.queue=[];}
   finally{this.queued.delete(id);}
  }
 }
 report(){
  let records:JevRecord[]=[];try{records=this.closed?[]:this.store?.recent()??[];}catch{this.lastError='STORAGE_UNAVAILABLE';}
  return {mode:'shadow-only',enabled:this.reason==='READY'&&!this.closed,reason:this.closed?'CLOSED':this.reason,model:this.model,dailyLimit:this.dailyLimit,queued:this.queue.length,dropped:this.dropped,...(this.lastError?{lastError:this.lastError}:{}),records};
 }
 /** Useful for lifecycle shutdown and deterministic verification, never awaited by a task. */
 async idle(){while(this.running)await this.running;}
 async close(){if(this.closed)return;this.closed=true;this.queue=[];this.controller?.abort();await this.running;this.queued.clear();this.store?.close();}
}
