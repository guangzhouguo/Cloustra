import {apiGet,ApiTransportError,captureAccessCheck,directSelected} from './api';
import {getMessageRoutes} from './message-route';
export {OFFLINE_SESSIONS_KEY,readOfflineSessions,readOfflineSessionsPersistent,rememberOfflineSession} from './offline-sessions';
import type {SessionDetail} from '../shared/types';
import type {CodexDelivery} from '../shared/codex-sync';
import {isNativeDeliverySettled,type CodexSubmission} from './codex-sync';

export interface CloudMessage {requestId:string;threadId:string;text:string;status:string;createdAt:number;updatedAt:number;detail:string|null}
export interface CloudState {macOnline:boolean;canExecute:boolean;csrfToken:string;threads:{id:string;title:string}[];messages:CloudMessage[]}
/** A durable cloud receipt owns its request even when it predates this page load. */
export async function rememberCloudMessageOwners(messages:CloudMessage[]):Promise<void> {
  const routes=getMessageRoutes();for(const message of messages)await routes.adopt(message.threadId,message.requestId,'cloud');
}
export const cloudMessageLabel=(message:CloudMessage,offline:boolean)=>({waiting:offline?'等待主机上线接收':'等待 Codex 接收',delivering:'正在交给 Codex',delivered:'已交给 Codex，执行状态同步中',needs_review:'待送达',failed:'未完成交付',cancelled:'已撤回'}[message.status]??'正在同步');
export function cloudReceipt(message:CloudMessage):CodexDelivery {
  const statuses:Record<string,CodexDelivery['status']>={waiting:'queued',delivering:'queued',delivered:'accepted',needs_review:'delivery_unknown',failed:'failed',cancelled:'cancelled'};
  return {id:`cloud:${message.requestId}`,requestId:message.requestId,threadId:message.threadId,text:message.text,status:statuses[message.status]??'delivery_unknown',turnId:null,createdAt:new Date(message.createdAt).toISOString(),updatedAt:new Date(message.updatedAt).toISOString(),error:message.status==='needs_review'||message.status==='failed'?message.detail:null};
}
export async function dispatchCloudSessionMessage(submission:CodexSubmission,post:(path:string,body:unknown)=>Promise<CloudMessage>):Promise<CodexDelivery>{
 if(directSelected())throw new ApiTransportError('原云端消息需要手动切换云端核对；直连模式不会读取或发送云端队列。');
  if(submission.attachmentIds?.length)throw Error('图片需要主机在线后发送，草稿已保留。');
  const checkAccess=captureAccessCheck();
  const routes=getMessageRoutes();await routes.refresh();checkAccess();
  const owner=routes.owner(submission.threadId,submission.requestId);
  if(owner==='host')throw new ApiTransportError('原消息由主机接收，请核对原会话回执；不会改用云端重复发送。');
  let message:CloudMessage|undefined;
  if(owner==='cloud')message=(await apiGet<CloudState>('/api/cloud/state')).messages.find(value=>value.requestId===submission.requestId&&value.threadId===submission.threadId);
  else{const claimed=await routes.claim(submission.threadId,submission.requestId,'cloud');checkAccess();if(!claimed)return dispatchCloudSessionMessage(submission,post);message=await post('/api/cloud/messages',{requestId:submission.requestId,threadId:submission.threadId,text:submission.text});}
  checkAccess();
  if(!message)throw new ApiTransportError('原云端消息结果待核对；不会重复发送。');
  if(message.requestId!==submission.requestId||message.threadId!==submission.threadId||message.text!==submission.text)throw Error('发送结果与原会话或消息不匹配，草稿已保留。');
  return cloudReceipt(message);
}
// A poll can start before Send/Cancel and finish after it. Preserve the newest
// durable receipt, including messages absent from that older snapshot.
export function mergeCloudMessages(current:CloudMessage[],incoming:CloudMessage[]):CloudMessage[]{
  const byId=new Map(current.map(message=>[message.requestId,message]));
  for(const message of incoming){const previous=byId.get(message.requestId);if(!previous||message.updatedAt>=previous.updatedAt)byId.set(message.requestId,message);}
  return [...byId.values()].sort((a,b)=>b.createdAt-a.createdAt).slice(0,200);
}
export function visibleCloudMessages(messages:CloudMessage[],threadId:string|null,receipts:CodexDelivery[],history?:SessionDetail|null):CloudMessage[]{
  const nativeReceipts=new Map(receipts.filter(receipt=>receipt.threadId===threadId&&!receipt.id.startsWith('cloud:')).map(receipt=>[receipt.requestId,receipt]));
  const confirmed=(history?.session.id===threadId?history.items:[]).filter(item=>!item.receiptPending||!!item.turnId);
  const confirmedIds=new Set(confirmed.filter(item=>item.role==='user').map(item=>item.clientRequestId).filter(Boolean));
  const timestamps=confirmed.flatMap(item=>{const time=Date.parse(item.timestamp??'');return Number.isFinite(time)?[time]:[];});
  const oldestVisible=timestamps.length?Math.min(...timestamps):null;
  return messages.filter(message=>{
    if(message.threadId!==threadId||message.status==='cancelled'||confirmedIds.has(message.requestId))return false;
    const receipt=nativeReceipts.get(message.requestId);
    // The host queue or its read-only handoff placeholder already owns this
    // presentation, including a consumed queue entry awaiting confirmation.
    if(receipt && (isNativeDeliverySettled(receipt) || receipt.status==='queued'||receipt.status==='delivery_unknown'))return false;
    // Completed messages outside the loaded history window must not reappear
    // below the newest reply. Pending work stays visible regardless of age.
    if(message.status==='delivered'&&oldestVisible!==null&&message.updatedAt<oldestVisible)return false;
    return true;
  }).map(message=>{
    const receipt=nativeReceipts.get(message.requestId);
    return receipt&&receipt.text!==message.text?{...message,text:receipt.text}:message;
  }).sort((a,b)=>a.createdAt-b.createdAt);
}
export function offlineSession(thread:{id:string;title:string}):SessionDetail {
  return {session:{id:thread.id,provider:'codex',title:thread.title,cwd:'',model:null,updatedAt:'',archived:false,state:'offline',stateSource:'cloud-directory',capabilities:{read:false,send:true,interrupt:false}},items:[],coverage:'unknown',coverageNote:'这个会话尚未在此浏览器缓存，电脑上线后可读取。',totalItems:null,observedAt:'',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'unavailable',note:'主机离线'}};
}
