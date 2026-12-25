import {createHash} from 'node:crypto';
import {z} from 'zod';
import {matchesNativeRequest} from '../../shared/uw-native-chat.js';
import type {ChatGptWebCreator} from '../browser/chatgpt/creator.js';
import type {ChatGptQualificationService} from '../browser/chatgpt/qualification.js';
import type {NativeChatPort} from './native-gateway.js';
import type {OrdinaryCreationReceipt,UwChatGptStore} from './store.js';
import {readNativePage} from './native-history.js';
export type OrdinaryCreationResult={phase:'not-sent';reason:string}|{phase:'pending';threadId?:string}|{phase:'confirmed';threadId:string};
const hash=(prompt:string)=>createHash('sha256').update(prompt).digest('hex');
const COMPLETE_USER_READ_LIMIT=20000;
interface Options {store:UwChatGptStore;creator:Pick<ChatGptWebCreator,'dispatchNewChat'|'assertPrivateThread'>;qualification:Pick<ChatGptQualificationService,'eligibility'|'nativeEligibility'>;native:NativeChatPort;contextThread:(id:string)=>string|null}
export class UwOrdinaryChatCreationService {
 constructor(private readonly options:Options){}
 async capabilities(sessionId:string){return this.options.contextThread(sessionId)?this.options.qualification.eligibility(sessionId):{canCreateChat:false,generation:null,reason:'此 App 会话尚无原生调用上下文。'};}
 async create(input:{sessionId:string;requestId:string;prompt:string;signal:AbortSignal}):Promise<OrdinaryCreationResult>{
  const {store,qualification,creator}=this.options,payloadHash=hash(input.prompt),old=store.ordinaryCreation(input.sessionId,input.requestId);
  if(old){if(old.payloadHash!==payloadHash)throw Object.assign(Error('此请求编号对应的原始消息不一致。'),{status:409});return this.reconcile(input.sessionId,input.requestId);}
  if(input.prompt.length>COMPLETE_USER_READ_LIMIT)return {phase:'not-sent',reason:'首条消息连同引用资料超过普通 Chat 的完整核对上限，未发送。请减少文字或引用资料后重新发送。'};
  const eligible=await this.capabilities(input.sessionId);if(!eligible.canCreateChat||!eligible.generation||input.signal.aborted)return {phase:'not-sent',reason:eligible.reason||'普通 Chat 连接尚未验证。'};
  const context=this.options.contextThread(input.sessionId)!,claim=store.claimOrdinaryCreation({...input,generation:eligible.generation,payloadHash});
  if(claim==='existing')return this.reconcile(input.sessionId,input.requestId);
  if(claim==='busy')return {phase:'not-sent',reason:'另一条普通 Chat 正在创建或核对，请先完成核对。'};
  let result:Awaited<ReturnType<Options['creator']['dispatchNewChat']>>;
  try{
   result=await creator.dispatchNewChat({generation:eligible.generation,prompt:input.prompt,signal:input.signal,beforeDispatch:async()=>{
    input.signal.throwIfAborted();
    if(this.options.contextThread(input.sessionId)!==context||!await qualification.nativeEligibility(input.sessionId,eligible.generation!))throw Error('Native connection changed before dispatch');
    const state=store.native(input.sessionId);if(state?.threadId||state?.pending?.requestId!==input.requestId)throw Error('Discussion changed');
   }});
  }catch{store.settleOrdinaryCreation(input.sessionId,input.requestId,{phase:'pending'});return {phase:'pending'};}
  if(result.phase==='not-sent'){store.settleOrdinaryCreation(input.sessionId,input.requestId,result);return result;}
  store.settleOrdinaryCreation(input.sessionId,input.requestId,{phase:'pending',...(result.threadId?{threadId:result.threadId}:{})});
  return this.reconcile(input.sessionId,input.requestId);
 }
 private async candidate(receipt:OrdinaryCreationReceipt,threadId:string):Promise<boolean>{
  const context=this.options.contextThread(receipt.sessionId);if(!context||context===threadId||!z.string().uuid().safeParse(threadId).success)return false;
  let cursor:string|undefined,matches:string[]=[],complete=false;const cursors=new Set<string>();
  for(let i=0;i<20;i++){
   const page=readNativePage(await this.options.native.call(context,'read_thread',{threadId,...(cursor?{cursor}:{}),turnLimit:10,includeOutputs:true,maxOutputCharsPerItem:COMPLETE_USER_READ_LIMIT}),threadId);
   matches.push(...page.userReceipts.filter(user=>!user.truncated&&matchesNativeRequest(user.text,receipt.requestId)&&hash(user.text)===receipt.payloadHash).map(user=>user.text));
   if(!page.hasMore){complete=true;break;}if(!page.cursor||cursors.has(page.cursor))break;cursors.add(page.cursor);cursor=page.cursor;
  }
  return complete&&matches.length===1&&await this.options.creator.assertPrivateThread(threadId,matches[0]);
 }
 async recoverExisting(sessionId:string,requestId:string,threadId:string):Promise<OrdinaryCreationResult>{
  const receipt=this.options.store.ordinaryCreation(sessionId,requestId),context=this.options.contextThread(sessionId);
  if(!receipt||receipt.phase==='not-sent'||!context)return {phase:'pending'};
  try{
   if(!(await this.options.native.capabilities(context,true)).canRead||!await this.candidate(receipt,threadId))return {phase:'pending'};
   const confirmed:OrdinaryCreationResult={phase:'confirmed',threadId};this.options.store.settleOrdinaryCreation(sessionId,requestId,confirmed);return confirmed;
  }catch{return {phase:'pending'};}
 }
 async reconcile(sessionId:string,requestId:string):Promise<OrdinaryCreationResult>{
  const {store}=this.options,receipt=store.ordinaryCreation(sessionId,requestId);if(!receipt)return {phase:'pending'};
  if(receipt.phase==='confirmed'&&receipt.threadId)return {phase:'confirmed',threadId:receipt.threadId};
  if(receipt.phase==='not-sent')return {phase:'not-sent',reason:'原任务没有派发，请明确重新发送。'};
  const pending:OrdinaryCreationResult={phase:'pending',...(receipt.threadId?{threadId:receipt.threadId}:{})};
  try{
   const eligible=await this.capabilities(sessionId);if(!eligible.canCreateChat||eligible.generation!==receipt.generation)return pending;
   let found:string|undefined;
   if(receipt.threadId){if(await this.candidate(receipt,receipt.threadId))found=receipt.threadId;}
   else{
    const context=this.options.contextThread(sessionId);if(!context)return pending;
    const catalog=await this.options.native.call(context,'list_threads',{limit:50}) as {hasMore?:boolean;nextCursor?:string|null;page?:{hasMore?:boolean;nextCursor?:string|null};threads?:Array<{id:string;kind:string}>;pinnedThreads?:Array<{id:string;kind:string}>};
    if(catalog.hasMore===true||catalog.page?.hasMore===true||catalog.nextCursor||catalog.page?.nextCursor||(catalog.hasMore!==false&&catalog.page?.hasMore!==false))return pending;
    const ids=[...new Set([...(catalog.threads??[]),...(catalog.pinnedThreads??[])].filter(t=>t.kind==='chatgpt').map(t=>t.id))],matches:string[]=[];
    for(const id of ids){if(await this.candidate(receipt,id))matches.push(id);}
    if(matches.length===1)found=matches[0];
   }
   if(!found)return pending;
   const fresh=await this.capabilities(sessionId);if(!fresh.canCreateChat||fresh.generation!==receipt.generation)return pending;
   const confirmed:OrdinaryCreationResult={phase:'confirmed',threadId:found};store.settleOrdinaryCreation(sessionId,requestId,confirmed);return confirmed;
  }catch{return pending;}
 }
}
