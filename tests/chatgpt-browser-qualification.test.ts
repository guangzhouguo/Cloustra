import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {ChatGptBrowserStore} from '../src/server/browser/chatgpt/store.js';
import {ChatGptQualificationService,ordinaryProbePrompt} from '../src/server/browser/chatgpt/qualification.js';
import type {NativeChatPort} from '../src/server/uw-chatgpt/native-gateway.js';
const cleanup:(()=>void)[]=[];afterEach(()=>{cleanup.splice(0).forEach(f=>f());});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'butler-chat-qualify-')),store=new ChatGptBrowserStore(join(directory,'state.sqlite')),sessionId=randomUUID(),threadId=randomUUID(),owner={kind:'local' as const};
 let creates=0,sends=0,workCalls=0,denied=false,web=true,echo=false,uncertain=false;
 const messages:string[]=[],webMessages=new Set<string>();
 const native:NativeChatPort={capabilities:async()=>({canRead:!denied,canSend:!denied,canCreateWork:false,reason:''}),call:async(_c,tool,args:any)=>{
  if(tool==='create_thread'){workCalls++;throw Error('forbidden');}
  if(tool==='send_message_to_thread'){sends++;messages.push(args.prompt);webMessages.add(args.prompt);if(uncertain)throw Error('ack lost');return {threadId};}
  if(tool==='read_thread'){if(denied)throw Error('other account');return {thread:{id:args.threadId,kind:'chatgpt'},page:{hasMore:false,nextCursor:null},turns:messages.map((text,index)=>({id:String(index),status:'completed',items:[{type:echo?'agentMessage':'userMessage',text},{type:'agentMessage',text:'验证回复'}]}))};}
  throw Error('unexpected read/search');
 }};
 const creator={dispatchNewChat:async(input:any)=>{await input.beforeDispatch();creates++;messages.push(input.prompt);webMessages.add(input.prompt);return {phase:'unconfirmed' as const,threadId};},assertPrivateThread:async(id:string,marker:string,_reply?:string)=>web&&id===threadId&&webMessages.has(marker)};
 const service=new ChatGptQualificationService({store,creator,native,contextThread:(id:string)=>id===sessionId?'main-agent':null});
 cleanup.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
 return {store,service,sessionId,threadId,owner,creator,messages,counts:()=>({creates,sends,workCalls}),deny:()=>denied=true,logout:()=>web=false,echo:()=>echo=true,uncertain:()=>uncertain=true};
}
it('requires both explicit probe steps; polling, duplicates and restart never send',async()=>{
 const f=fixture(),id=randomUUID();expect((await f.service.eligibility(f.sessionId)).canCreateChat).toBe(false);
 const first=await f.service.start(f.owner,f.sessionId,id);expect(first.probe).toMatchObject({id,phase:'awaiting-continue'});expect(first.canCreateChat).toBe(false);
 await f.service.start(f.owner,f.sessionId,id);expect(f.counts()).toEqual({creates:1,sends:0,workCalls:0});
 const req=randomUUID();const verified=await f.service.continue(f.owner,f.sessionId,id,req);expect(verified.canCreateChat).toBe(true);
 await f.service.continue(f.owner,f.sessionId,id,req);expect((await f.service.eligibility(f.sessionId)).canCreateChat).toBe(true);expect(f.counts()).toEqual({creates:1,sends:1,workCalls:0});
 expect(f.messages).toEqual([ordinaryProbePrompt(id,'create'),ordinaryProbePrompt(id,'continue')]);
 f.store.rotateGeneration();expect((await f.service.eligibility(f.sessionId)).canCreateChat).toBe(false);expect(f.counts()).toEqual({creates:1,sends:1,workCalls:0});
});
it('rejects another device, forged App session, native account mismatch and assistant echoes',async()=>{
 const f=fixture(),id=randomUUID();await expect(f.service.start(f.owner,randomUUID(),id)).rejects.toThrow();
 f.echo();expect((await f.service.start(f.owner,f.sessionId,id)).canCreateChat).toBe(false);
 await expect(f.service.continue({kind:'paired',computerId:randomUUID(),sessionId:randomUUID(),origin:'https://other.test'},f.sessionId,id,randomUUID())).rejects.toThrow();expect(f.counts().sends).toBe(0);
 f.deny();expect((await f.service.eligibility(f.sessionId)).canCreateChat).toBe(false);
});
it('persists uncertain native continuation before dispatch and only reconciles it',async()=>{
 const f=fixture(),id=randomUUID(),requestId=randomUUID();await f.service.start(f.owner,f.sessionId,id);f.uncertain();
 await f.service.continue(f.owner,f.sessionId,id,requestId);await f.service.continue(f.owner,f.sessionId,id,requestId);expect(f.counts().sends).toBe(1);
 expect(f.store.getProbe(id)?.continueRequestId).toBe(requestId);
 f.logout();expect((await f.service.eligibility(f.sessionId)).canCreateChat).toBe(false);expect(f.counts().workCalls).toBe(0);
});
it('does not dispatch a second probe when creation outcome lacks a formal ID',async()=>{
 const f=fixture(),id=randomUUID();let clicks=0;
 f.creator.dispatchNewChat=async(input:any)=>{await input.beforeDispatch();clicks++;return {phase:'unconfirmed'} as any;};
 expect((await f.service.start(f.owner,f.sessionId,id)).probe?.phase).toBe('unknown');
 await f.service.start(f.owner,f.sessionId,id);expect(clicks).toBe(1);expect(f.counts().sends).toBe(0);
});
it('does not let a slow status read erase a persisted continuation receipt',async()=>{
 const f=fixture(),id=randomUUID(),requestId=randomUUID();await f.service.start(f.owner,f.sessionId,id);
 const original=f.creator.assertPrivateThread;let release!:()=>void,entered!:()=>void,first=true;const waiting=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>entered=r);
 f.creator.assertPrivateThread=async(...args)=>{if(first){first=false;entered();await waiting;}return original(...args);};
 const reading=f.service.status(f.owner);await ready;await f.service.continue(f.owner,f.sessionId,id,requestId);release();await reading;
 expect(f.store.getProbe(id)?.continueRequestId).toBe(requestId);await f.service.continue(f.owner,f.sessionId,id,requestId);expect(f.counts().sends).toBe(1);
});
it('rechecks private native access without navigating a browser already owned by creation',async()=>{
 const f=fixture(),id=randomUUID();await f.service.start(f.owner,f.sessionId,id);await f.service.continue(f.owner,f.sessionId,id,randomUUID());
 f.creator.assertPrivateThread=async()=>{throw Error('browser lock already held');};
 expect(await f.service.nativeEligibility(f.sessionId,f.store.connection().generation)).toBe(true);
 f.deny();expect(await f.service.nativeEligibility(f.sessionId,f.store.connection().generation)).toBe(false);
});
