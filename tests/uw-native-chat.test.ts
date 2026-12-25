import {afterEach,it,expect,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
import {UwNativeChatService} from '../src/server/uw-chatgpt/native-service';
import {NativeChatGateway} from '../src/server/uw-chatgpt/native-gateway';
import {ChatGptDrafts} from '../src/client/uw-chatgpt-client';
import {layeredMemoryContext,memoryEntries} from '../src/server/session-memory-layers';
const clean:Array<()=>Promise<void>>=[];afterEach(async()=>{for(const f of clean.splice(0))await f();});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'native-chat-')),filename=join(dir,'chat.sqlite'),store=new UwChatGptStore(filename),id=randomUUID(),other=randomUUID(),native=randomUUID();
 const history:any={thread:{id:native,kind:'chatgpt',title:'已有讨论',status:{type:'idle'}},page:{hasMore:false,nextCursor:null},turns:[]};
 const call=vi.fn(async(_context:string,tool:string,args:any):Promise<any>=>{
  if(tool==='list_threads')return {threads:[{id:native,kind:'chatgpt',title:'已有讨论'}],pinnedThreads:[]};
  if(tool==='read_thread')return structuredClone(history);
  if(tool==='send_message_to_thread'){
   history.turns.unshift({id:randomUUID(),status:'completed',startedAt:Date.now()/1000,items:[{type:'userMessage',id:randomUUID(),content:[{type:'text',text:args.prompt}]},{type:'agentMessage',id:randomUUID(),text:'原生回答'}]});return {threadId:native};
  }
  if(tool==='create_thread'){history.turns.unshift({id:randomUUID(),status:'completed',items:[{type:'userMessage',content:[{type:'text',text:args.prompt}]},{type:'agentMessage',text:'Work 回答'}]});return {threadId:native};}
  throw Error('unexpected tool');
 });
 const source={sync:vi.fn(async(sessionId:string)=>({sessionId,complete:true,note:'',revision:'r1',observedAt:'now',messages:[{id:'m1',role:'user' as const,text:'主会话资料',timestamp:''}]}))};
 const capabilities=vi.fn(async()=>({canRead:true,canSend:true,canCreateWork:true,reason:''}));
 const options={store,source,session:(key:string)=>new Set<string>([id,other]).has(key)?{id:key,title:'测试',nativeThreadId:'main-codex'}:null,contextThread:()=> 'main-codex',native:{call,capabilities},refreshMs:0,pollMs:25};
 const service=new UwNativeChatService(options);
 clean.push(async()=>{await service.close();store.close();rmSync(dir,{recursive:true,force:true});});
 return {id,other,native,store,service,call,capabilities,history,source,options,filename};
}
it('rebuilds sourced memory after restart and sends corrected evidence through the native discussion path',async()=>{
 const f=fixture();let corrected=false;
 f.source.sync.mockImplementation(async sessionId=>({sessionId,complete:true,note:'',revision:corrected?'r2':'r1',observedAt:'now',messages:[
  {id:'constraint',role:'user' as const,text:'普通背景。'.repeat(900)+(corrected?'更正：仅限测试环境，禁止发布正式环境。':'本项目禁止自动部署。'),timestamp:''},
  ...Array.from({length:30},(_,i)=>({id:`row-${i}`,role:'user' as const,text:'普通进度记录',timestamp:''})),
 ]}));
 await f.service.select(f.id,{kind:'existing',threadId:f.native});await f.service.send(f.id,{requestId:randomUUID(),text:'本项目部署限制是什么？'});
 expect(f.call.mock.calls.find(c=>c[1]==='send_message_to_thread')?.[2].prompt).toContain('禁止自动部署');
 await f.service.close();corrected=true;const restarted=new UwNativeChatService(f.options);
 try{
  await restarted.send(f.id,{requestId:randomUUID(),text:'最新部署限制是什么？'});
  const prompt=f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread').at(-1)![2].prompt;
  expect(prompt).toContain('旧内容或旧引用已失效');expect(prompt).toContain('仅限测试环境');
  expect(prompt).not.toContain('本项目禁止自动部署');expect(prompt).toContain('"messageId":"constraint"');
 }finally{await restarted.close();}
});
it('assembles persisted layered memory for the native model without requiring a model-side reading tool',async()=>{
 const f=fixture();await f.service.close();
 f.source.sync.mockImplementation(async sessionId=>({sessionId,complete:true,note:'',revision:'1',observedAt:'now',messages:[
  {id:'constraint',role:'user' as const,text:'这个项目暂不发布公网。',timestamp:''},
 ]}));
 const service=new UwNativeChatService({...f.options,memory:{context:async(snapshot,query)=>{
  const memory=f.store.sourcedMemory.update(snapshot,{projectId:'project-a',binding:'codex:main'});
  return budget=>layeredMemoryContext(memoryEntries(memory),query,budget);
 }}});
 try{
  await service.select(f.id,{kind:'existing',threadId:f.native});
  await service.send(f.id,{requestId:randomUUID(),text:'当前界面有哪些按钮？'});
  const sent=f.call.mock.calls.find(c=>c[1]==='send_message_to_thread')![2].prompt;
  expect(sent).toContain('分层来源记忆');expect(sent).toContain('这个项目暂不发布公网');
  expect(f.store.sourcedMemory.read(f.id,'main')?.layers.constraints).toHaveLength(1);
 }finally{await service.close();}
});
it('does not offer Work creation just because native history is readable',async()=>{
 const f=fixture();f.capabilities.mockResolvedValue({canRead:true,canSend:true,canCreateWork:false,reason:'主机尚未提供新建 Work 接口。'});
 const view=await f.service.get(f.id);expect(view.native).toMatchObject({available:true,canCreateWork:false});
 await expect(f.service.select(f.id,{kind:'new-work'})).rejects.toThrow(/新建 Work/);
 expect(f.store.native(f.id)).toBeNull();expect(f.store.list(f.id)).toHaveLength(0);
 await f.service.select(f.id,{kind:'existing',threadId:f.native});expect((await f.service.get(f.id)).connection.configured).toBe(true);
});
it('rejects capability loss before a receipt or native send and can resume after capabilities recover',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});
 f.capabilities.mockResolvedValue({canRead:true,canSend:false,canCreateWork:false,reason:'当前只能读取原生历史。'});
 const input={requestId:randomUUID(),text:'保留这条草稿'};
 expect((await f.service.get(f.id)).connection.configured).toBe(false);
 await expect(f.service.send(f.id,input)).rejects.toThrow(/只能读取/);
 expect(f.store.list(f.id)).toHaveLength(0);expect(f.store.native(f.id)?.pending).toBeUndefined();expect(f.source.sync).not.toHaveBeenCalled();
 expect(f.call.mock.calls.some(c=>c[1]==='send_message_to_thread')).toBe(false);
 f.capabilities.mockResolvedValue({canRead:true,canSend:true,canCreateWork:true,reason:''});
 await f.service.send(f.id,input);expect(f.store.find(f.id,input.requestId)?.reply).toBe('原生回答');
});
it('still reconciles an unknown delivery through read-only tools when sending becomes unavailable',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>{const result=await normal(c,t,a);if(t==='send_message_to_thread')throw Error('ack lost');return result;});
 const input={requestId:randomUUID(),text:'核对已发消息'};await f.service.send(f.id,input);
 f.capabilities.mockResolvedValue({canRead:true,canSend:false,canCreateWork:false,reason:'当前只能读取原生历史。'});
 expect((await f.service.get(f.id)).requests.at(-1)?.status).toBe('completed');
 expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')).toHaveLength(1);
});
it('preserves the draft when capabilities disappear during context preparation, before the gateway dispatch',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});
 const gateway=new NativeChatGateway({nativeAppCapabilities:f.capabilities,nativeAppTool:async(c,t,a)=>({structuredContent:await f.call(c,t,a)})});
 const originalSync=f.source.sync.getMockImplementation()!;
 f.source.sync.mockImplementation(async id=>{f.capabilities.mockResolvedValue({canRead:true,canSend:false,canCreateWork:false,reason:'发送接口不可用。'});return originalSync(id);});
 const service=new UwNativeChatService({...f.options,native:gateway});
 try{
  const drafts=new ChatGptDrafts();drafts.edit(f.id,'不要丢掉这条问题');const attempt=drafts.begin(f.id,randomUUID());
  const receipt=await service.send(f.id,attempt);drafts.accept(attempt,receipt);
  expect(receipt).toMatchObject({status:'failed',nativeDelivery:'not-sent'});
  expect(f.call.mock.calls.some(c=>c[1]==='send_message_to_thread')).toBe(false);
  expect(f.store.native(f.id)?.pending).toBeUndefined();expect(drafts.get(f.id).text).toBe(attempt.text);
  expect(drafts.begin(f.id,'new-attempt').requestId).toBe('new-attempt');
 }finally{await service.close();}
});
it('lists native choices without API configuration or creating conversations, then reuses a selected native chat',async()=>{
 const f=fixture();const before=await f.service.get(f.id);
 expect(before.native?.choices).toEqual([{id:f.native,title:'已有讨论'}]);expect(before.connection.configured).toBe(false);expect(f.store.conversation(f.id)).toBeNull();
 await f.service.select(f.id,{kind:'existing',threadId:f.native});
 const input={requestId:randomUUID(),text:'你好，你是谁'};await f.service.send(f.id,input);
 await expect.poll(async()=>{await f.service.get(f.id);return f.store.find(f.id,input.requestId)?.reply;}).toBe('原生回答');
 expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')).toHaveLength(1);
 expect(f.call.mock.calls.find(c=>c[1]==='send_message_to_thread')?.[2].prompt).toContain('主会话资料');
 await f.service.send(f.id,input);expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')).toHaveLength(1);
 await f.service.send(f.id,{requestId:randomUUID(),text:'第二句'});
 await expect.poll(()=>f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread').length).toBe(2);
 expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')[1][2].prompt).not.toContain('主会话资料');
 expect(f.call.mock.calls.every(c=>!['turn/start','thread/start'].includes(c[1]))).toBe(true);
});
it('rejects main executor IDs, duplicate bindings and forged session IDs',async()=>{
 const f=fixture();await expect(f.service.select(f.id,{kind:'existing',threadId:'main-codex'})).rejects.toThrow();
 await f.service.select(f.id,{kind:'existing',threadId:f.native});
 await expect(f.service.select(f.other,{kind:'existing',threadId:f.native})).rejects.toThrow();
 await expect(f.service.send(randomUUID(),{requestId:randomUUID(),text:'x'})).rejects.toThrow();
});
it('creates Work only after explicit selection and first send; never relabels it Chat',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});
 expect(f.call.mock.calls.some(c=>c[1]==='create_thread')).toBe(false);
 const input={requestId:randomUUID(),text:'讨论'};await f.service.send(f.id,input);
 await expect.poll(async()=>{await f.service.get(f.id);return f.store.find(f.id,input.requestId)?.reply;}).toBe('Work 回答');
 expect(f.call.mock.calls.find(c=>c[1]==='create_thread')?.[2].target).toEqual({type:'chatgptWorkCloud'});
 expect((await f.service.get(f.id)).native?.mode).toBe('work');
});
it('reconciles a lost acknowledgement through the exact native user marker without replaying or using an unrelated reply',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});
 const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>{const result=await normal(c,t,a);if(t==='send_message_to_thread')throw Error('ack lost');return result;});
 const input={requestId:randomUUID(),text:'不要重发'};await f.service.send(f.id,input);
 await expect.poll(async()=>{await f.service.get(f.id);return f.store.find(f.id,input.requestId)?.status;}).toBe('completed');
 expect(f.store.find(f.id,input.requestId)?.reply).toBe('原生回答');expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')).toHaveLength(1);
});
it('does not send into a busy native conversation or change a binding after sending',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});f.history.thread.status.type='active';
 await expect(f.service.send(f.id,{requestId:randomUUID(),text:'x'})).rejects.toThrow(/回复/);
 expect(f.call.mock.calls.some(c=>c[1]==='send_message_to_thread')).toBe(false);
 f.history.thread.status.type='idle';await f.service.send(f.id,{requestId:randomUUID(),text:'x'});
 await expect(f.service.select(f.id,{kind:'new-work'})).rejects.toThrow();
});

