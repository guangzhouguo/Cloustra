import type {ChatGptBrowserView,ChatGptWindowOwner,QualificationProbe} from '../../../shared/chatgpt-browser.js';
import {ordinaryProbePrompt} from '../../../shared/chatgpt-browser.js';
import type {NativeChatPort} from '../../uw-chatgpt/native-gateway.js';
import {readNativePage} from '../../uw-chatgpt/native-history.js';
import {browserError} from '../network.js';
import type {ChatGptBrowserStore} from './store.js';
import type {ChatGptWebCreator} from './creator.js';
export {ordinaryProbePrompt};
type Creator=Pick<ChatGptWebCreator,'dispatchNewChat'|'assertPrivateThread'>;
export class ChatGptQualificationService {
 constructor(private readonly options:{store:ChatGptBrowserStore;creator:Creator;native:NativeChatPort;contextThread:(id:string)=>string|null|undefined}){}
 private owned(owner:ChatGptWindowOwner,appSessionId:string,probeId:string):QualificationProbe{
  const probe=this.options.store.getProbe(probeId);
  if(!probe||probe.appSessionId!==appSessionId||JSON.stringify(probe.owner)!==JSON.stringify(owner))throw browserError('此验证不属于当前设备和会话。',403);
  return probe;
 }
 private view(probe:QualificationProbe|undefined,reason:string,canCreateChat=false):ChatGptBrowserView{
  return {generation:this.options.store.connection().generation,stage:canCreateChat?'verified':probe?.phase==='unknown'?'pending':'checking',canCreateChat,reason,...(probe?{probe:{id:probe.id,appSessionId:probe.appSessionId,phase:probe.phase}}:{})};
 }
 private async proof(probe:QualificationProbe,continued:boolean,checkWeb=true):Promise<boolean>{
  const context=this.options.contextThread(probe.appSessionId);
  if(!context||context!==probe.contextThread||probe.generation!==this.options.store.connection().generation||!probe.threadId||probe.threadId===context)return false;
  try{
   const caps=await this.options.native.capabilities(context,true);if(!caps.canRead||!caps.canSend)return false;
   const page=readNativePage(await this.options.native.call(context,'read_thread',{threadId:probe.threadId,turnLimit:10,includeOutputs:true,maxOutputCharsPerItem:20000}),probe.threadId);
   const first=ordinaryProbePrompt(probe.id,'create'),second=ordinaryProbePrompt(probe.id,'continue');
   const creates=page.turns.filter(turn=>!turn.truncated&&turn.text.trim()===first);
   if(creates.length!==1||page.hasMore||(checkWeb&&!await this.options.creator.assertPrivateThread(probe.threadId,first)))return false;
   if(probe.generation!==this.options.store.connection().generation||this.options.contextThread(probe.appSessionId)!==context)return false;
   if(!continued)return true;
   const replies=page.turns.filter(turn=>!turn.truncated&&turn.text.trim()===second&&!['inProgress','in_progress','running'].includes(turn.status)&&!!turn.reply.trim());
   return replies.length===1&&(!checkWeb||await this.options.creator.assertPrivateThread(probe.threadId,second,replies[0].reply))&&probe.generation===this.options.store.connection().generation&&this.options.contextThread(probe.appSessionId)===context;
  }catch{return false;}
 }
 private async reconcile(probe:QualificationProbe):Promise<ChatGptBrowserView>{
  const complete=!!probe.continueRequestId;
  const valid=await this.proof(probe,complete),latest=this.options.store.getProbe(probe.id);
  if(latest&&(latest.threadId!==probe.threadId||latest.continueRequestId!==probe.continueRequestId))return this.reconcile(latest);
  if(valid){
   probe={...probe,phase:complete?'verified':'awaiting-continue'};this.options.store.saveProbe(probe);
   return this.view(probe,complete?'普通 Chat 创建与原生续聊已验证；每次新建前会重新核对。':'已读回同一私有测试聊天，请明确执行第二步原生续聊验证。',complete);
  }
  probe={...probe,phase:'unknown'};this.options.store.saveProbe(probe);
  return this.view(probe,'连接尚未核对：请关闭登录窗口，确认网页和原生 App 使用同一账号后重新核对。不会自动重发验证消息。');
 }
 async start(owner:ChatGptWindowOwner,appSessionId:string,requestId:string,guard:()=>void=()=>{}):Promise<ChatGptBrowserView>{
  guard();
  const context=this.options.contextThread(appSessionId);if(!context)throw browserError('请从有效的 UW 会话进入连接验证。',409);
  const existing=this.options.store.getProbe(requestId);
  if(existing)return this.reconcile(this.owned(owner,appSessionId,requestId));
  const active=this.options.store.latestProbe();if(active&&active.generation===this.options.store.connection().generation&&['starting','continuing'].includes(active.phase))throw browserError('另一项连接验证正在处理，请稍后核对。',409);
  let probe:QualificationProbe={id:requestId,appSessionId,owner,generation:this.options.store.connection().generation,threadId:null,phase:'starting',createRequestId:requestId,continueRequestId:null,contextThread:context};
  this.options.store.saveProbe(probe);
  try{
   const caps=await this.options.native.capabilities(context,true);if(!caps.canRead||!caps.canSend)return this.reconcile(probe);
   const result=await this.options.creator.dispatchNewChat({generation:probe.generation,prompt:ordinaryProbePrompt(probe.id,'create'),signal:AbortSignal.timeout(30000),beforeDispatch:async()=>{
    guard();
    if(probe.generation!==this.options.store.connection().generation||this.options.contextThread(appSessionId)!==context)throw Error('Connection changed');
    probe={...probe,phase:'unknown'};this.options.store.saveProbe(probe);
   }});
   probe={...probe,phase:'unknown',threadId:result.phase==='unconfirmed'?result.threadId??null:null};this.options.store.saveProbe(probe);
  }catch{probe={...probe,phase:'unknown'};this.options.store.saveProbe(probe);}
  return this.reconcile(probe);
 }
 async continue(owner:ChatGptWindowOwner,appSessionId:string,probeId:string,requestId:string,guard:()=>void=()=>{}):Promise<ChatGptBrowserView>{
  guard();
  let probe=this.owned(owner,appSessionId,probeId);
  if(probe.continueRequestId)return this.reconcile(probe);
  if(!await this.proof(probe,false))return this.reconcile(probe);
  guard();
  probe=this.owned(owner,appSessionId,probeId);if(probe.continueRequestId)return this.reconcile(probe);
  probe={...probe,continueRequestId:requestId,phase:'continuing'};this.options.store.saveProbe(probe);
  try{await this.options.native.call(probe.contextThread,'send_message_to_thread',{threadId:probe.threadId!,prompt:ordinaryProbePrompt(probe.id,'continue')});}catch{/* Persisted uncertain stage is reconciled, never replayed. */}
  return this.reconcile(probe);
 }
 async status(owner:ChatGptWindowOwner):Promise<ChatGptBrowserView|null>{const probe=this.options.store.latestProbe(undefined,owner);return probe?this.reconcile(probe):null;}
 async eligibility(appSessionId:string):Promise<{canCreateChat:boolean;generation:string|null;reason:string}>{
  const probe=this.options.store.latestProbe(appSessionId);
  if(!probe)return {canCreateChat:false,generation:null,reason:'普通 Chat 原生连接尚未验证，请从 UW 打开云舱浏览器。'};
  const view=await this.reconcile(probe);return {canCreateChat:view.canCreateChat,generation:view.canCreateChat?view.generation:null,reason:view.reason};
 }
 /** Recheck native account access while the creator already owns the browser lock. */
 async nativeEligibility(appSessionId:string,generation:string):Promise<boolean>{const probe=this.options.store.latestProbe(appSessionId);return !!probe&&probe.generation===generation&&!!probe.continueRequestId&&this.proof(probe,true,false);}
}
