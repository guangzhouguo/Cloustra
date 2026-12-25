import type {SessionDialogueSnapshot} from '../../shared/session-dialogue.js';
import type {UwChatGptInput,UwChatGptRequest,UwChatGptView} from '../../shared/uw-chatgpt.js';
import {matchesNativeRequest,type NativeChatSelection,type NativeChatState} from '../../shared/uw-native-chat.js';
import type {NativeAppCapabilities} from '../../shared/native-app-capabilities.js';
import type {UwChatGptStore} from './store.js';
import type {NativeChatPort} from './native-gateway.js';
import {acknowledgedMainCursor,nativePrompt,readNativePage} from './native-history.js';
import {createHash} from 'node:crypto';
import {unavailableNativeCapabilities} from '../native-app-capabilities.js';
import type {UwOrdinaryChatCreationService} from './ordinary-creation.js';
import type {SessionMemoryHost} from '../session-memory-host.js';
const fail=(message:string,status=409)=>Object.assign(Error(message),{status,safeForDisplay:true});
interface Options {
 store:UwChatGptStore;native:NativeChatPort;source:{sync:(id:string)=>Promise<SessionDialogueSnapshot>;read?:(id:string)=>Promise<SessionDialogueSnapshot|null>};
 session:(id:string)=>{id:string;title:string;nativeThreadId?:string|null}|null;
 contextThread:(id:string)=>string|null;onChange?:(id:string)=>void;refreshMs?:number;pollMs?:number;
 ordinaryCreation?:Pick<UwOrdinaryChatCreationService,'capabilities'|'create'|'reconcile'|'recoverExisting'>;
 memory?:Pick<SessionMemoryHost,'context'>;
}
type ReadState={available:boolean;capabilities:NativeAppCapabilities;canCreateChat?:boolean;reason:string;choices:Array<{id:string;title:string}>};
/** Uses only public native tools. No credentials, model API, or executor writes. */
export class UwNativeChatService {
 private locks=new Map<string,Promise<unknown>>();private synced=new Map<string,number>();private closed=false;
 private catalog: {at:number;context:string;choices:Array<{id:string;title:string;updatedAt?:number}>}|null=null;
 private creationChecks=new Map<string,{requestId:string;at:number;index:number;cursors:Map<string,string>}>();
 private readers=new Map<string,ReadState>();private timers=new Map<string,ReturnType<typeof setTimeout>>();
 private watching=new Set<string>();private activeUntil=new Map<string,number>();private signatures=new Map<string,string>();
 constructor(private options:Options){for(const id of options.store.pendingNativeSessions())this.schedule(id,0);}
 /** Phone GETs read durable state immediately. One host reader owns native IO;
  * it also survives a closed/suspended phone and a host restart. Never retries writes. */
 async watch(id:string):Promise<UwChatGptView>{
  this.session(id);this.activeUntil.set(id,Date.now()+10000);this.schedule(id,0);
  return this.present(id,this.readers.get(id)??{available:false,capabilities:unavailableNativeCapabilities(),reason:'正在同步主机上的原生会话…',choices:[]});
 }
 private schedule(id:string,delay=this.options.pollMs??2500){
  if(this.closed||this.timers.has(id)||this.watching.has(id))return;
  const timer=setTimeout(()=>{
   this.timers.delete(id);this.watching.add(id);
   void this.get(id).then(view=>{
    const signature=createHash('sha256').update(JSON.stringify([view.requests.map(r=>[r.id,r.status,r.reply,r.error]),view.native])).digest('hex');
    if(signature!==this.signatures.get(id)){this.signatures.set(id,signature);this.options.onChange?.(id);}
   }).catch(()=>{/* Transient read failure cannot trigger a resend or lose receipts. */}).finally(()=>{
    this.watching.delete(id);
    if(!this.closed&&(this.options.store.native(id)?.pending||Date.now()<(this.activeUntil.get(id)??0)))this.schedule(id);
   });
  },delay);timer.unref?.();this.timers.set(id,timer);
 }
 private session(id:string){const s=this.options.session(id);if(!s)throw fail('App 会话不存在。',404);return s;}
 private context(id:string){const context=this.options.contextThread(id);if(!context)throw fail('原生会话连接尚未就绪；请先连接一个主会话。',503);return context;}
 private async lock<T>(id:string,work:()=>Promise<T>):Promise<T>{
  const previous=this.locks.get(id);const next=(previous??Promise.resolve()).catch(()=>{}).then(work);this.locks.set(id,next);
  try{return await next;}finally{if(this.locks.get(id)===next)this.locks.delete(id);}
 }
 private async choices(id:string){
  const context=this.context(id);if(this.catalog?.context===context&&Date.now()-this.catalog.at<15000)return this.catalog.choices;
  const value=await this.options.native.call(context,'list_threads',{limit:50}) as {threads?:Array<{id:string;title:string;kind:string;updatedAt?:number}>;pinnedThreads?:Array<{id:string;title:string;kind:string;updatedAt?:number}>};
  const choices=[...new Map([...(value.pinnedThreads??[]),...(value.threads??[])].filter(t=>t.kind==='chatgpt'&&typeof t.id==='string'&&typeof t.title==='string').map(t=>[t.id,{id:t.id,title:t.title,...(typeof t.updatedAt==='number'?{updatedAt:t.updatedAt}:{})}])).values()];
  this.catalog={context,at:Date.now(),choices};return choices;
 }
 private async page(id:string,threadId:string,cursor?:string){return readNativePage(await this.options.native.call(this.context(id),'read_thread',{threadId,...(cursor?{cursor}:{}),turnLimit:10,includeOutputs:true,maxOutputCharsPerItem:20000}),threadId);}
 private matchesPending(id:string,state:NativeChatState,turn:{text:string;truncated:boolean}):boolean{
  const pending=state.pending;if(!pending||!matchesNativeRequest(turn.text,pending.requestId))return false;
  if(state.selection.kind!=='new-chat')return true;
  const receipt=this.options.store.ordinaryCreation(id,pending.requestId);
  if(!receipt)return !!state.threadId; // Subsequent sends already target the bound native conversation.
  return !turn.truncated&&createHash('sha256').update(turn.text).digest('hex')===receipt.payloadHash;
 }
 /** Cloud creation may return only a clientThreadId. Never use it as a server ID
  * or resend the prompt. Resolve through recent native history and the exact marker. */
 private async recoverCreation(id:string,state:NativeChatState){
  const pending=state.pending,request=pending&&this.options.store.find(id,pending.requestId);
  if(!pending||!request)return;
  let check=this.creationChecks.get(id);
  if(!check||check.requestId!==pending.requestId){check={requestId:pending.requestId,at:0,index:0,cursors:new Map()};this.creationChecks.set(id,check);}
  if(Date.now()-check.at<(this.options.refreshMs??2500))return;
  check.at=Date.now();
  const since=Date.parse(request.createdAt)/1000-60;
  const candidates=(await this.choices(id)).filter(t=>t.id!==this.session(id).nativeThreadId&&typeof t.updatedAt==='number'&&Number.isFinite(t.updatedAt)&&t.updatedAt>=since);
  for(let count=0;count<Math.min(3,candidates.length);count++){
   const candidate=candidates[check.index++%candidates.length];
   let page:Awaited<ReturnType<UwNativeChatService['page']>>;
   try{page=await this.page(id,candidate.id,check.cursors.get(candidate.id));}catch{continue;}
   if(page.turns.some(t=>matchesNativeRequest(t.text,pending.requestId))){
    const recovered={...state,threadId:candidate.id,title:page.title,history:page.turns,cursor:page.cursor,hasMore:page.hasMore,busy:page.busy,recoveryError:undefined};
    this.options.store.saveNative(id,recovered);Object.assign(state,recovered);this.creationChecks.delete(id);return;
   }
   if(page.hasMore&&page.cursor)check.cursors.set(candidate.id,page.cursor);else check.cursors.delete(candidate.id);
  }
  // Older installations may have claimed acceptance without any confirmed ID.
  this.options.store.update(id,request.id,{error:pending.clientThreadId?'原生正在创建会话，正在自动同步正式会话与回复。':'正在自动核对原生创建结果；尚未确认会话，不会重复发送。'});
 }
 async select(id:string,input:NativeChatSelection){
  const session=this.session(id);return this.lock(session.id,async()=>{
   const store=this.options.store,old=store.native(session.id);
   const recover=!!old?.pending&&!old.threadId&&old.pending.phase==='sending'&&input.kind==='existing';
   if(!recover&&old&&(old.pending||store.list(session.id).some(r=>r.source==='native-desktop'&&r.nativeDelivery!=='not-sent')))throw fail('此讨论已开始，不能改连其他原生会话。');
   const capabilities=await this.options.native.capabilities(this.context(session.id),true);
   if(!capabilities.canRead||input.kind==='new-work'&&!capabilities.canCreateWork)throw fail(capabilities.reason||'主机尚未提供新建 Work 接口。',503);
   if(input.kind==='new-chat'){
    const eligible=await this.options.ordinaryCreation?.capabilities(session.id);
    if(!capabilities.canSend||!eligible?.canCreateChat)throw fail(eligible?.reason||'此主机尚未提供已验证的普通 Chat 创建。',503);
   }
   await this.choices(session.id);
   if(input.kind==='existing'){
    if(input.threadId===session.nativeThreadId)throw fail('UW 讨论不能使用主 Agent 会话。');
    if(!(await this.choices(session.id)).some(t=>t.id===input.threadId))throw fail('请从当前主机的原生会话列表选择。');
    const page=await this.page(session.id,input.threadId);
    if(recover){
     if(page.turns.some(t=>this.matchesPending(session.id,old!,t))){
      if(old!.selection.kind==='new-chat'&&(await this.options.ordinaryCreation?.recoverExisting(session.id,old!.pending!.requestId,input.threadId))?.phase!=='confirmed')throw fail('普通 Chat 的完整回执或网页模式尚未核对，请关闭登录窗口后重试。');
      store.saveNative(session.id,{...old!,threadId:input.threadId,title:page.title,recovery:undefined,recoveryError:undefined});await this.refresh(session.id,true);
     }
     else if(page.hasMore&&page.cursor)store.saveNative(session.id,{...old!,recovery:{threadId:input.threadId,cursor:page.cursor,history:page.turns},recoveryError:undefined});
     else throw fail('此原生会话不含待核对消息，不能连接。');
    }else store.saveNative(session.id,{selection:input,threadId:input.threadId,title:page.title,mode:'existing',history:page.turns.reverse(),cursor:page.cursor,hasMore:page.hasMore,busy:page.busy,mainHashes:[]});
   }else store.saveNative(session.id,{selection:input,threadId:null,title:session.title,mode:input.kind==='new-chat'?'chat':'work',history:[],cursor:null,hasMore:false,busy:false,mainHashes:[]});
   this.options.onChange?.(id);return {selected:true};
  });
 }
 private async refresh(id:string,force=false){
  const {store}=this.options,state=store.native(id);if(!state)return;
  if(state.pending?.phase==='preparing'){
   const request=store.find(id,state.pending.requestId);if(request)store.update(id,request.id,{status:'failed',nativeDelivery:'not-sent',error:'主机在发送前重启，本条消息未发送。'});
   delete state.pending;store.saveNative(id,state);
  }
  if(!state.threadId&&state.recovery&&state.pending){
   const recovery=state.recovery,page=await this.page(id,recovery.threadId,recovery.cursor);recovery.history.push(...page.turns);
   if(page.turns.some(t=>this.matchesPending(id,state,t))){
    if(state.selection.kind==='new-chat'&&(await this.options.ordinaryCreation?.recoverExisting(id,state.pending.requestId,recovery.threadId))?.phase!=='confirmed'){state.recoveryError='普通 Chat 的完整回执或网页模式尚未核对。';store.saveNative(id,state);return;}
    state.threadId=recovery.threadId;state.title=page.title;state.history=recovery.history;state.cursor=page.cursor;state.hasMore=page.hasMore;delete state.recovery;
   }
   else if(page.hasMore&&page.cursor){recovery.cursor=page.cursor;store.saveNative(id,state);return;}
   else{delete state.recovery;state.recoveryError='所选原生会话未找到待核对的消息，请选择正确会话。';store.saveNative(id,state);return;}
   store.saveNative(id,state);
  }
  if(!state.threadId&&state.pending&&!state.recovery){
   if(state.selection.kind==='new-chat'){
    const result=await this.options.ordinaryCreation?.reconcile(id,state.pending.requestId);
    if(result?.phase==='confirmed')Object.assign(state,store.native(id)!);
    else if(result?.phase==='not-sent'){const request=store.find(id,state.pending.requestId);if(request)store.update(id,request.id,{status:'failed',nativeDelivery:'not-sent',error:result.reason});delete state.pending;store.saveNative(id,state);}
    else{const request=store.find(id,state.pending.requestId);if(request)store.update(id,request.id,{error:'普通 Chat 创建结果待核对；不会重复创建或发送，可选择已有会话恢复。'});}
   }else await this.recoverCreation(id,state);
  }
  if(!state.threadId||(!force&&Date.now()-(this.synced.get(id)??0)<(this.options.refreshMs??2500)))return;
  const page=await this.page(id,state.threadId);const turns=new Map(state.history.map(t=>[t.id,t]));
  const known=new Set(turns.keys());
  if(state.history.length&&page.hasMore&&page.cursor&&page.turns.every(t=>!known.has(t.id))&&!state.catchupCursor)state.catchupCursor=page.cursor;
  for(const t of page.turns)turns.set(t.id,t);
  if(state.catchupCursor){
   const gap=await this.page(id,state.threadId,state.catchupCursor);
   state.catchupCursor=gap.turns.some(t=>known.has(t.id))||!gap.hasMore?null:gap.cursor;
   for(const t of gap.turns)turns.set(t.id,t);
  }
  // Import one older page per refresh. Persist cursor and disclose partial history.
  if(state.hasMore&&state.cursor){const older=await this.page(id,state.threadId,state.cursor);for(const t of older.turns)turns.set(t.id,t);state.cursor=older.cursor;state.hasMore=older.hasMore;}
  else if(!state.history.length){state.cursor=page.cursor;state.hasMore=page.hasMore;}
  state.history=[...turns.values()].sort((a,b)=>a.startedAt-b.startedAt);state.title=page.title;state.busy=page.busy;
  if(state.pending){
   const request=store.find(id,state.pending.requestId),turn=state.history.find(t=>this.matchesPending(id,state,t));
   if(request&&turn){
    state.mainHashes=state.pending.mainHashes;
    if(state.pending.mainCursor)state.mainCursor=state.pending.mainCursor;
    const completed=turn.status==='completed',failed=['failed','interrupted','cancelled'].includes(turn.status);
    store.update(id,request.id,{nativeDelivery:'accepted',reply:turn.reply,status:completed?'completed':failed?'failed':'running',error:turn.truncated?'原生接口返回的本轮内容有截断。':failed?'原生会话未完成本轮回复。':null});
    if(completed||failed)delete state.pending;
   }
  }
  store.saveNative(id,state);this.synced.set(id,Date.now());
 }
 async get(id:string):Promise<UwChatGptView>{
  const session=this.session(id);return this.lock(session.id,async()=>{
   let available=false,canCreateChat=false,capabilities=unavailableNativeCapabilities(),reason='',choices:Array<{id:string;title:string}>=[];
   try{
    capabilities=await this.options.native.capabilities(this.context(session.id));reason=capabilities.reason;
    if(capabilities.canRead){
     const bound=this.options.store.native(id);
     const locked=!!bound?.pending||this.options.store.list(id).some(r=>r.source==='native-desktop'&&r.nativeDelivery!=='not-sent');
     choices=bound?.threadId&&locked?[{id:bound.threadId,title:bound.title}]:await this.choices(session.id);
     await this.refresh(session.id);available=true;
     if(!this.options.store.native(id)?.threadId&&!this.options.store.native(id)?.pending)canCreateChat=!!(await this.options.ordinaryCreation?.capabilities(id))?.canCreateChat;
    }
   }catch{reason='原生 ChatGPT 连接暂不可用，正在等待主机恢复；草稿会保留。';}
   const reading={available,capabilities,canCreateChat,reason,choices};this.readers.set(id,reading);return this.present(id,reading);
  });
 }
 private present(id:string,{available,capabilities,canCreateChat=false,reason,choices}:ReadState):UwChatGptView{
   const session=this.session(id);
   const store=this.options.store,state=store.native(session.id),requests=store.list(session.id);
   if(available&&!state&&!reason)reason='选择主机上的已有 ChatGPT 会话，或为此 Session 新建 Work 讨论。';
   if(state?.pending?.phase==='sending')reason=state.threadId?'正在核对原生接收结果；不会自动重发。':state.mode==='chat'?'普通 Chat 创建结果待核对；不会重复创建或发送。':'正在自动核对 Work 正式会话与回复；不会重复创建或发送。';
   if(state?.recovery)reason='正在分页核对所选原生会话，不会重复发送。';else if(state?.recoveryError)reason=state.recoveryError;
   return {sessionId:session.id,requests,conversation:store.conversation(session.id),context:requests.at(-1)?.context??null,
    connection:{configured:available&&!!state&&(state.threadId?capabilities.canSend:state.selection.kind==='new-chat'?canCreateChat:capabilities.canCreateWork)&&!state.busy&&!state.pending,source:'native-desktop',account:null,model:'native',reasoningEffort:'',verifiedAt:null,reason},
    native:{available,canRecover:!!state?.pending&&!state.threadId&&state.pending.phase==='sending',reason,choices,threadId:state?.threadId??null,title:state?.title??'',mode:state?.mode??null,canCreateChat:available&&canCreateChat,canCreateWork:available&&capabilities.canCreateWork,history:state?.history??[],hasMore:(state?.hasMore??false)||!!state?.catchupCursor,busy:state?.busy??false}};
 }
 async send(id:string,input:UwChatGptInput):Promise<UwChatGptRequest>{
  const session=this.session(id);return this.lock(session.id,async()=>{
   const {store,native,source}=this.options,old=store.find(session.id,input.requestId);
   if(old){if(old.text!==input.text)throw fail('此请求编号已经用于另一条消息。');return old;}
   if(this.closed)throw fail('主机正在重启。',503);
   const capabilities=await native.capabilities(this.context(session.id),true);
   if(!capabilities.canRead||!capabilities.canSend)throw fail(capabilities.reason||'主机尚未提供原生发送接口。',503);
   await this.refresh(session.id,true);let state=store.native(session.id);
   if(!state)throw fail('请先选择此 Session 对应的原生会话。');
   if(state.busy||state.pending)throw fail('原生会话仍在回复或核对接收结果，请等待完成。');
   if(!state.threadId){
    if(state.selection.kind==='new-chat'){const eligible=await this.options.ordinaryCreation?.capabilities(session.id);if(!eligible?.canCreateChat)throw fail(eligible?.reason||'普通 Chat 连接尚未验证。',503);}
    else if(!capabilities.canCreateWork)throw fail(capabilities.reason||'主机尚未提供新建 Work 接口。',503);
   }
   const contextThread=this.context(session.id);
   const request=store.prepareNative(session.id,input,state);
   state=store.native(session.id)!;
   let dispatched=false,accepted=false;
   try{
    let priorCursor=state.mainCursor;
    if(!priorCursor&&state.mainHashes.length&&source.read){
     const previous=await source.read(session.id);
     if(previous){if(previous.sessionId!==session.id)throw Error('主会话来源不匹配。');priorCursor=acknowledgedMainCursor(previous,state.mainHashes);}
    }
    const main=await source.sync(session.id);if(main.sessionId!==session.id)throw Error('主会话来源不匹配。');
    const memoryRenderer=await this.options.memory?.context(main,input.text);
    const prepared=nativePrompt(main,state.mainHashes,input.requestId,input.text,store.memory(session.id,'main'),priorCursor,'sourced-v1',memoryRenderer);
    state.pending={requestId:input.requestId,phase:'sending',mainHashes:prepared.hashes,mainCursor:prepared.cursor};store.saveNative(session.id,state);
    store.ensureConversation(session.id,session.title);
    store.update(session.id,request.id,{status:'running',nativeDelivery:'unknown',contextMode:prepared.incremental?'incremental':'rebuilt',context:{complete:!prepared.partial,note:prepared.partial?'长记录使用本地压缩摘录及近期对话，省略部分细节；附件正文未包含。':main.note,revision:main.revision,messageCount:main.messages.length,includedMessageCount:prepared.includedCount,changedMessageCount:prepared.changedCount,observedAt:main.observedAt}});
    dispatched=true;
    if(state.threadId){await native.call(contextThread,'send_message_to_thread',{threadId:state.threadId,prompt:prepared.prompt});accepted=true;}
    else if(state.selection.kind==='new-chat'){
     this.catalog=null;
     const result=await this.options.ordinaryCreation!.create({sessionId:session.id,requestId:input.requestId,prompt:prepared.prompt,signal:AbortSignal.timeout(30000)});
     if(result.phase==='not-sent')throw Object.assign(Error(result.reason),{delivery:'not-sent'});
     if(result.phase==='pending'){store.update(session.id,request.id,{error:'普通 Chat 创建结果待核对；不会自动重复发送。'});this.options.onChange?.(id);return store.get(session.id,request.id)!;}
     state=store.native(session.id)!;accepted=true;
    }
    else{
     this.catalog=null;
     const created=await native.call(contextThread,'create_thread',{title:`${session.title} · UW 讨论`.slice(0,200),prompt:prepared.prompt,target:{type:'chatgptWorkCloud'}}) as {threadId?:string;clientThreadId?:string;kind?:string}|null;
     if(created?.kind&&created.kind!=='chatgpt')throw Error('原生 Work 返回的会话类型不匹配。');
     if(typeof created?.threadId==='string'&&created.threadId){state.threadId=created.threadId;}
     else if(created?.kind==='chatgpt'&&typeof created.clientThreadId==='string'&&created.clientThreadId){
      accepted=true;
      state.pending.clientThreadId=created.clientThreadId;store.saveNative(session.id,state);
      store.update(session.id,request.id,{error:'原生正在创建会话，正在自动同步正式会话与回复。'});
      await this.refresh(session.id,true);this.options.onChange?.(id);return store.get(session.id,request.id)!;
     }else throw Error('原生 Work 会话编号未确认。');
     accepted=true;
    }
    store.update(session.id,request.id,{nativeDelivery:'accepted'});if(state.pending)state.pending.phase='accepted';state.mainHashes=prepared.hashes;state.mainCursor=prepared.cursor;store.saveNative(session.id,state);
    await this.refresh(session.id,true);
   }catch(error){
    state=store.native(session.id)!;
    const provenNotSent=!accepted&&error instanceof Error&&'delivery' in error&&error.delivery==='not-sent';
    if(!dispatched||provenNotSent){delete state.pending;store.saveNative(session.id,state);store.update(session.id,request.id,{status:'failed',nativeDelivery:'not-sent',error:'发送前连接或上下文读取失败，本条消息未发送，可重新发送。'});}
    else{store.update(session.id,request.id,{error:accepted&&state.threadId?'原生已接收，正在恢复回复同步。':'原生接收结果尚待核对；不会自动重发。'});}
   }
   this.options.onChange?.(id);return store.get(session.id,request.id)!;
  }).finally(()=>{if(this.options.store.native(id)?.pending)this.schedule(id,0);});
 }
 async stop(_id:string,_requestId:string):Promise<UwChatGptRequest>{throw fail('原生 ChatGPT 尚未提供停止接口；回复仍在原生会话中继续。');}
 async close(){this.closed=true;for(const timer of this.timers.values())clearTimeout(timer);this.timers.clear();await Promise.allSettled([...this.locks.values()]);}
}