it('keeps unknown native deliveries durable across restart and blocks another send without replay',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});
 const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>{if(t==='send_message_to_thread')throw Error('unknown');return normal(c,t,a);});
 const input={requestId:randomUUID(),text:'不确定是否送达'};await f.service.send(f.id,input);await f.service.close();
 const secondStore=new UwChatGptStore(f.filename),second=new UwNativeChatService({...f.options,store:secondStore});
 try{
  expect((await second.get(f.id)).requests.at(-1)?.status).toBe('running');
  await second.send(f.id,input);
  await expect(second.send(f.id,{requestId:randomUUID(),text:'next'})).rejects.toThrow(/核对/);
  expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')).toHaveLength(1);
  f.history.turns=[{id:'unrelated',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:'other'}]},{type:'agentMessage',text:'unrelated reply'}]}];
  expect((await second.get(f.id)).requests.at(-1)?.reply).toBe('');
 }finally{await second.close();secondStore.close();}
});
it('imports older native pages and keeps truncation visible without adding them to the main source',async()=>{
 const f=fixture();f.history.page={hasMore:true,nextCursor:'older'};f.history.turns=[{id:'new',startedAt:2,status:'completed',items:[{type:'agentMessage',text:'clipped',truncated:true}]}];
 const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>t==='read_thread'&&a.cursor?{...f.history,page:{hasMore:false,nextCursor:null},turns:[{id:'old',startedAt:1,status:'completed',items:[{type:'agentMessage',text:'old text'}]}]}:normal(c,t,a));
 await f.service.select(f.id,{kind:'existing',threadId:f.native});
 const view=await f.service.get(f.id);expect(view.native?.history.map(t=>t.id)).toEqual(['old','new']);expect(view.native?.history[1].truncated).toBe(true);expect(view.native?.hasMore).toBe(false);expect(f.source.sync).not.toHaveBeenCalled();
});

