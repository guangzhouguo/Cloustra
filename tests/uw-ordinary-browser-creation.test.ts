import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store.js';
import {UwOrdinaryChatCreationService} from '../src/server/uw-chatgpt/ordinary-creation.js';
import {UwNativeChatService} from '../src/server/uw-chatgpt/native-service.js';
import {nativePrompt} from '../src/server/uw-chatgpt/native-history.js';
import type {NativeChatPort} from '../src/server/uw-chatgpt/native-gateway.js';
const cleanup:Array<()=>void|Promise<void>>=[];afterEach(async()=>{for(const f of cleanup.splice(0))await f();});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'uw-ordinary-')),filename=join(dir,'uw.sqlite'),id:string=randomUUID(),other:string=randomUUID(),created:string=randomUUID(),threads=new Map<string,any>();let store=new UwChatGptStore(filename),generation=randomUUID(),web=true,visible=true,lostId=false,complete:boolean|undefined=false,crash=false;
 const prompts:string[]=[],tools:string[]=[];let hold:undefined|(()=>Promise<void>);
 const main=(sessionId:string)=>({sessionId,complete:true,note:'',revision:'r',observedAt:'now',messages:[{id:'main-1',role:'user' as const,text:'只读主会话资料',timestamp:''}]});
 const native:NativeChatPort={capabilities:async()=>({canRead:true,canSend:true,canCreateWork:false,reason:''}),call:async(_context,tool,args:any)=>{
  tools.push(tool);
  if(tool==='read_thread'){const value=threads.get(args.threadId);if(!value)throw Error('not accessible');return structuredClone(value);}
  if(tool==='list_threads')return {threads:[...threads.keys()].map(key=>({id:key,kind:'chatgpt',title:'相同标题'})),pinnedThreads:[],...(complete===undefined?{}:{hasMore:complete})};
  if(tool==='send_message_to_thread'){const value=threads.get(args.threadId);value.turns.unshift(turn(args.prompt));return {threadId:args.threadId};}
  throw Error('Work and inference API are forbidden');
 }};
 function turn(text:string){return {id:randomUUID(),status:'completed',startedAt:Date.now()/1000,items:[{type:'userMessage',text},{type:'agentMessage',text:'普通 Chat 回答'}]};}
 const creator={dispatchNewChat:async(input:any)=>{await input.beforeDispatch();if(hold)await hold();prompts.push(input.prompt);threads.set(created,{thread:{id:created,kind:'chatgpt',title:'普通 Chat'},page:{hasMore:false,nextCursor:null},turns:visible?[turn(input.prompt)]:[]});if(crash)throw Error('ack lost');return {phase:'unconfirmed' as const,...(lostId?{}:{threadId:created})};},assertPrivateThread:async(threadId:string,prompt:string)=>web&&threads.get(threadId)?.turns.some((t:any)=>t.items.some((i:any)=>i.type==='userMessage'&&i.text===prompt))};
 const qualification={eligibility:async()=>({canCreateChat:web,generation:web?generation:null,reason:web?'':'请重新登录'}),nativeEligibility:async(_id:string,expected:string)=>web&&expected===generation},contextThread=(key:string)=>[id,other].includes(key)?'main-agent':null;
 const ordinary=(database=store)=>new UwOrdinaryChatCreationService({store:database,creator,qualification,native,contextThread});
 const prepare=(sessionId=id,text='<send_user_message_question_reply>\n保留完整 XML\n</send_user_message_question_reply>')=>{
  const requestId=randomUUID(),state:any={selection:{kind:'new-chat'},threadId:null,title:'普通讨论',mode:'chat',history:[],cursor:null,hasMore:false,busy:false,mainHashes:[]};
  store.saveNative(sessionId,state);store.prepareNative(sessionId,{requestId,text},state);return {sessionId,requestId,prompt:nativePrompt(main(sessionId),[],requestId,text).prompt,signal:new AbortController().signal};
 };
 cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 return {id,other,created,filename,threads,native,main,creator,qualification,contextThread,ordinary,prepare,prompts,tools,get store(){return store;},logout:()=>web=false,invisible:()=>visible=false,loseId:()=>lostId=true,catalog:(value:boolean|undefined)=>complete=value,crash:()=>crash=true,hold:(f:()=>Promise<void>)=>hold=f,restart:()=>{store.close();store=new UwChatGptStore(filename);generation=randomUUID();},turn};
}
it('binds only the exact complete native user receipt and preserves XML and source boundaries',async()=>{
 const f=fixture(),input=f.prepare();f.invisible();expect((await f.ordinary().create(input)).phase).toBe('pending');expect(f.store.native(f.id)?.threadId).toBeNull();
 f.threads.get(f.created).turns=[f.turn(input.prompt.slice(0,40))];expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('pending');
 f.threads.get(f.created).turns=[f.turn(input.prompt)];expect(await f.ordinary().reconcile(f.id,input.requestId)).toEqual({phase:'confirmed',threadId:f.created});
 await f.ordinary().create(input);expect(f.prompts).toEqual([input.prompt]);expect(input.prompt).toContain('<send_user_message_question_reply>\n保留完整 XML\n</send_user_message_question_reply>');expect(input.prompt).toContain('只读主会话资料');expect(f.tools).not.toContain('create_thread');
 await expect(f.ordinary().create({...input,prompt:input.prompt+'changed'})).rejects.toThrow();
});
it('claims one shared connection atomically across two creators',async()=>{
 const f=fixture(),a=f.prepare(),b=f.prepare(f.other),secondStore=new UwChatGptStore(f.filename);cleanup.unshift(()=>secondStore.close());let entered!:()=>void,release!:()=>void;const ready=new Promise<void>(r=>entered=r),waiting=new Promise<void>(r=>release=r);
 f.hold(async()=>{entered();await waiting;});const first=f.ordinary().create(a);await ready;
 expect((await f.ordinary(secondStore).create(b)).phase).toBe('not-sent');expect(f.store.ordinaryCreation(f.id,a.requestId)?.phase).toBe('dispatching');release();await first;expect(f.prompts.length).toBe(1);
});
it('only reconciles after a crash and restart, and retains old-generation uncertainty',async()=>{
 const f=fixture(),input=f.prepare();f.crash();expect((await f.ordinary().create(input)).phase).toBe('pending');f.restart();
 expect((await f.ordinary().create(input)).phase).toBe('pending');expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('pending');expect(f.prompts.length).toBe(1);
});
it('does not bind through incomplete catalogs, multiple matches or assistant echoes',async()=>{
 const f=fixture(),input=f.prepare();f.loseId();f.catalog(undefined);expect((await f.ordinary().create(input)).phase).toBe('pending');
 const another=randomUUID(),copy=structuredClone(f.threads.get(f.created));copy.thread.id=another;f.threads.set(another,copy);f.catalog(false);expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('pending');
 f.threads.delete(another);f.threads.get(f.created).turns[0].items[0].type='agentMessage';expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('pending');
 f.threads.get(f.created).turns=[f.turn(input.prompt)];expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('confirmed');expect(f.prompts.length).toBe(1);
});
it('uses ordinary creation on first send, native continuation thereafter, including after web logout',async()=>{
 const f=fixture(),service=new UwNativeChatService({store:f.store,source:{sync:async id=>f.main(id)},native:f.native,session:id=>[f.id,f.other].includes(id)?{id,title:'测试',nativeThreadId:'main-agent'}:null,contextThread:f.contextThread,ordinaryCreation:f.ordinary(),refreshMs:0,pollMs:50});cleanup.unshift(()=>service.close());
 await service.select(f.id,{kind:'new-chat'});expect(f.prompts.length).toBe(0);expect((await service.get(f.id)).connection.configured).toBe(true);
 const first=await service.send(f.id,{requestId:randomUUID(),text:'普通聊天首条'});expect(first.reply).toBe('普通 Chat 回答');expect(f.store.native(f.id)?.mode).toBe('chat');
 f.logout();const second=await service.send(f.id,{requestId:randomUUID(),text:'第二条原生消息'});expect(second.reply).toBe('普通 Chat 回答');expect(f.prompts.length).toBe(1);expect(f.tools.filter(t=>t==='send_message_to_thread').length).toBe(1);expect(f.tools).not.toContain('create_thread');
});
it('rejects a cancelled durable request before claiming a dispatch',async()=>{
 const f=fixture(),input=f.prepare(),request=f.store.find(f.id,input.requestId)!;f.store.update(f.id,request.id,{status:'failed',nativeDelivery:'not-sent'});
 await expect(f.ordinary().create(input)).rejects.toMatchObject({status:409});expect(f.prompts.length).toBe(0);
});
it('stops before browser submission when native account proof changes after preparation',async()=>{
 const f=fixture(),input=f.prepare();f.qualification.nativeEligibility=async()=>false;
 expect((await f.ordinary().create(input)).phase).toBe('pending');expect(f.prompts.length).toBe(0);expect(f.store.native(f.id)?.threadId).toBeNull();
});
it('refuses conflicting pagination metadata and keeps cross-session thread ownership unique',async()=>{
 const f=fixture(),input=f.prepare();f.loseId();const call=f.native.call;
 f.native.call=async(context,tool,args)=>tool==='list_threads'?{threads:[{id:f.created,kind:'chatgpt'}],hasMore:true,page:{hasMore:false}}:call(context,tool,args);
 expect((await f.ordinary().create(input)).phase).toBe('pending');
 f.native.call=call;expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('confirmed');
 const other=f.prepare(f.other);expect((await f.ordinary().create(other)).phase).toBe('pending');expect(f.store.native(f.other)?.threadId).toBeNull();expect(f.store.native(f.id)?.threadId).toBe(f.created);
});
it('requires the full original receipt when manually recovering an ordinary Chat',async()=>{
 const f=fixture(),service=new UwNativeChatService({store:f.store,source:{sync:async id=>f.main(id)},native:f.native,session:id=>[f.id,f.other].includes(id)?{id,title:'测试',nativeThreadId:'main-agent'}:null,contextThread:f.contextThread,ordinaryCreation:f.ordinary(),refreshMs:0});cleanup.unshift(()=>service.close());
 await service.select(f.id,{kind:'new-chat'});f.invisible();const input={requestId:randomUUID(),text:'必须核对完整原文'};await service.send(f.id,input);
 const original=f.prompts[0];f.threads.get(f.created).turns=[f.turn(original.split('\n')[0]+'\n不是本次原文')];
 await expect(service.select(f.id,{kind:'existing',threadId:f.created})).rejects.toThrow();expect(f.store.native(f.id)?.threadId).toBeNull();
 f.threads.get(f.created).turns=[f.turn(original)];await service.select(f.id,{kind:'existing',threadId:f.created});expect(f.store.native(f.id)?.threadId).toBe(f.created);expect(f.store.ordinaryCreation(f.id,input.requestId)?.phase).toBe('confirmed');
});
it('rejects a first prompt beyond the complete native read limit before claiming or sending',async()=>{
 const f=fixture(),input=f.prepare(f.id,'x'.repeat(20001));
 expect((await f.ordinary().create(input)).phase).toBe('not-sent');
 expect(f.prompts).toEqual([]);expect(f.store.ordinaryCreation(f.id,input.requestId)).toBeNull();
 expect(f.store.find(f.id,input.requestId)?.text.length).toBe(20001);
});
it('confirms a complete user receipt despite a clipped assistant, but never a clipped user receipt',async()=>{
 const f=fixture(),input=f.prepare();f.invisible();expect((await f.ordinary().create(input)).phase).toBe('pending');
 const turn=f.turn(input.prompt);(turn.items[0] as any).truncated=true;f.threads.get(f.created).turns=[turn];
 expect((await f.ordinary().reconcile(f.id,input.requestId)).phase).toBe('pending');
 delete (turn.items[0] as any).truncated;(turn.items[1] as any).truncated=true;
 expect(await f.ordinary().reconcile(f.id,input.requestId)).toEqual({phase:'confirmed',threadId:f.created});
 expect(f.prompts.length).toBe(1);
});