it('allows an explicit new attempt after proven not-sent and does not lock the discussion forever',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>{if(t==='send_message_to_thread')throw Object.assign(Error('offline before write'),{delivery:'not-sent'});return normal(c,t,a);});
 const input={requestId:randomUUID(),text:'再试一次'};await f.service.send(f.id,input);
 expect(f.store.find(f.id,input.requestId)?.status).toBe('failed');expect(f.store.native(f.id)?.pending).toBeUndefined();
 f.call.mockImplementation(normal);await f.service.send(f.id,{requestId:randomUUID(),text:'新的尝试'});
 expect(f.store.list(f.id).at(-1)?.reply).toBe('原生回答');
});
it('catches up an offline gap beyond the newest page and resolves a pending receipt inside it',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});
 const normal=f.call.getMockImplementation()!;
 let gap=false,prompt='';f.call.mockImplementation(async(c,t,a)=>{
  if(t==='send_message_to_thread'){prompt=a.prompt;gap=true;throw Error('unknown');}
  if(t==='read_thread'&&gap)return {...f.history,page:a.cursor?{hasMore:false,nextCursor:null}:{hasMore:true,nextCursor:'gap'},turns:a.cursor?[{id:'receipt-turn',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:prompt}]},{type:'agentMessage',text:'gap reply'}]}]:[{id:'latest',status:'completed',items:[{type:'agentMessage',text:'other'}]}]};
  return normal(c,t,a);
 });
 f.store.saveNative(f.id,{...f.store.native(f.id)!,history:[{id:'old',text:'old',reply:'old',status:'completed',startedAt:1,truncated:false}]});
 const input={requestId:randomUUID(),text:'gap'};await f.service.send(f.id,input);
 await expect.poll(async()=>{await f.service.get(f.id);return f.store.find(f.id,input.requestId)?.reply;}).toBe('gap reply');
});

it('recovers a Work creation acknowledgement only by matching the pending message in the chosen native conversation',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>{const result=await normal(c,t,a);if(t==='create_thread')throw Error('lost ID');return result;});
 const input={requestId:randomUUID(),text:'Work 首次消息'};await f.service.send(f.id,input);
 expect((await f.service.get(f.id)).native?.canRecover).toBe(true);
 await f.service.select(f.id,{kind:'existing',threadId:f.native});
 expect((await f.service.get(f.id)).requests.at(-1)?.reply).toBe('Work 回答');
 expect(f.call.mock.calls.filter(c=>c[1]==='create_thread')).toHaveLength(1);
 expect(f.call.mock.calls.some(c=>c[1]==='send_message_to_thread')).toBe(false);
});

it('reuses only a validated main-summary and does not resend it for the next question',async()=>{
 const f=fixture();const {createHash}=await import('node:crypto');const main=await f.source.sync(f.id);
 f.store.saveMemory(f.id,'main',{version:1,covered:1,hash:createHash('sha256').update(JSON.stringify(main.messages.map(m=>({role:'user',content:`主会话引用：${JSON.stringify(m)}`})))).digest('hex'),summary:'有效的历史摘要',updatedAt:'now'});
 await f.service.select(f.id,{kind:'existing',threadId:f.native});await f.service.send(f.id,{requestId:randomUUID(),text:'first'});
 expect(f.call.mock.calls.find(c=>c[1]==='send_message_to_thread')?.[2].prompt).toContain('有效的历史摘要');
 expect(f.store.list(f.id).at(-1)?.context?.includedMessageCount).toBe(1);
 await f.service.send(f.id,{requestId:randomUUID(),text:'second'});
 expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')[1][2].prompt).not.toContain('有效的历史摘要');
});
it('keeps all native choices selectable before the first send locks the binding',async()=>{
 const f=fixture(),second=randomUUID(),normal=f.call.getMockImplementation()!;
 f.capabilities.mockResolvedValue({canRead:true,canSend:true,canCreateWork:false,reason:''});
 f.call.mockImplementation(async(c,t,a)=>t==='list_threads'?{threads:[{id:f.native,kind:'chatgpt',title:'A'},{id:second,kind:'chatgpt',title:'B'}]}:t==='read_thread'?{...f.history,thread:{...f.history.thread,id:a.threadId}}:normal(c,t,a));
 await f.service.select(f.id,{kind:'existing',threadId:f.native});
 expect((await f.service.get(f.id)).native?.choices.map(c=>c.id)).toEqual([f.native,second]);
 await f.service.select(f.id,{kind:'existing',threadId:second});expect(f.store.native(f.id)?.threadId).toBe(second);
});
it.each(['preparing','dispatching'] as const)('preserves the question when a fast watch sees %s before a proven-unsent failure',async stage=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let entered=false;
 if(stage==='preparing')f.source.sync.mockImplementation(async()=>{entered=true;await gate;throw Error('source unavailable');});
 else{const normal=f.call.getMockImplementation()!;f.call.mockImplementation(async(c,t,a)=>{if(t==='send_message_to_thread'){entered=true;await gate;throw Object.assign(Error('unavailable before handoff'),{delivery:'not-sent'});}return normal(c,t,a);});}
 const drafts=new ChatGptDrafts();drafts.edit(f.id,'preserve this question');const attempt=drafts.begin(f.id,randomUUID());
 const sending=f.service.send(f.id,attempt);
 try{
  await expect.poll(()=>entered).toBe(true);const interim=await f.service.watch(f.id);drafts.reconcile(interim);
  expect(interim.requests.at(-1)?.nativeDelivery).toBe(stage==='preparing'?'not-sent':'unknown');
  expect(drafts.get(f.id)).toMatchObject({text:attempt.text,pending:true,attempt});
 }finally{release();}
 drafts.accept(attempt,await sending);expect(drafts.get(f.id)).toMatchObject({text:attempt.text,pending:false,attempt:null});
 expect(f.store.native(f.id)?.mainCursor).toBeUndefined();
});
it('refreshes a cached running turn even when it is now on an older native page',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});const normal=f.call.getMockImplementation()!;
 let stage=0,prompt='';f.call.mockImplementation(async(c,t,a)=>{
  if(t==='send_message_to_thread'){stage=1;prompt=a.prompt;return {};}
  if(t==='read_thread'&&stage){
   const target={id:'target',status:stage===1?'running':'completed',items:[{type:'userMessage',content:[{type:'text',text:prompt}]},{type:'agentMessage',text:stage===1?'partial':'final reply'}]};
   return {...f.history,page:stage===1||a.cursor?{hasMore:false,nextCursor:null}:{hasMore:true,nextCursor:'older'},turns:stage===1||a.cursor?[target]:[{id:'head',status:'completed',items:[]}]};
  }
  return normal(c,t,a);
 });
 const input={requestId:randomUUID(),text:'work'};await f.service.send(f.id,input);expect(f.store.find(f.id,input.requestId)?.status).toBe('running');
 stage=2;f.store.saveNative(f.id,{...f.store.native(f.id)!,history:[...f.store.native(f.id)!.history,{id:'head',text:'',reply:'',status:'completed',startedAt:3,truncated:false}],hasMore:true,cursor:'older'});await f.service.get(f.id);
 expect(f.store.find(f.id,input.requestId)?.reply).toBe('final reply');
});

it('does not classify a failed reply read as a failed send after the write was accepted',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});const normal=f.call.getMockImplementation()!;let sent=false;
 f.call.mockImplementation(async(c,t,a)=>{if(t==='read_thread'&&sent)throw Object.assign(Error('read disconnected'),{delivery:'not-sent'});const result=await normal(c,t,a);if(t==='send_message_to_thread')sent=true;return result;});
 const input={requestId:randomUUID(),text:'accepted'};await f.service.send(f.id,input);
 expect(f.store.find(f.id,input.requestId)).toMatchObject({status:'running',nativeDelivery:'accepted'});
 expect(f.store.native(f.id)?.pending?.phase).toBe('accepted');
});

it('recovers a lost Work ID when its first message is beyond the newest native page',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});const normal=f.call.getMockImplementation()!;let created=false;
 f.call.mockImplementation(async(c,t,a)=>{if(t==='read_thread'&&created&&!a.cursor)return {...f.history,page:{hasMore:true,nextCursor:'older'},turns:[{id:'latest',status:'completed',items:[]}]};const value=await normal(c,t,a);if(t==='create_thread'){created=true;throw Error('lost ID');}return value;});
 await f.service.send(f.id,{requestId:randomUUID(),text:'first Work'});await f.service.select(f.id,{kind:'existing',threadId:f.native});
 expect((await f.service.get(f.id)).requests.at(-1)?.reply).toBe('Work 回答');
});
it('retires a proven-unsent orphan receipt after restarting instead of locking the Session',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});const receipt=f.store.create(f.id,{requestId:randomUUID(),text:'before persistence'},'native');f.store.update(f.id,receipt.id,{source:'native-desktop',nativeDelivery:'not-sent'});
 const second=new UwChatGptStore(f.filename);try{expect(second.get(f.id,receipt.id)?.status).toBe('failed');}finally{second.close();}
});

it('resolves a deferred Work client ID to its server ID and imports the actual reply without another write',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});const normal=f.call.getMockImplementation()!;let visible=false;
 f.call.mockImplementation(async(c,t,a)=>{
  if(t==='list_threads')return {threads:visible?[{id:f.native,kind:'chatgpt',title:'原生自动命名',updatedAt:Date.now()/1000}]:[],pinnedThreads:[]};
  if(t==='create_thread'){await normal(c,t,a);return {kind:'chatgpt',clientThreadId:'temporary-work-id'};}
  return normal(c,t,a);
 });
 const input={requestId:randomUUID(),text:'你好'};await f.service.send(f.id,input);
 expect(f.store.native(f.id)?.pending?.clientThreadId).toBe('temporary-work-id');
 expect(f.store.native(f.id)?.threadId).toBeNull();
 visible=true;
 // A restart must retain the unresolved creation and reconcile it, never repeat it.
 const secondStore=new UwChatGptStore(f.filename),second=new UwNativeChatService({...f.options,store:secondStore});
 try{
  const view=await second.get(f.id);
  expect(view.native?.threadId).toBe(f.native);expect(view.native?.mode).toBe('work');
  expect(view.requests.at(-1)).toMatchObject({status:'completed',nativeDelivery:'accepted',reply:'Work 回答'});
  expect(view.connection.configured).toBe(true);expect(secondStore.native(f.id)?.pending).toBeUndefined();
  await second.send(f.id,input);
  expect(f.call.mock.calls.filter(c=>c[1]==='create_thread')).toHaveLength(1);
  expect(f.call.mock.calls.some(c=>c[1]==='send_message_to_thread'||c[1]==='read_thread'&&c[2].threadId==='temporary-work-id')).toBe(false);
 }finally{await second.close();secondStore.close();}
});
it('automatically repairs legacy missing creation IDs only with an exact request marker, not the title or another answer',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});const normal=f.call.getMockImplementation()!;let created=false,matching=false;
 f.call.mockImplementation(async(c,t,a)=>{
  if(t==='create_thread'){created=true;await normal(c,t,a);return {};}
  if(t==='list_threads')return {threads:created?[{id:f.native,kind:'chatgpt',title:'测试 · UW 讨论',updatedAt:Date.now()/1000}]:[]};
  if(t==='read_thread'&&!matching)return {...f.history,turns:[{id:'unrelated',status:'completed',items:[{type:'userMessage',content:[{type:'text',text:'你好'}]},{type:'agentMessage',text:'别人的回答'}]}]};
  return normal(c,t,a);
 });
 await f.service.send(f.id,{requestId:randomUUID(),text:'你好'});
 expect(f.store.list(f.id).at(-1)?.error).not.toContain('原生已接收');
 expect((await f.service.get(f.id)).native?.threadId).toBeNull();
 matching=true;const view=await f.service.get(f.id);
 expect(view.native?.threadId).toBe(f.native);expect(view.requests.at(-1)?.reply).toBe('Work 回答');
 expect(f.call.mock.calls.filter(c=>c[1]==='create_thread')).toHaveLength(1);
});
it('continues automatic creation discovery past a failed candidate and older message pages',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});const normal=f.call.getMockImplementation()!,unreadable=randomUUID();
 f.call.mockImplementation(async(c,t,a)=>{
  if(t==='create_thread'){await normal(c,t,a);return {kind:'chatgpt',clientThreadId:'temporary-id'};}
  if(t==='list_threads')return {threads:[unreadable,f.native].map(id=>({id,kind:'chatgpt',title:'native',updatedAt:Date.now()/1000}))};
  if(t==='read_thread'&&a.threadId===unreadable)throw Error('unreadable');
  if(t==='read_thread'&&!a.cursor)return {...f.history,turns:[{id:'latest',status:'completed',items:[]}],page:{hasMore:true,nextCursor:'older'}};
  return normal(c,t,a);
 });
 await f.service.send(f.id,{requestId:randomUUID(),text:'first'});
 for(let i=0;i<3&&!f.store.native(f.id)?.threadId;i++)await f.service.get(f.id);
 expect(f.store.native(f.id)?.threadId).toBe(f.native);
 expect(f.store.list(f.id).at(-1)?.reply).toBe('Work 回答');
});
it('never treats a failed discovery read as an unsent message after receiving a temporary creation ID',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'new-work'});const normal=f.call.getMockImplementation()!;let created=false;
 f.call.mockImplementation(async(c,t,a)=>{
  if(t==='create_thread'){created=true;return {kind:'chatgpt',clientThreadId:'temporary-id'};}
  if(t==='list_threads'&&created)throw Object.assign(Error('read failed before dispatch'),{delivery:'not-sent'});
  return normal(c,t,a);
 });
 await f.service.send(f.id,{requestId:randomUUID(),text:'first'});
 expect(f.store.list(f.id).at(-1)).toMatchObject({status:'running',nativeDelivery:'unknown'});
 expect(f.store.native(f.id)?.pending?.clientThreadId).toBe('temporary-id');
});

it('receives a later native reply without any phone GET and resumes that read after restart',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});const normal=f.call.getMockImplementation()!;
 f.call.mockImplementation(async(c,t,a)=>{const result=await normal(c,t,a);if(t==='send_message_to_thread'){f.history.turns[0].status='running';f.history.turns[0].items.pop();}return result;});
 const input={requestId:randomUUID(),text:'background reply'};await f.service.send(f.id,input);await f.service.close();
 const second=new UwNativeChatService(f.options);
 try{
  f.history.turns[0].status='completed';f.history.turns[0].items.push({type:'agentMessage',text:'ARRIVED_WITHOUT_REFRESH'});
  await expect.poll(()=>f.store.find(f.id,input.requestId)?.reply,{timeout:1500}).toBe('ARRIVED_WITHOUT_REFRESH');
  expect(f.call.mock.calls.filter(c=>c[1]==='send_message_to_thread')).toHaveLength(1);
 }finally{await second.close();}
});

it('serves a cached watch response while native reads are slow instead of queuing phone requests',async()=>{
 const f=fixture();await f.service.select(f.id,{kind:'existing',threadId:f.native});await f.service.get(f.id);
 const normal=f.call.getMockImplementation()!;let release:()=>void=()=>{},started=false;
 const gate=new Promise<void>(r=>release=r);f.call.mockImplementation(async(c,t,a)=>{if(t==='read_thread'){started=true;await gate;}return normal(c,t,a);});
 try{
  const first=await f.service.watch(f.id);expect(first.native?.threadId).toBe(f.native);
  await expect.poll(()=>started).toBe(true);
  const next=await f.service.watch(f.id);expect(next.native?.threadId).toBe(f.native);
 }finally{release();}
});
