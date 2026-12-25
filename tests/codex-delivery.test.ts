import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexDeliveryStore, CodexDeliveryService } from '../src/server/codex-delivery.js';
import { CodexAsyncQuestions } from '../src/server/codex-async-questions.js';
import type { SessionDetail } from '../src/shared/types.js';
import type { CodexQueueAction } from '../src/shared/codex-interactions.js';

const thread = '01a0b831-0c89-7430-9ca1-c929a550d2b3';
const other = '01a12024-5c7c-7f71-acc6-6c3019bc917c';
const requestId = 'fe0a3b18-1476-4438-90d7-774689babdd2';
const imageOne = '11111111-1111-4111-8111-111111111111';
const imageTwo = '22222222-2222-4222-8222-222222222222';
const imageOther = '33333333-3333-4333-8333-333333333333';
const nativeImage = {type:'image',url:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==',detail:null};
const imageName = (id:string)=>id===imageOne?'one':id===imageTwo?'two':'other';
const cleanups: (() => void)[] = [];
afterEach(() => { for (const c of cleanups.splice(0)) c(); vi.useRealTimers(); });
function fixture(resolveImages?: (ids:string[])=>Promise<string[]>) {
  const root = mkdtempSync(join(tmpdir(), 'butler-delivery-'));
  const filename = join(root, 'deliveries.sqlite');
  const store = new CodexDeliveryStore(filename);
  cleanups.push(() => { store.close(); rmSync(root, {recursive:true,force:true}); });
  const remote = { ready:true, active:false, lostAdd:false, lostStart:false, failResume:false, paginated:false, consumedBeforeIndex:false, starts:0, adds:0,
    resumeParams: null as unknown,
    queue: [] as {id:string;clientUserMessageId:string;input?:{type:string;text?:string;text_elements?:unknown[];path?:string;url?:string;detail?:string|null}[]}[],
    items: [] as {turnId:string;item:{type:string;clientId?:string|null;content?:unknown[]}}[],
    status:'inProgress', lastThread:'', lastInput:'', lastInputs: [] as unknown[] };
  const bridge = {
    status: async () => ({state:remote.ready?'ready':'restart-required',canSend:remote.ready,reason:'fixture'} as const),
    request: async <T>(method:string, params:unknown):Promise<T> => {
      const p = params as {threadId:string;excludeTurns?:boolean;clientUserMessageId:string;queuedSubmissionId:string;input:NonNullable<(typeof remote.queue)[number]['input']>};
      remote.lastThread = p.threadId;
      if(method==='thread/resume') {
        remote.resumeParams=params;
        if(remote.failResume)throw new Error('Offline before submission');
        if(remote.paginated&&p.excludeTurns!==true)throw new Error('Full-history hydration is unsupported for paginated threads');
        return {thread:{id:p.threadId,status:{type:remote.active?'active':'idle'}}} as T;
      }
      if(method==='thread/read') return {thread:{id:p.threadId,status:{type:remote.active?'active':'idle'}}} as T;
      if(method==='thread/queue/add') {
        remote.adds++; remote.lastInput=p.input.find(x=>x.type==='text')?.text??'';remote.lastInputs=structuredClone(p.input);
        const item={id:'queue-1',clientUserMessageId:p.clientUserMessageId,input:structuredClone(p.input)};remote.queue.push(item);
        if(remote.consumedBeforeIndex){remote.queue=[];remote.active=true;}
        if(remote.lostAdd) throw new Error('Disconnected after remote accepted');
        return {queuedSubmission:item} as T;
      }
      if(method==='thread/queue/list') return {data:remote.queue,nextCursor:null} as T;
      if(method==='thread/queue/start') {
        const item=remote.queue.find(x=>x.id===p.queuedSubmissionId); if(!item)throw new Error('No queued item');
        remote.starts++; remote.queue=remote.queue.filter(x=>x!==item);remote.active=true;
        remote.items.push({turnId:'turn-original',item:{type:'userMessage',clientId:item.clientUserMessageId,content:structuredClone(item.input)}});
        if(remote.lostStart)throw new Error('Disconnected after remote started');
        return {turn:{id:'turn-original',status:'inProgress'}} as T;
      }
      if(method==='thread/turns/list')return {data:[],nextCursor:null} as T;
      if(method==='thread/items/list')return {data:remote.items,nextCursor:null} as T;
      throw new Error(`Unexpected ${method}`);
    },
  };
  const adapter = {read:async(id:string)=>({session:{id,archived:false}}),readTurn:async(id:string,turnId:string)=>({status:id===thread&&turnId==='turn-original'?remote.status:'unknown'})};
  const service = new CodexDeliveryService({store,bridge,adapter,resolveImages});
  return {root,filename,store,remote,service,bridge,adapter};
}
it('uses only the original native submission and pushed events for local messages',async()=>{
 const f=fixture(), rpc=vi.spyOn(f.bridge,'request');
 const onChange=vi.fn();
 const service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter,onChange});
 const sent=await service.sendLocal(thread,{requestId,text:'local'});
 onChange.mockClear();
 expect(sent.status).toBe('queued');
 await f.service.reconcile();
 service.observeLocalEvent({method:'item/started',params:{threadId:other,turnId:'wrong',item:{type:'userMessage',clientId:requestId}}});
 expect(f.store.get(requestId)?.turnId).toBeNull();
 expect(onChange).not.toHaveBeenCalled();
 service.observeLocalEvent({method:'item/started',params:{threadId:thread,turnId:'turn',item:{type:'userMessage',clientId:requestId}}});
 service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn',status:'completed'}}});
 service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn',status:'completed'}}});
 expect(onChange.mock.calls).toEqual([[thread],[thread]]);
 expect(f.store.get(requestId)).toMatchObject({status:'completed',turnId:'turn'});
 await f.service.reconcile();
 expect(rpc.mock.calls.map(([method])=>method)).toEqual(['thread/resume','thread/queue/add']);
});
it.each([
 ['http://127.0.0.1:52849/'+'x'.repeat(43)+'/v1/responses','云舱本机入口'],
 ['https://chatgpt.com/backend-api/codex/responses','Codex 模型服务'],
] as const)('records the reported request destination on a failed native turn without saving the URL',async(url,label)=>{
 const f=fixture();
 await f.service.sendLocal(thread,{requestId,text:'local'});
 f.service.observeLocalEvent({method:'item/started',params:{threadId:thread,turnId:'turn',item:{type:'userMessage',clientId:requestId}}});
 f.service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn',status:'failed',error:{message:'unexpected status 409 Conflict: private detail, url: '+url}}}});
 const record=f.store.get(requestId);
 expect(record?.error).toContain(label);
 expect(record?.error).toContain('409');
 expect(record?.error).not.toMatch(/https?:\/\/|private|xxxx/i);
});
it.each([
 ['stream disconnected before completion: An error occurred while processing your request. Please include the request ID 57ad67d5-fe74-4f41-a4a2-cfb2ae178e70 in your message. private https://private.invalid/token', '模型响应流在完成前中断', '57ad67d5-fe74-4f41-a4a2-cfb2ae178e70'],
 ['stream disconnected before completion: private request ID https://private.invalid/token', '模型响应流在完成前中断', null],
 ['private https://private.invalid/token', 'Codex 原回合失败', null],
 [undefined, 'Codex 原回合失败', null],
 ['private'.repeat(3000), 'Codex 原回合失败', null],
] as const)('retains a safe failure explanation without replaying a failed native turn (%#)',async(message,label,upstreamId)=>{
 const f=fixture(),rpc=vi.spyOn(f.bridge,'request');
 await f.service.sendLocal(thread,{requestId,text:'local'});
 f.service.observeLocalEvent({method:'item/started',params:{threadId:thread,turnId:'turn',item:{type:'userMessage',clientId:requestId}}});
 const event={method:'turn/completed',params:{threadId:thread,turn:{id:'turn',status:'failed',error:{message}}}};
 f.service.observeLocalEvent(event);f.service.observeLocalEvent(event);
 await f.service.reconcile();
 const record=f.store.get(requestId);
 expect(record?.status).toBe('failed');
 expect(record?.error).toContain(label);
 if(upstreamId)expect(record?.error).toContain(upstreamId);
 expect(record?.error).not.toMatch(/https?:\/\/|private|token/i);
 expect(rpc.mock.calls.map(([method])=>method)).toEqual(['thread/resume','thread/queue/add']);
});
it('does not search for or replay a local message after a lost response or a restart',async()=>{
 const f=fixture(),rpc=vi.spyOn(f.bridge,'request');f.remote.lostAdd=true;
 const input={requestId,text:'local'};
 expect((await f.service.sendLocal(thread,input)).status).toBe('delivery_unknown');
 await f.service.reconcile();
 expect((await f.service.sendLocal(thread,input)).status).toBe('delivery_unknown');
 const reopened=new CodexDeliveryStore(f.filename);
 try{await new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter}).reconcile();}finally{reopened.close();}
 expect(rpc.mock.calls.map(([method])=>method)).toEqual(['thread/resume','thread/queue/add']);
});
it('keeps a completed push even when it precedes the reply to the original write',async()=>{
 const f=fixture(),original=f.bridge.request.bind(f.bridge);
 const service=new CodexDeliveryService({nativeEventsOnly:true,store:f.store,bridge:f.bridge,adapter:f.adapter});
 const calls:string[]=[];
 f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
   calls.push(method);
   const reply=await original<T>(method,params);
   if(method==='thread/queue/add'){
     service.observeLocalEvent({method:'item/completed',params:{threadId:thread,turnId:'turn',item:{type:'userMessage',clientId:requestId}}});
     service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn',status:'completed'}}});
   }
   return reply;
 };
 await service.submit(thread,{requestId,text:'forwarded'});
 await service.drain();await service.reconcile();
 expect(f.store.get(requestId)).toMatchObject({status:'completed',turnId:'turn'});
 expect(calls).toEqual(['thread/resume','thread/queue/add']);
});
it('drops legacy delivery lookups when upgrading the Mac native backend',async()=>{
 const f=fixture();f.store.create(thread,{requestId,text:'before restart'});f.store.update(requestId,{status:'queued',queueId:'queued'});
 const reopened=new CodexDeliveryStore(f.filename,true),rpc=vi.spyOn(f.bridge,'request');
 try{
   const service=new CodexDeliveryService({nativeEventsOnly:true,store:reopened,bridge:f.bridge,adapter:f.adapter});
   await service.reconcile();expect(rpc).not.toHaveBeenCalled();
   expect(reopened.get(requestId)?.status).toBe('delivery_unknown');
 }finally{reopened.close();}
});
it('reconciles accepted turn status without reading message or attachment history',async()=>{
 const f=fixture();f.store.create(thread,{requestId,text:'tracked'});f.store.update(requestId,{status:'accepted',turnId:'turn-original'});f.remote.status='completed';let reads=0;
 const adapter={...f.adapter,readTurnStatus:async(id:string,turnId:string)=>{reads++;expect([id,turnId]).toEqual([thread,'turn-original']);return {status:f.remote.status};},readTurn:async()=>{throw Error('Turn message projection must not run for status polling');}};
 const service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter});await service.reconcile();expect(reads).toBe(1);expect(f.store.get(requestId)?.status).toBe('completed');expect(f.remote.starts).toBe(0);
});
it('returns explicitly tracked old receipts beyond the recent window without crossing sessions',()=>{
  const f=fixture();
  f.store.create(thread,{requestId,text:'old tracked message'});f.store.update(requestId,{status:'completed',turnId:'old-turn'});
  f.store.create(other,{requestId:'another-session',text:'private'});
  for(let index=0;index<55;index++)f.store.create(thread,{requestId:`recent-${index}`,text:'newer'});
  expect(f.service.list(thread)).toHaveLength(50);
  const result=f.service.list(thread,[requestId,'another-session',requestId]);
  expect(result).toHaveLength(51);
  expect(result.find(item=>item.requestId===requestId)).toMatchObject({status:'completed',turnId:'old-turn'});
  expect(result.every(item=>item.threadId===thread)).toBe(true);
});

describe('original Codex delivery',()=>{
  it('reports failure after a stored question answer without automatically submitting it again',async()=>{
    const f=fixture(),request=f.bridge.request.bind(f.bridge);f.remote.failResume=true;
    let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(resolve=>release=resolve),resuming=new Promise<void>(resolve=>entered=resolve);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{if(method==='thread/resume'){entered();await gate;}return request<T>(method,params);};
    const questions=new CodexAsyncQuestions({receipts:f.store,delivery:f.service,adapter:{read:async id=>({session:{id,archived:false},latestTurn:{id:'turn-original',status:'inProgress'},items:[{id:'question',turnId:'turn-original',turnStatus:'inProgress',kind:'agentMessage',role:'assistant',text:'',timestamp:new Date().toISOString(),asyncQuestions:[{title:'选择',options:['A','B']}]}]} as SessionDetail)}});
    const prompt=(await questions.list(thread)).questionHistory![0];
    const submitted=questions.answer(thread,{requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}});
    try{await resuming;expect(await submitted).toMatchObject({status:'pending'});}
    finally{release();await f.service.drain();}
    await expect.poll(async()=>(await questions.list(thread)).questionHistory![0].state).toBe('unanswered');
    expect((await questions.list(thread)).questionHistory![0].detail).toContain('未能提交');
    expect(f.store.list(thread)).toMatchObject([{status:'failed',queueId:null,turnId:null}]);
    expect(f.remote.adds).toBe(0);expect(f.remote.starts).toBe(0);
  });

  it('acknowledges a stored question answer while continuing its one native delivery and steer',async()=>{
    const f=fixture(),request=f.bridge.request.bind(f.bridge);f.remote.active=true;
    let release!:()=>void,entered!:()=>void,steers=0;
    const gate=new Promise<void>(resolve=>release=resolve),adding=new Promise<void>(resolve=>entered=resolve);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/turns/list')return {data:[{id:'turn-original',status:'inProgress'}]} as T;
      if(method==='turn/steer'){steers++;entered();await gate;return {turnId:'turn-original'} as T;}
      if(method==='thread/queue/delete'){f.remote.queue=[];return {deleted:true} as T;}
      return request<T>(method,params);
    };
    const questions=new CodexAsyncQuestions({receipts:f.store,delivery:f.service,adapter:{read:async id=>({session:{id,archived:false},latestTurn:{id:'turn-original',status:'inProgress'},items:[{id:'question',turnId:'turn-original',turnStatus:'inProgress',kind:'agentMessage',role:'assistant',text:'',timestamp:new Date().toISOString(),asyncQuestions:[{title:'选择',options:['A','B']}]}]} as SessionDetail)}});
    const prompt=(await questions.list(thread)).questionHistory![0],answer={requestId:prompt.id,answers:{[prompt.questions![0].id]:['A']}};
    let returned=false;const submitted=questions.answer(thread,answer).then(value=>{returned=true;return value;});
    try{
      await adding;await Promise.resolve();expect(returned).toBe(true);
      expect(await submitted).toMatchObject({threadId:thread,requestId:prompt.id,status:'pending'});
      expect(f.store.list(thread)).toMatchObject([{status:'submitting',queueId:null,turnId:null}]);
      expect((await questions.list(thread)).questionHistory).toMatchObject([{state:'pending',responding:true}]);
    }finally{release();await submitted;await f.service.drain();}
    // This retry waits behind the original operation, including its steer.
    expect(await questions.answer(thread,answer)).toMatchObject({status:'resolved'});
    expect(f.remote.adds).toBe(0);expect(steers).toBe(1);
    expect((await questions.list(thread)).questionHistory).toMatchObject([{state:'answered',answerSource:'receipt'}]);
  });

  it('uses identity-only reads for sending and inspecting the queue',async()=>{
    const f=fixture();
    f.adapter.read=async(id:string,_limit?:number,options?:{metadataOnly?:boolean})=>{
      if(!options?.metadataOnly)throw Error('Ordinary history must not block queue controls');
      return {session:{id,archived:false}};
    };
    await expect(f.service.queue(thread)).resolves.toMatchObject({threadId:thread,items:[]});
    await expect(f.service.send(thread,{requestId,text:'answer'})).resolves.toMatchObject({threadId:thread,status:'running'});
    expect(f.remote.adds).toBe(1);
  });

  it('shares simultaneous queue reads without retaining a completed snapshot',async()=>{
    const f=fixture(),request=f.bridge.request.bind(f.bridge);
    let release!:()=>void,entered!:()=>void,reads=0;
    const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/read'&&(params as {threadId:string}).threadId===thread){reads++;if(reads===1){entered();await gate;}}
      return request<T>(method,params);
    };
    const first=f.service.queue(thread);await started;
    const second=f.service.queue(thread),independent=f.service.queue(other);release();
    const results=await Promise.all([first,second,independent]);
    expect(results.map(result=>result.threadId)).toEqual([thread,thread,other]);
    expect(reads).toBe(1);
    await f.service.queue(thread);expect(reads).toBe(2);
  });

  it('dispatches one local message while an older native queue poll is stalled',async()=>{
    const f=fixture(),request=f.bridge.request.bind(f.bridge);
    let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(resolve=>release=resolve);
    const reading=new Promise<void>(resolve=>entered=resolve);
    let first=true;
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/read'&&first){first=false;entered();await gate;}
      if(method==='thread/turns/list')return {data:[{id:'turn-original',status:'inProgress'}]} as T;
      return request<T>(method,params);
    };
    const poll=f.service.queue(thread);await reading;
    const send=f.service.send(thread,{requestId,text:'send during poll'});
    try{
      await new Promise<void>(resolve=>setImmediate(resolve));
      expect(f.remote.adds).toBe(1);
    }finally{release();await Promise.all([send,poll]);}
    expect(f.store.get(requestId)?.queueId).toBe('queue-1');
  });

  it('invalidates only the originating session when local deliveries advance',async()=>{
    const f=fixture(),changed=vi.fn();
    const service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter,onChange:changed});
    await service.send(thread,{requestId,text:'local update'});
    expect(changed.mock.calls.length).toBeGreaterThan(0);
    expect(changed.mock.calls.every(args=>args.length===1&&args[0]===thread)).toBe(true);
  });

  it('reads delivery state without selecting stored native image bodies',()=>{
    const f=fixture(),text='<send_user_message_question_reply>answer</send_user_message_question_reply>';
    f.store.create(thread,{requestId,text});
    const db=new DatabaseSync(f.filename);
    try{
      // Simulate an expensive virtual payload. Reading any private payload here
      // throws, whereas metadata-only queries still work on the same real table.
      db.exec("ALTER TABLE codex_deliveries RENAME COLUMN nativeInput TO originalInput");
      db.exec("ALTER TABLE codex_deliveries ADD COLUMN nativeInput TEXT GENERATED ALWAYS AS (json_extract(text,'$.invalid')) VIRTUAL");
      expect(f.store.get(requestId)?.requestId).toBe(requestId);
      expect(f.store.list(thread)).toHaveLength(1);
      expect(f.store.list(thread,[requestId])).toHaveLength(1);
      expect(f.store.pending()).toHaveLength(1);
      expect(f.store.questionReplies(thread)).toHaveLength(1);
    }finally{db.close();}
  });

  it('keeps a queue read after a queued write behind that write',async()=>{
    const f=fixture(),request=f.bridge.request.bind(f.bridge);
    let release!:()=>void,entered!:()=>void,reads=0;
    const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/turns/list')return {data:[{id:'turn-original',status:'inProgress'}]} as T;
      if(method==='thread/read'&&++reads===1){entered();await gate;}
      return request<T>(method,params);
    };
    const before=f.service.queue(thread);await started;
    const write=f.service.send(thread,{requestId,text:'one answer'}),after=f.service.queue(thread);release();
    expect(await before).toMatchObject({activeTurnId:null});
    await write;expect(await after).toMatchObject({activeTurnId:'turn-original'});
    expect(f.remote.adds).toBe(1);expect(f.remote.starts).toBe(1);
  });

  it('sends ordinary user text exactly without adding repository development rules',async()=>{
    const f=fixture();
    const text='  原始问题\n第二行  ';
    await f.service.send(thread,{requestId,text});
    expect(f.remote.lastInputs).toEqual([{type:'text',text,text_elements:[]}]);
    expect(f.service.list(thread)[0]).toMatchObject({text,status:'running'});
  });
  it('preserves structured question answers exactly',async()=>{
    const f=fixture(),service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter});
    const text='<send_user_message_question_reply>\n[{"questionItemId":"q1","question":"继续吗？","answer":"继续"}]\n</send_user_message_question_reply>';
    await service.send(thread,{requestId,text});
    expect(f.remote.lastInput).toBe(text);
    expect(service.list(thread)[0]).toMatchObject({text,status:'running',turnId:'turn-original'});
  });
  it('rejects a concurrent cross-session reuse of the same request ID without sending twice',async()=>{
    const f=fixture();
    const results=await Promise.allSettled([
      f.service.send(thread,{requestId,text:'Same identifier'}),
      f.service.send(other,{requestId,text:'Same identifier'}),
    ]);
    expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
    expect(results.find(result=>result.status==='rejected')).toMatchObject({reason:{status:409}});
    expect(f.remote.adds).toBe(1);
  });

  it('keeps another session responsive while a native submission is stalled',async()=>{
    const f=fixture();
    let entered!:()=>void,release!:()=>void;
    const adding=new Promise<void>(done=>{entered=done;});
    const gate=new Promise<void>(done=>{release=done;});
    const request=f.bridge.request.bind(f.bridge);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/queue/add'){entered();await gate;}
      return request<T>(method,params);
    };
    const sending=f.service.send(thread,{requestId,text:'Stalled first session'});
    try {
      await adding;
      const outcome=await Promise.race([
        f.service.queue(other).then(view=>({threadId:view.threadId,items:view.items.length})),
        new Promise(resolve=>setTimeout(()=>resolve('blocked behind unrelated session'),50)),
      ]);
      expect(outcome).toEqual({threadId:other,items:0});
    } finally {release();await sending;await f.service.drain();}
  });

  it('lets an interactive queue read run between background receipt checks',async()=>{
    const f=fixture();
    await f.service.send(thread,{requestId,text:'First receipt'});
    f.remote.active=false;
    await f.service.send(thread,{requestId:'fe0a3b18-1476-4438-90d7-774689babdd3',text:'Second receipt'});
    let entered!:()=>void,release!:()=>void;
    const reading=new Promise<void>(done=>{entered=done;});
    const gate=new Promise<void>(done=>{release=done;});
    let reads=0;
    f.adapter.readTurn=async()=>{reads++;if(reads===1){entered();await gate;}return {status:'inProgress'};};
    const original=f.bridge.request.bind(f.bridge);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>method==='thread/turns/list'?{data:[{id:'turn-original',status:'inProgress'}]} as T:original<T>(method,params);
    const syncing=f.service.reconcile();
    try {
      await reading;
      const queue=f.service.queue(thread).then(()=>reads);
      release();
      expect(await queue).toBe(1);
      await syncing;
      expect(reads).toBe(2);
    } finally {release();await syncing;await f.service.drain();}
  });

  it('returns a durable local submission before native queue/add finishes and submits only once',async()=>{
    const {service,store,bridge,remote}=fixture();
    let entered!:()=>void,release!:()=>void;
    const adding=new Promise<void>(done=>{entered=done;});
    const gate=new Promise<void>(done=>{release=done;});
    const request=bridge.request.bind(bridge);
    bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/queue/add'){entered();await gate;}
      return request<T>(method,params);
    };
    let returned=false;
    const submission=service.submit(thread,{requestId,text:'Only dispatch once'}).then(record=>{returned=true;return record;});
    try{
      await adding;
      expect(returned).toBe(true);
      const record=await submission;
      expect(record).toMatchObject({threadId:thread,requestId,status:'submitting',turnId:null,queueId:null});
      expect(store.get(requestId)).toEqual(record);
      expect(service.receipt(thread,requestId)).toEqual(record);
    }finally{release();await service.drain();}
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
    expect(service.receipt(thread,requestId)?.status).toBe('running');
    await service.submit(thread,{requestId,text:'Only dispatch once'});
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
  });

  it('rejects submission preflight failures without claiming a local handoff',async()=>{
    const {service,store,remote}=fixture();
    await expect(service.submit(thread,{requestId,text:''})).rejects.toMatchObject({status:400});
    remote.ready=false;
    await expect(service.submit(thread,{requestId,text:'hello'})).rejects.toMatchObject({status:409});
    remote.ready=true;
    await expect(service.submit(thread,{requestId,text:'',attachmentIds:[imageOne]})).rejects.toMatchObject({status:400});
    expect(store.get(requestId)).toBeNull();expect(remote.adds).toBe(0);
  });

  it('looks up exact local receipts outside the recent window without leaking across threads',async()=>{
    const {service,store}=fixture();
    const first=store.create(thread,{requestId,text:'old local record'});
    for(let index=0;index<55;index++)store.create(thread,{requestId:`later-${index}`,text:'later'});
    expect(service.list(thread).some(record=>record.requestId===requestId)).toBe(false);
    expect(service.receipt(thread,requestId)).toEqual(first);
    expect(service.receipt(other,requestId)).toBeNull();
    expect(service.receipt(thread,'missing')).toBeNull();
  });

  it('handles a background transport rejection after local handoff without an unhandled promise',async()=>{
    const {service,store,remote}=fixture();
    remote.failResume=true;
    vi.spyOn(store,'update').mockImplementation(()=>{throw new Error('Simulated persistence failure');});
    const record=await service.submit(thread,{requestId,text:'hello'});
    expect(record.status).toBe('submitting');
    await service.drain();
    expect(remote.adds).toBe(0);
    expect(store.get(requestId)?.status).toBe('submitting');
  });

  it('submits image-only and mixed inputs in attachment order without exposing private paths',async()=>{
    const {service,remote}=fixture(async ids=>ids.map(id=>`/private/managed/${imageName(id)}.png`));
    const imageOnly=await service.send(thread,{requestId,text:'',attachmentIds:[imageOne]});
    expect(remote.lastInputs).toEqual([{type:'localImage',path:'/private/managed/one.png'}]);
    expect(imageOnly).toMatchObject({status:'running',text:'',attachmentIds:[imageOne]});
    const mixed=await service.send(thread,{requestId:'mixed-request',text:'请看这两张图',attachmentIds:[imageTwo,imageOne]});
    expect(remote.lastInputs).toEqual([{type:'text',text:'请看这两张图',text_elements:[]},
      {type:'localImage',path:'/private/managed/two.png'},{type:'localImage',path:'/private/managed/one.png'}]);
    expect(JSON.stringify([imageOnly,mixed,service.list(thread)])).not.toContain('/private/managed');
    expect(JSON.stringify(service.list(thread))).not.toContain('nativeInput');
  });

  it('rejects blank requests and unreadable, missing or unsupported image resolution before queuing',async()=>{
    for(const resolveImages of [undefined,async()=>{throw new Error('PRIVATE missing file');},async()=>[],async()=>['relative.png']]) {
      const {service,remote,store}=fixture(resolveImages);
      await expect(service.send(thread,{requestId,text:'',attachmentIds:[imageOne]})).rejects.toThrow();
      expect(remote.adds).toBe(0);expect(remote.resumeParams).toBeNull();expect(store.list(thread)).toEqual([]);
    }
    const {service,remote,store}=fixture();
    for(const text of ['', '  \n '])await expect(service.send(thread,{requestId,text,attachmentIds:[]})).rejects.toThrow();
    expect(remote.adds).toBe(0);expect(store.list(thread)).toEqual([]);
  });

  it('deduplicates by ordered image identity and treats omitted and empty attachment lists equally',async()=>{
    let resolutions=0;
    const {service,remote}=fixture(async ids=>{resolutions++;return ids.map(id=>`/managed/${imageName(id)}.png`);});
    const request={requestId,text:'same',attachmentIds:[imageOne,imageTwo]};
    const first=await service.send(thread,request);
    expect((await service.send(thread,{...request,attachmentIds:[imageOne,imageTwo]})).id).toBe(first.id);
    for(const attachmentIds of [[imageTwo,imageOne],[imageOne],[],[imageOne,imageOther]])
      await expect(service.send(thread,{...request,attachmentIds})).rejects.toMatchObject({status:409});
    expect(resolutions).toBe(1);expect(remote.adds).toBe(1);
    const textOnly={requestId:'text-only',text:'hello'};
    const sent=await service.send(thread,textOnly);
    expect((await service.send(thread,{...textOnly,attachmentIds:[]})).id).toBe(sent.id);
  });

  it('rejects non-UUID, repeated and excessive attachment IDs before resolving or sending',async()=>{
    let resolutions=0;
    const {service,remote,store}=fixture(async()=>{resolutions++;return [];});
    for(const attachmentIds of [['relative/path.png'],[imageOne,imageOne],Array.from({length:11},(_,index)=>`11111111-1111-4111-8111-${String(index).padStart(12,'0')}`)]){
      await expect(service.send(thread,{requestId,text:'hello',attachmentIds})).rejects.toMatchObject({status:400});
    }
    expect(resolutions).toBe(0);expect(remote.adds).toBe(0);expect(store.list(thread)).toEqual([]);
  });

  it('persists private expected image input across an unknown acknowledgment and restart without resolving or resending',async()=>{
    const {service,remote,store,filename,bridge,adapter}=fixture(async ids=>ids.map(id=>`/private/${imageName(id)}.png`));
    remote.lostAdd=true;
    expect((await service.send(thread,{requestId,text:'see',attachmentIds:[imageOne,imageTwo]})).status).toBe('delivery_unknown');
    store.close();
    const reopened=new CodexDeliveryStore(filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge,adapter,resolveImages:async()=>{throw new Error('must not resolve accepted input');}});
    await restarted.reconcile();expect(restarted.list(thread)[0].status).toBe('queued');
    await restarted.reconcile();
    expect(restarted.list(thread)[0]).toMatchObject({status:'running',attachmentIds:[imageOne,imageTwo]});
    await restarted.send(thread,{requestId,text:'see',attachmentIds:[imageOne,imageTwo]});
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
    expect(JSON.stringify(restarted.list(thread))).not.toContain('/private/');
  });

  it('does not start or claim a matching queue entry when any image, order or input format was edited',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
    const variants=[
      [{type:'text',text:'same'}, {type:'localImage',path:'/managed/changed.png'}, {type:'localImage',path:'/managed/two.png'}],
      [{type:'text',text:'same'}, {type:'localImage',path:'/managed/two.png'}, {type:'localImage',path:'/managed/one.png'}],
      [{type:'text',text:'same'}, {type:'localImage',path:'/managed/one.png'}],
      [{type:'text',text:'same'}, {type:'image',path:'/managed/one.png'}, {type:'localImage',path:'/managed/two.png'}],
      [{type:'text',text:'same',text_elements:[{text:'altered'}]}, {type:'localImage',path:'/managed/one.png'}, {type:'localImage',path:'/managed/two.png'}],
      [{type:'text',text:'same'}, {type:'localImage',path:'/managed/one.png',detail:'auto'}, {type:'localImage',path:'/managed/two.png'}],
    ];
    for(const input of variants){
      const {service,remote}=fixture(async ids=>ids.map(id=>`/managed/${imageName(id)}.png`));remote.active=true;
      const initial=await service.send(thread,{requestId,text:'same',attachmentIds:[imageOne,imageTwo]});
      remote.queue[0].input=input;remote.active=false;
      await service.reconcile();await service.reconcile();
      expect(service.list(thread)[0]).toMatchObject({status:'queued',error:null,updatedAt:initial.updatedAt});
      expect(remote.starts).toBe(0);
      vi.setSystemTime(Date.parse(initial.createdAt)+15000);await service.reconcile();
      expect(remote.starts).toBe(0);expect(remote.adds).toBe(1);
      expect(service.list(thread)[0].status).toBe('delivery_unknown');
    }
  });

  it('recognizes only protocol-default normalization of text elements and image detail',async()=>{
    const {service,remote}=fixture(async()=>['/managed/one.png']);remote.active=true;
    await service.send(thread,{requestId,text:'same',attachmentIds:[imageOne]});
    remote.queue[0].input=[{type:'text',text:'same'},{type:'localImage',path:'/managed/one.png',detail:null}];
    remote.active=false;await service.reconcile();
    expect(remote.starts).toBe(1);expect(service.list(thread)[0].status).toBe('running');
  });

  it('requires a valid native image receipt before linking a turn after a lost start reply',async()=>{
    for(const changed of [undefined,[{type:'text',text:'same'},{type:'image',url:''}]]){
      const {service,remote}=fixture(async()=>['/managed/one.png']);remote.lostStart=true;
      expect((await service.send(thread,{requestId,text:'same',attachmentIds:[imageOne]})).status).toBe('delivery_unknown');
      remote.items[0].item.content=changed;
      await service.reconcile();
      expect(service.list(thread)[0]).toMatchObject({status:'delivery_unknown',turnId:null});
      remote.items[0].item.content=[{type:'text',text:'same',text_elements:[]},{type:'localImage',path:'/managed/one.png',detail:null}];
      await service.reconcile();
      expect(service.list(thread)[0]).toMatchObject({status:'accepted',turnId:'turn-original'});
      expect(remote.starts).toBe(1);expect(remote.adds).toBe(1);
    }
  });

  it('confirms the native client ID after desktop image conversion and text editing without resending',async()=>{
    const {service,remote}=fixture(async()=>['/managed/original.png']);remote.lostStart=true;
    const request={requestId,text:'original',attachmentIds:[imageOne]};
    expect((await service.send(thread,request)).status).toBe('delivery_unknown');
    // Desktop can resize/re-encode a localImage and edit text under the same
    // submission identity. This is a receipt, not proof of byte equality.
    remote.items[0].item.content=[{type:'text',text:'edited in the original app\n',text_elements:[]},nativeImage];
    await service.reconcile();
    expect(service.list(thread)[0]).toMatchObject({status:'accepted',turnId:'turn-original',error:null});
    await service.send(thread,request);
    remote.status='completed';await service.reconcile();
    expect(service.list(thread)[0].status).toBe('completed');
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
  });

  it('confirms an edited queue consumed by desktop during grace without starting the changed input',async()=>{
    const {service,remote}=fixture(async()=>['/managed/original.png']);remote.active=true;
    await service.send(thread,{requestId,text:'same',attachmentIds:[imageOne]});
    remote.queue[0].input=[{type:'text',text:'same\n'},nativeImage];
    remote.active=false;await service.reconcile();
    expect(service.list(thread)[0]).toMatchObject({status:'queued',error:null});
    expect(remote.starts).toBe(0);
    remote.queue=[];
    remote.items=[{turnId:'turn-original',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'same\n'},nativeImage]}}];
    await service.reconcile();
    expect(service.list(thread)[0]).toMatchObject({status:'accepted',turnId:'turn-original'});
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(0);
  });

  it('keeps an acknowledged submission queued during native receipt indexing, then confirms without replay',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
    const {service,remote}=fixture(async()=>['/managed/original.png']);remote.consumedBeforeIndex=true;
    const request={requestId,text:'same',attachmentIds:[imageOne]};
    expect(await service.send(thread,request)).toMatchObject({status:'queued',queueId:'queue-1',turnId:null,error:null});
    vi.setSystemTime(new Date('2026-10-10T12:00:05Z'));
    await service.reconcile();
    expect(service.list(thread)[0]).toMatchObject({status:'queued',error:null});
    remote.items=[{turnId:'turn-original',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'same'},nativeImage]}}];
    await service.reconcile();
    expect(service.list(thread)[0]).toMatchObject({status:'accepted',turnId:'turn-original',error:null});
    await service.send(thread,request);
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(0);
  });

  it('bounds indexing grace from persisted creation time across repeated polls and a service restart',async()=>{
    vi.useFakeTimers();const started=Date.parse('2026-10-10T12:00:00Z');vi.setSystemTime(started);
    const {service,remote,store,filename,bridge,adapter}=fixture();remote.consumedBeforeIndex=true;
    const request={requestId,text:'same'};
    const initial=await service.send(thread,request);
    expect(initial.status).toBe('queued');
    for(const elapsed of [1000,5000,14000]){
      vi.setSystemTime(started+elapsed);await service.reconcile();
      expect(service.list(thread)[0]).toMatchObject({status:'queued',error:null,createdAt:initial.createdAt,updatedAt:initial.updatedAt});
    }
    store.close();const reopened=new CodexDeliveryStore(filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge,adapter});
    vi.setSystemTime(started+15000);await restarted.reconcile();
    expect(restarted.list(thread)[0]).toMatchObject({status:'delivery_unknown',turnId:null});
    expect(restarted.list(thread)[0].error).toBeTruthy();
    await restarted.send(thread,request);
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(0);
  });

  it('does not confirm repeated content from another client ID or an invalid native turn ID',async()=>{
    const identities=[
      {clientId:'another-request',turnId:'turn-original',type:'userMessage'},
      {clientId:undefined,turnId:'turn-original',type:'userMessage'},
      {clientId:null,turnId:'turn-original',type:'userMessage'},
      {clientId:requestId,turnId:'',type:'userMessage'},
      {clientId:requestId,turnId:'invalid\nturn',type:'userMessage'},
      {clientId:requestId,turnId:'turn-original',type:'agentMessage'},
    ];
    for(const {clientId,turnId,type} of identities){
      const {service,remote}=fixture(async()=>['/managed/original.png']);remote.lostStart=true;
      await service.send(thread,{requestId,text:'same',attachmentIds:[imageOne]});
      remote.items=[{turnId,item:{type,clientId,content:[{type:'text',text:'same'},nativeImage]}}];
      await service.reconcile();
      expect(service.list(thread)[0]).toMatchObject({status:'delivery_unknown',turnId:null});
      expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
    }
  });

  it('rejects malformed or missing image receipts even with the matching client ID',async()=>{
    const variants=[
      [{type:'text',text:'same'}],
      [{type:'text',text:'same'},nativeImage,nativeImage],
      [{type:'text',text:'same'},{type:'image'}],
      [{type:'text',text:'same'},{type:'image',url:'javascript:alert(1)'}],
      [{type:'text',text:'same'},{type:'image',url:'data:image/png;base64,not-base64'}],
      [{type:'text',text:'same'},{type:'localImage',path:'relative.png'}],
      [{type:'text',text:'same'},{...nativeImage,detail:'invalid'}],
      [{type:'text',text:42},nativeImage],
    ];
    for(const content of variants){
      const {service,remote}=fixture(async()=>['/managed/original.png']);remote.lostStart=true;
      await service.send(thread,{requestId,text:'same',attachmentIds:[imageOne]});
      remote.items[0].item.content=content;
      await service.reconcile();
      expect(service.list(thread)[0]).toMatchObject({status:'delivery_unknown',turnId:null});
      expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
    }
  });

  it('resolves images again only when explicitly retrying a definitely unsubmitted attempt',async()=>{
    let resolutions=0;
    const {service,remote}=fixture(async()=>{resolutions++;if(resolutions===2)throw new Error('missing');return [`/managed/version-${resolutions}.png`];});
    remote.failResume=true;
    const request={requestId,text:'',attachmentIds:[imageOne]};
    expect((await service.send(thread,request)).status).toBe('failed');
    remote.failResume=false;
    await expect(service.send(thread,request)).rejects.toThrow();expect(remote.adds).toBe(0);
    expect((await service.send(thread,request)).status).toBe('running');
    expect(remote.lastInputs).toEqual([{type:'localImage',path:'/managed/version-3.png'}]);
    expect(remote.adds).toBe(1);expect(resolutions).toBe(3);
  });

  it('migrates historical text deliveries without losing records or leaking private persistence columns',async()=>{
    const {filename,store}=fixture();store.close();
    const old=new DatabaseSync(filename);
    old.exec('DROP TABLE codex_deliveries; CREATE TABLE codex_deliveries(id TEXT PRIMARY KEY,requestId TEXT UNIQUE NOT NULL,threadId TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,turnId TEXT,queueId TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,error TEXT)');
    old.prepare('INSERT INTO codex_deliveries VALUES(?,?,?,?,?,?,?,?,?,?)').run('historic',requestId,thread,'previous','completed','old-turn','old-queue','then','then',null);old.close();
    const reopened=new CodexDeliveryStore(filename);cleanups.unshift(()=>reopened.close());
    expect(reopened.list(thread)).toEqual([{id:'historic',requestId,threadId:thread,text:'previous',status:'completed',turnId:'old-turn',queueId:'old-queue',createdAt:'then',updatedAt:'then',error:null}]);
    expect(reopened.prior(thread,{requestId,text:'previous',attachmentIds:[]})).toMatchObject({id:'historic'});
  });

  it('rejoins paginated sessions without hydrating history before submitting to the original thread',async()=>{
    const {service,remote}=fixture();remote.paginated=true;
    const delivery=await service.send(thread,{requestId,text:'你好'});
    expect(delivery.status).toBe('running');
    expect(delivery.turnId).toBe('turn-original');
    expect(remote.resumeParams).toEqual({threadId:thread,excludeTurns:true});
    expect(remote.adds).toBe(1);
  });
  it('binds one native queued submission and returned turn to the selected original thread',async()=>{
    const {service,remote}=fixture();
    const delivery=await service.send(thread,{requestId,text:'你好'});
    expect(remote.lastThread).toBe(thread);expect(remote.lastInput).toBe('你好');
    expect(delivery.turnId).toBe('turn-original');expect(delivery.status).toBe('running');
    expect(remote.starts).toBe(1);expect(remote.adds).toBe(1);
  });
  it('deduplicates concurrent retries and rejects a request ID reused for another target or text',async()=>{
    const {service,remote}=fixture();
    const results=await Promise.all([service.send(thread,{requestId,text:'你好'}),service.send(thread,{requestId,text:'你好'})]);
    expect(results[0].id).toBe(results[1].id);expect(remote.adds).toBe(1);
    await expect(service.send(other,{requestId,text:'你好'})).rejects.toMatchObject({status:409});
    await expect(service.send(thread,{requestId,text:'别的内容'})).rejects.toMatchObject({status:409});
  });
  it('does not dispatch when desktop and bridge do not share a verified runtime',async()=>{
    const {service,remote,store}=fixture();remote.ready=false;
    await expect(service.send(thread,{requestId,text:'你好'})).rejects.toMatchObject({status:409});
    expect(remote.adds).toBe(0);expect(store.list(thread)).toEqual([]);
  });
  it('keeps a message for automatic delivery when no active turn can be verified',async()=>{
    const {service,remote}=fixture();remote.active=true;
    expect((await service.send(thread,{requestId,text:'你好'})).status).toBe('queued');
    expect(remote.starts).toBe(0);remote.active=false;
    await service.reconcile();await service.reconcile();
    expect(remote.starts).toBe(1);expect(service.list(thread)[0].turnId).toBe('turn-original');
  });
  it('does not jump ahead of a preexisting queued user message',async()=>{
    const {service,remote}=fixture();remote.queue.push({id:'earlier-user-input',clientUserMessageId:'other'});
    expect((await service.send(thread,{requestId,text:'你好'})).status).toBe('queued');
    expect(remote.starts).toBe(0);
  });
  it('does not resend a queue submission whose acknowledgment was lost',async()=>{
    const {service,remote}=fixture();remote.lostAdd=true;
    expect((await service.send(thread,{requestId,text:'你好'})).status).toBe('delivery_unknown');
    await service.reconcile();expect(service.list(thread)[0].status).toBe('queued');
    await service.reconcile();await service.send(thread,{requestId,text:'你好'});
    expect(remote.adds).toBe(1);expect(remote.starts).toBe(1);
  });
  it('permits an explicit safe retry when the previous attempt never submitted a message',async()=>{
    const {service,remote}=fixture();remote.failResume=true;
    expect((await service.send(thread,{requestId,text:'你好'})).status).toBe('failed');
    expect(remote.adds).toBe(0);remote.failResume=false;
    expect((await service.send(thread,{requestId,text:'你好'})).status).toBe('running');
    expect(remote.adds).toBe(1);
  });
  it('does not start a queued message whose content was edited in the original app',async()=>{
    vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-10T12:00:00Z'));
    const {service,remote}=fixture();remote.active=true;
    const initial=await service.send(thread,{requestId,text:'你好'});
    remote.queue[0].input=[{type:'text',text:'changed outside Butler'}];remote.active=false;
    await service.reconcile();expect(remote.starts).toBe(0);
    expect(service.list(thread)[0]).toMatchObject({status:'queued',error:null});
    vi.setSystemTime(Date.parse(initial.createdAt)+15000);await service.reconcile();
    expect(remote.starts).toBe(0);expect(remote.adds).toBe(1);
    expect(service.list(thread)[0].status).toBe('delivery_unknown');
  });
  it('recovers the actual turn from client message identity after a lost start reply',async()=>{
    const {service,remote}=fixture();remote.lostStart=true;
    expect((await service.send(thread,{requestId,text:'你好'})).status).toBe('delivery_unknown');
    await service.reconcile();
    expect(service.list(thread)[0].turnId).toBe('turn-original');expect(remote.starts).toBe(1);
    remote.status='completed';await service.reconcile();
    expect(service.list(thread)[0].status).toBe('completed');
  });
  it('recovers submitting records as uncertain without replay on a process restart',async()=>{
    const {store,filename}=fixture();store.create(thread,{requestId,text:'你好'});store.close();
    const reopened=new CodexDeliveryStore(filename);cleanups.unshift(()=>reopened.close());
    expect(reopened.list(thread)[0].status).toBe('delivery_unknown');
  });
});

function queueFixture(resolveImages?: (ids:string[])=>Promise<string[]>) {
  const base=fixture(async ids=>ids.map(id=>`/private/queue/${imageName(id)}.png`));
  const state={activeTurnId:'active-turn',directInput:true,steers:0,deletes:0,lostSteer:false,hideReceipt:false,lostDelete:false,
    changeAfterSteer:false,rejectSteer:false,updates:0,lostUpdate:false,skipUpdate:false,rejectUpdate:false,wrongUpdateReceipt:false,updatedInput:[] as unknown[],steeringInputs:[] as unknown[],steeringClientId:''};
  const bridge={status:base.bridge.status,request:async<T>(method:string,params:unknown):Promise<T>=>{
    const p=params as {threadId:string;input:unknown[];clientUserMessageId:string;expectedTurnId:string;queuedSubmissionId:string};
    if(method==='thread/read')return {thread:{id:p.threadId,status:{type:base.remote.active?'active':'idle'},canAcceptDirectInput:state.directInput}} as T;
    if(method==='thread/turns/list')return {data:base.remote.active?[{id:state.activeTurnId,status:'inProgress',items:[],itemsView:'summary',error:null,startedAt:1,completedAt:null,durationMs:null}]:[],nextCursor:null} as T;
    if(method==='turn/steer'){
      if(state.rejectSteer||!base.remote.active||p.expectedTurnId!==state.activeTurnId)throw Object.assign(new Error('active turn changed'),{code:-32602});
      state.steers++;state.steeringInputs=structuredClone(p.input);state.steeringClientId=p.clientUserMessageId;
      if(!state.hideReceipt)base.remote.items.push({turnId:state.activeTurnId,item:{type:'userMessage',clientId:p.clientUserMessageId,content:structuredClone(p.input)}});
      if(state.changeAfterSteer)base.remote.queue[0].input=[{type:'text',text:'edited in desktop',text_elements:[]}];
      if(state.lostSteer)throw new Error('steering reply lost');
      return {turnId:state.activeTurnId} as T;
    }
    if(method==='thread/queue/update'){
      if(state.rejectUpdate)throw Object.assign(new Error('edit rejected'),{code:-32602});
      state.updates++;state.updatedInput=structuredClone(p.input);
      const entry=base.remote.queue.find(item=>item.id===p.queuedSubmissionId);if(!entry)throw Object.assign(new Error('missing queued input'),{code:-32602});
      if(!state.skipUpdate)entry.input=structuredClone(p.input) as typeof entry.input;
      if(state.lostUpdate)throw new Error('edit reply lost');
      return {queuedSubmission:{...entry,...(state.wrongUpdateReceipt?{clientUserMessageId:'different-client'}:{})}} as T;
    }
    if(method==='thread/queue/delete'){
      state.deletes++;const index=base.remote.queue.findIndex(item=>item.id===p.queuedSubmissionId);
      if(index>=0)base.remote.queue.splice(index,1);
      if(state.lostDelete)throw new Error('delete reply lost');
      return {deleted:index>=0} as T;
    }
    return base.bridge.request(method,params);
  }};
  const service=new CodexDeliveryService({store:base.store,bridge,adapter:base.adapter,resolveImages:resolveImages??(async ids=>ids.map(id=>`/private/queue/${imageName(id)}.png`))});
  async function queued(text='follow up',images:string[]=[]){
    base.remote.active=true;
    await service.submit(thread,{requestId,text,attachmentIds:images},'queue');
    await service.drain();
    const view=await service.queue(thread);const item=view.items.find(item=>item.owned)!;
    return {queueId:item.id,revision:item.revision,expectedTurnId:view.activeTurnId,action:'steer'} satisfies CodexQueueAction;
  }
  return {...base,bridge,service,state,queued};
}

describe('immediate delivery into an active original session',()=>{
  it('delivers a normal message and its images directly into the active turn exactly once',async()=>{
    const f=queueFixture();f.remote.active=true;
    const message={requestId,text:'  补充一张图  ',attachmentIds:[imageOne]};
    await f.service.submit(thread,message);
    await f.service.drain();
    expect(await f.service.send(thread,message)).toMatchObject({status:'accepted',turnId:'active-turn',queueId:null});
    expect(f.state.steeringInputs).toEqual([{type:'text',text:message.text,text_elements:[]},{type:'localImage',path:'/private/queue/one.png'}]);
    expect(f.state.steeringClientId).toBe(requestId);
    expect([f.state.steers,f.remote.adds,f.remote.starts]).toEqual([1,0,0]);
  });

  it('starts once when the active turn finishes just before the native send',async()=>{
    const f=queueFixture();f.remote.active=true;
    const request=f.bridge.request.bind(f.bridge);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='turn/steer')f.remote.active=false;
      return request<T>(method,params);
    };
    expect(await f.service.send(thread,{requestId,text:'接着做'})).toMatchObject({status:'running',turnId:'turn-original'});
    expect([f.state.steers,f.remote.adds,f.remote.starts]).toEqual([0,1,1]);
  });

  it('delivers automatically after a turn that explicitly disallows direct input becomes idle',async()=>{
    const f=queueFixture();f.remote.active=true;f.state.directInput=false;
    expect(await f.service.send(thread,{requestId,text:'下一步'})).toMatchObject({status:'queued',turnId:null});
    f.remote.active=false;await f.service.reconcile();
    expect(f.service.receipt(thread,requestId)).toMatchObject({status:'running',turnId:'turn-original'});
    expect([f.state.steers,f.remote.adds,f.remote.starts]).toEqual([0,1,1]);
  });

  it('uses the original receipt when a direct send acknowledgement is lost, including after restart',async()=>{
    const f=queueFixture();f.remote.active=true;f.state.lostSteer=true;
    const message={requestId,text:'只发一次'};
    expect(await f.service.send(thread,message)).toMatchObject({status:'delivery_unknown',queueId:null});
    const restored=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter});
    await restored.send(thread,message);
    await restored.reconcile();
    expect(restored.receipt(thread,requestId)).toMatchObject({status:'accepted',turnId:'active-turn'});
    expect([f.state.steers,f.remote.adds,f.remote.starts]).toEqual([1,0,0]);
  });
});

describe('native Codex queue controls',()=>{
  it('recognizes desktop image normalization, reconciles an old false unknown, and steers exactly once',async()=>{
    let path='';const f=queueFixture(async()=>[path]);path=join(f.root,'original.png');
    const original=await sharp({create:{width:30,height:40,channels:4,background:'red'}}).png().toBuffer();writeFileSync(path,original);
    await f.queued('look',[imageOne]);
    const normalized={type:'image',url:`data:image/webp;base64,${(await sharp(original).webp({lossless:true}).toBuffer()).toString('base64')}`,detail:null};
    f.remote.queue[0].input![1]=normalized;
    f.store.update(requestId,{status:'delivery_unknown',error:'old false mismatch'});
    await f.service.reconcile();expect(f.service.list(thread)[0].status).toBe('queued');
    const view=await f.service.queue(thread),item=view.items[0];expect(item).toMatchObject({canSteer:true,canDelete:true});
    expect(JSON.stringify(view)).not.toContain('base64');
    expect(await f.service.actOnQueue(thread,{queueId:item.id,revision:item.revision,expectedTurnId:view.activeTurnId,action:'steer'})).toMatchObject({status:'steered'});
    expect(f.state.steeringInputs[1]).toEqual(normalized);expect(f.state.steers).toBe(1);expect(f.remote.adds).toBe(1);
  });

  it('rejects a different native image with unchanged text and image count',async()=>{
    let path='';const f=queueFixture(async()=>[path]);path=join(f.root,'original.png');
    writeFileSync(path,await sharp({create:{width:30,height:40,channels:4,background:'red'}}).png().toBuffer());
    await f.queued('look',[imageOne]);
    f.remote.queue[0].input![1]={type:'image',url:`data:image/png;base64,${(await sharp({create:{width:30,height:40,channels:4,background:'blue'}}).png().toBuffer()).toString('base64')}`,detail:null};
    const view=await f.service.queue(thread),item=view.items[0];expect(item).toMatchObject({canSteer:false,canDelete:false});
    await expect(f.service.actOnQueue(thread,{queueId:item.id,revision:item.revision,expectedTurnId:view.activeTurnId,action:'steer'})).rejects.toMatchObject({status:409});
    expect(f.state.steers).toBe(0);expect(f.state.deletes).toBe(0);
  });

  it('uses only the verified queue/add reply as a trusted normalized snapshot and preserves it privately across restart',async()=>{
    const f=queueFixture();const request=f.bridge.request.bind(f.bridge);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      const result=await request<T>(method,params);
      if(method==='thread/queue/add')f.remote.queue[0].input![1]={...nativeImage};
      return result;
    };
    await f.queued('look',[imageOne]);
    expect((await f.service.queue(thread)).items[0]).toMatchObject({canSteer:true,canDelete:true});
    expect(JSON.stringify(f.service.list(thread))).not.toContain('base64');
    f.store.close();const reopened=new CodexDeliveryStore(f.filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter});
    expect((await restarted.queue(thread)).items[0].canSteer).toBe(true);
    f.remote.queue[0].input![1]={...nativeImage,url:'data:image/png;base64,YWJj'};
    expect((await restarted.queue(thread)).items[0].canSteer).toBe(false);
  });

  it('shares native receipt history pages across one queue snapshot',async()=>{
    const f=queueFixture();f.remote.active=true;
    for(let index=0;index<4;index++){
      const id=`fe0a3b18-1476-4438-90d7-774689babdd${index}`,input=[{type:'text' as const,text:`message ${index}`,text_elements:[] as []}];
      f.store.create(thread,{requestId:id,text:`message ${index}`},input);f.store.update(id,{queueId:`queue-${index}`,status:'queued'});
      f.remote.queue.push({id:`queue-${index}`,clientUserMessageId:id,input});
    }
    const request=f.bridge.request.bind(f.bridge);let pages=0;
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
      if(method==='thread/items/list'){pages++;const cursor=(params as {cursor?:string}).cursor;return {data:[],nextCursor:cursor==='second'?null:cursor?'second':'first'} as T;}
      return request<T>(method,params);
    };
    expect((await f.service.queue(thread)).items).toHaveLength(4);expect(pages).toBe(3);
  });

  it('hides unchanged queued leftovers proven accepted by exact native client receipt without sending or deleting',async()=>{
    const f=queueFixture();await f.queued();
    f.remote.items.push({turnId:'active-turn',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'follow up',text_elements:[]}]}});
    expect((await f.service.queue(thread)).items).toEqual([]);
    f.remote.active=false;await f.service.reconcile();
    expect(f.service.list(thread)[0].turnId).toBe('active-turn');
    expect(f.remote.queue).toHaveLength(1);expect(f.state.steers).toBe(0);expect(f.state.deletes).toBe(0);expect(f.remote.starts).toBe(0);
  });

  it('shows native queue entries but grants controls only to unchanged owned inputs without exposing image paths',async()=>{
    const f=queueFixture();await f.queued('look',[imageOne]);
    f.remote.queue.unshift({id:'desktop-queue',clientUserMessageId:'desktop-client',input:[{type:'text',text:'desktop message',text_elements:[]}]});
    const view=await f.service.queue(thread);
    expect(view).toMatchObject({threadId:thread,activeTurnId:'active-turn',canSteer:true});
    expect(view.items).toMatchObject([
      {id:'desktop-queue',text:'desktop message',owned:false,canSteer:false,canDelete:false},
      {id:'queue-1',text:'look',imageCount:1,owned:true,canSteer:true,canDelete:true},
    ]);
    expect(view.items[1].revision).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(view)).not.toContain('/private/');
  });

  it('steers the exact image input once using its native client identity, then clears the original queue',async()=>{
    const f=queueFixture();const action=await f.queued('look',[imageOne,imageTwo]);
    const results=await Promise.all([f.service.actOnQueue(thread,action),f.service.actOnQueue(thread,action)]);
    expect(results).toEqual([{threadId:thread,queueId:'queue-1',status:'steered',turnId:'active-turn'},{threadId:thread,queueId:'queue-1',status:'steered',turnId:'active-turn'}]);
    expect(f.state.steeringClientId).toBe(requestId);
    expect(f.state.steeringInputs).toEqual([{type:'text',text:'look',text_elements:[]},{type:'localImage',path:'/private/queue/one.png'},{type:'localImage',path:'/private/queue/two.png'}]);
    expect(f.remote.queue).toEqual([]);expect(f.service.list(thread)[0]).toMatchObject({turnId:'active-turn',status:'accepted'});
    f.store.close();const reopened=new CodexDeliveryStore(f.filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter});
    expect(await restarted.actOnQueue(thread,action)).toMatchObject({status:'steered',turnId:'active-turn'});
    expect(f.state.steers).toBe(1);expect(f.state.deletes).toBe(1);expect(f.remote.starts).toBe(0);
  });

  it('reports a persisted steering receipt before the original queue cleanup finishes',async()=>{
    const f=queueFixture();const action=await f.queued();
    const request=f.bridge.request.bind(f.bridge);
    let unblock!:()=>void;
    const gate=new Promise<void>(resolve=>{unblock=resolve;});
    f.bridge.request=async<T>(method:string,params:unknown)=>{
      if(method==='thread/queue/delete')await gate;
      return request<T>(method,params);
    };
    try {
      const receipt=await f.service.submitQueueAction(thread,action);
      expect(receipt).toMatchObject({status:'steered',turnId:'active-turn'});
      expect(f.service.list(thread)[0]).toMatchObject({status:'accepted',turnId:'active-turn'});
      expect(f.remote.queue).toHaveLength(1);
    }finally{unblock();}
    await f.service.reconcile();
    expect(f.remote.queue).toHaveLength(0);
    expect(f.state.steers).toBe(1);
  });

  it('starts an idle queued message only after a refreshed idle precondition',async()=>{
    const f=queueFixture();await f.queued();f.remote.active=false;
    const view=await f.service.queue(thread);const item=view.items[0];
    expect(await f.service.actOnQueue(thread,{queueId:item.id,revision:item.revision,expectedTurnId:null,action:'steer'})).toMatchObject({status:'started',turnId:'turn-original'});
    expect(f.remote.starts).toBe(1);expect(f.state.steers).toBe(0);expect(f.remote.queue).toEqual([]);
  });

  it('rejects stale turns, modified inputs, unowned queues, and cross-thread IDs without mutation',async()=>{
    const f=queueFixture();const action=await f.queued();
    f.state.activeTurnId='next-turn';await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
    f.state.activeTurnId='active-turn';f.remote.queue[0].input=[{type:'text',text:'changed',text_elements:[]}];
    await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
    const changed=await f.service.queue(thread);expect(changed.items[0]).toMatchObject({owned:true,canSteer:false,canDelete:false});
    await expect(f.service.actOnQueue(thread,{...action,revision:changed.items[0].revision})).rejects.toMatchObject({status:409});
    await expect(f.service.actOnQueue(other,action)).rejects.toMatchObject({status:409});
    f.remote.queue.unshift({id:'other',clientUserMessageId:'external',input:[{type:'text',text:'external',text_elements:[]}]});
    const foreign=(await f.service.queue(thread)).items[0];
    await expect(f.service.actOnQueue(thread,{...action,queueId:foreign.id,revision:foreign.revision})).rejects.toMatchObject({status:409});
    expect(f.state.steers).toBe(0);expect(f.state.deletes).toBe(0);expect(f.remote.starts).toBe(0);
  });

  it('holds an unknown steer across restart, never auto-starts its leftover queue, and recovers from the native receipt',async()=>{
    const f=queueFixture();const action=await f.queued();f.state.lostSteer=true;f.state.hideReceipt=true;
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    f.remote.active=false;await f.service.reconcile();expect(f.remote.starts).toBe(0);
    f.store.close();const reopened=new CodexDeliveryStore(f.filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter});
    expect(await restarted.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    await restarted.reconcile();expect(f.remote.starts).toBe(0);expect(f.state.steers).toBe(1);
    f.remote.items.push({turnId:'active-turn',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'follow up',text_elements:[]}]}});
    await restarted.reconcile();
    expect(await restarted.actOnQueue(thread,action)).toMatchObject({status:'steered',turnId:'active-turn'});
    expect(f.remote.queue).toEqual([]);expect(f.state.steers).toBe(1);expect(f.remote.starts).toBe(0);
  });

  it('removes a queued message durably without interrupting or resending it',async()=>{
    const f=queueFixture();const action={...await f.queued(),action:'delete' as const};
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'deleted'});
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'deleted'});
    f.remote.active=false;await f.service.reconcile();
    expect(f.service.list(thread)[0].status).toBe('cancelled');expect(f.remote.queue).toEqual([]);
    expect(f.state.deletes).toBe(1);expect(f.state.steers).toBe(0);expect(f.remote.starts).toBe(0);
  });

  it('does not delete a queued entry edited after the steering acknowledgement',async()=>{
    const f=queueFixture();const action=await f.queued();f.state.changeAfterSteer=true;
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'steered',turnId:'active-turn'});
    await f.service.reconcile();
    expect(f.remote.queue[0].input?.[0].text).toBe('edited in desktop');expect(f.state.deletes).toBe(0);
    expect((await f.service.queue(thread)).items[0].canSteer).toBe(false);
  });

  it('does not reinterpret an unknown queue deletion as consent to auto-start or resend',async()=>{
    const f=queueFixture();const action={...await f.queued(),action:'delete' as const};f.state.lostDelete=true;
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    f.remote.active=false;await f.service.reconcile();
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    expect(f.state.deletes).toBe(1);expect(f.state.steers).toBe(0);expect(f.remote.starts).toBe(0);
  });

  it('recovers a committed queue result after crashing before updating the delivery ledger',async()=>{
    for(const kind of ['delete','steer'] as const){
      const f=queueFixture();const action={...await f.queued(),action:kind};
      if(kind==='steer'){f.remote.active=false;action.expectedTurnId=null;}
      vi.spyOn(f.store,'update').mockImplementationOnce(()=>{throw new Error('process stopped after native result committed');});
      await f.service.actOnQueue(thread,action);f.store.close();
      const reopened=new CodexDeliveryStore(f.filename);cleanups.unshift(()=>reopened.close());
      const restarted=new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter});
      await restarted.reconcile();
      expect(restarted.list(thread)[0]).toMatchObject(kind==='delete'?{status:'cancelled',turnId:null}:{status:'running',turnId:'turn-original'});
      expect(f.state.deletes).toBe(kind==='delete'?1:0);expect(f.remote.starts).toBe(kind==='steer'?1:0);expect(f.state.steers).toBe(0);
    }
  });

  it('preserves the queue after an explicit stale-turn protocol rejection and allows a newly confirmed action',async()=>{
    const f=queueFixture();const action=await f.queued();f.state.rejectSteer=true;
    await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
    expect(f.remote.queue).toHaveLength(1);expect(f.service.list(thread)[0].status).toBe('queued');
    f.state.rejectSteer=false;f.state.activeTurnId='next-turn';
    expect(await f.service.actOnQueue(thread,{...action,expectedTurnId:'next-turn'})).toMatchObject({status:'steered',turnId:'next-turn'});
    expect(f.state.steers).toBe(1);
  });

  it('does not steer an unresolved active turn or a thread that cannot accept direct input',async()=>{
    for(const disabled of ['missing-turn','direct-input'] as const){
      const f=queueFixture();const action=await f.queued();
      if(disabled==='missing-turn')f.state.activeTurnId='';else f.state.directInput=false;
      const view=await f.service.queue(thread);expect(view.canSteer).toBe(false);expect(view.items[0].canSteer).toBe(false);
      await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
      expect(f.state.steers).toBe(0);expect(f.remote.starts).toBe(0);expect(f.remote.queue).toHaveLength(1);
    }
  });

  it('offers and delivers steering to the newest active turn despite a stale active row in history',async()=>{
    const f=queueFixture();const action=await f.queued();
    const request=f.bridge.request.bind(f.bridge);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>method==='thread/turns/list'?{data:[
      {id:f.state.activeTurnId,status:'inProgress'},
      {id:'completed-between',status:'completed'},
      {id:'stale-old-turn',status:'inProgress'},
    ],nextCursor:'older'} as T:request<T>(method,params);
    const view=await f.service.queue(thread);
    expect(view).toMatchObject({activeTurnId:'active-turn',canSteer:true,items:[{canSteer:true,canEdit:true}]});
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'steered',turnId:'active-turn'});
    expect(f.state.steers).toBe(1);expect(f.remote.adds).toBe(1);expect(f.remote.queue).toHaveLength(0);
    expect(f.service.list(thread)[0]).toMatchObject({status:'accepted',turnId:'active-turn'});
  });

  it.each([
    {id:'latest-completed',status:'completed'},
    {id:'latest-failed',status:'failed'},
    {id:'',status:'inProgress'},
  ])('never falls back to a stale active history row when the newest turn is unresolved ($id)',async latest=>{
    const f=queueFixture();const action=await f.queued();
    const request=f.bridge.request.bind(f.bridge);
    f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>method==='thread/turns/list'?{data:[
      latest,{id:'stale-old-turn',status:'inProgress'},
    ]} as T:request<T>(method,params);
    const view=await f.service.queue(thread);
    expect(view).toMatchObject({activeTurnId:null,canSteer:false,items:[{canSteer:false,canEdit:false}]});
    await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
    expect(f.state.steers).toBe(0);expect(f.remote.starts).toBe(0);expect(f.remote.queue).toHaveLength(1);
  });

  it('never steers again when another client has already accepted the queued message',async()=>{
    const f=queueFixture();const action=await f.queued();
    f.remote.items.push({turnId:'active-turn',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'follow up',text_elements:[]}]}});
    await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
    expect(f.service.list(thread)[0]).toMatchObject({turnId:'active-turn',status:'accepted'});
    expect(f.state.steers).toBe(0);expect(f.state.deletes).toBe(0);expect(f.remote.starts).toBe(0);
  });
});


describe('native queued message edits',()=>{
  it('keeps sends, edits and steering limited to original user text and attachments',async()=>{
    const f=queueFixture(),base=await f.queued('原始问题',[imageOne]);
    expect(f.remote.lastInput).toBe('原始问题');
    expect((await f.service.queue(thread)).items[0]).toMatchObject({text:'原始问题',canEdit:true});
    await f.service.actOnQueue(thread,{...base,action:'edit',text:'修改后问题'});
    expect(f.state.updatedInput).toEqual([{type:'text',text:'修改后问题',text_elements:[]},{type:'localImage',path:'/private/queue/one.png'}]);
    const edited=(await f.service.queue(thread)).items[0];
    expect(edited.text).toBe('修改后问题');
    await f.service.actOnQueue(thread,{...base,revision:edited.revision});
    expect(f.state.steeringInputs).toEqual(f.state.updatedInput);
    expect(f.service.list(thread)[0].text).toBe('修改后问题');
  });
  it('sends image-only edits without synthetic text and still rejects empty text-only edits',async()=>{
    const f=queueFixture(),action=await f.queued('图片',[imageOne]);
    await f.service.actOnQueue(thread,{...action,action:'edit',text:''});
    expect(f.state.updatedInput).toEqual([{type:'localImage',path:'/private/queue/one.png'}]);
    const empty=queueFixture(),emptyAction=await empty.queued('text only');
    await expect(empty.service.actOnQueue(thread,{...emptyAction,action:'edit',text:''})).rejects.toMatchObject({status:400});
  });
  it('updates only the owned queued prompt, preserves image order and identity, and steers the edited input once',async()=>{
    const f=queueFixture(),base=await f.queued('original prompt',[imageOne,imageTwo]);
    const view=await f.service.queue(thread);expect(view.items[0]).toMatchObject({canEdit:true});
    const action={...base,action:'edit' as const,text:'revised prompt'};
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'edited'});
    expect(f.state.updatedInput).toEqual([{type:'text',text:'revised prompt',text_elements:[]},{type:'localImage',path:'/private/queue/one.png'},{type:'localImage',path:'/private/queue/two.png'}]);
    expect(f.service.list(thread)[0]).toMatchObject({text:'revised prompt',requestId,attachmentIds:[imageOne,imageTwo],queueId:'queue-1',status:'queued'});
    const edited=await f.service.queue(thread);expect(edited.items[0]).toMatchObject({text:'revised prompt',canEdit:true,canSteer:true});
    expect(edited.items[0].revision).not.toBe(base.revision);
    expect(await f.service.send(thread,{requestId,text:'original prompt',attachmentIds:[imageOne,imageTwo]})).toMatchObject({text:'revised prompt'});expect(f.remote.adds).toBe(1);
    expect(await f.service.actOnQueue(thread,{...base,revision:edited.items[0].revision})).toMatchObject({status:'steered'});
    expect(f.state.steeringInputs).toEqual(f.state.updatedInput);expect(f.state.steeringClientId).toBe(requestId);
  });
  it('returns full editable text, allows image-only edits, and rejects empty text-only edits',async()=>{
    const f=queueFixture(),base=await f.queued('x'.repeat(50000));
    const full=(await f.service.queue(thread)).items[0];expect(full.text).toHaveLength(50000);expect(full.canEdit).toBe(true);
    await expect(f.service.actOnQueue(thread,{...base,action:'edit',text:''})).rejects.toMatchObject({status:400});
    await expect(f.service.actOnQueue(thread,{...base,action:'edit',text:'x'.repeat(50001)})).rejects.toMatchObject({status:400});
    const image=queueFixture(),imageAction=await image.queued('remove text',[imageOne]);
    expect(await image.service.actOnQueue(thread,{...imageAction,action:'edit',text:''})).toMatchObject({status:'edited'});
    expect(image.state.updatedInput).toEqual([{type:'localImage',path:'/private/queue/one.png'}]);
  });
  it('keeps per-revision edit receipts across restart and never reverts a subsequent edit on old retries',async()=>{
    const f=queueFixture(),base=await f.queued(),action={...base,action:'edit' as const,text:'first edit'};
    const replies=await Promise.all([f.service.actOnQueue(thread,action),f.service.actOnQueue(thread,action)]);
    expect(replies.map(value=>value.status)).toEqual(['edited','edited']);expect(f.state.updates).toBe(1);
    const next=(await f.service.queue(thread)).items[0];
    expect(await f.service.actOnQueue(thread,{...action,revision:next.revision,text:'second edit'})).toMatchObject({status:'edited'});
    f.store.close();const reopened=new CodexDeliveryStore(f.filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter});
    expect(await restarted.actOnQueue(thread,action)).toMatchObject({status:'edited'});
    expect(restarted.list(thread)[0].text).toBe('second edit');expect(f.state.updates).toBe(2);
    await expect(restarted.actOnQueue(thread,{...action,text:'changed retry'})).rejects.toMatchObject({status:409});
  });
  it('advances the revision when edits return to earlier text so a later edit cannot replay an old receipt',async()=>{
    const f=queueFixture(),base=await f.queued('original');
    for(const text of ['changed','original','final']){
      const item=(await f.service.queue(thread)).items[0];
      expect(await f.service.actOnQueue(thread,{...base,revision:item.revision,action:'edit',text})).toMatchObject({status:'edited'});
    }
    expect(f.state.updates).toBe(3);expect(f.service.list(thread)[0].text).toBe('final');
    expect(await f.service.actOnQueue(thread,{...base,action:'edit',text:'changed'})).toMatchObject({status:'edited'});
    expect(f.service.list(thread)[0].text).toBe('final');expect(f.state.updates).toBe(3);
  });
  it('checks the revision, expected turn, provenance, and native receipt before dispatching edits',async()=>{
    const f=queueFixture(),base=await f.queued(),action={...base,action:'edit' as const,text:'new text'};
    f.state.activeTurnId='different-turn';await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});f.state.activeTurnId='active-turn';
    await expect(f.service.actOnQueue(thread,{...action,revision:'0'.repeat(64)})).rejects.toMatchObject({status:409});
    await expect(f.service.actOnQueue(other,action)).rejects.toMatchObject({status:409});
    f.remote.queue[0].input=[{type:'text',text:'changed by desktop',text_elements:[]}];
    await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});
    expect((await f.service.queue(thread)).items[0].canEdit).toBe(false);
    expect(f.state.updates).toBe(0);
    const accepted=queueFixture(),acceptedAction=await accepted.queued();
    accepted.remote.items.push({turnId:'active-turn',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'follow up',text_elements:[]}]}});
    await expect(accepted.service.actOnQueue(thread,{...acceptedAction,action:'edit',text:'too late'})).rejects.toMatchObject({status:409});expect(accepted.state.updates).toBe(0);
  });
  it('locks uncertain edits across restart and never retries or starts an unconfirmed input',async()=>{
    const f=queueFixture(),base=await f.queued(),action={...base,action:'edit' as const,text:'uncertain edit'};
    f.state.lostUpdate=true;f.state.skipUpdate=true;
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    f.store.close();const reopened=new CodexDeliveryStore(f.filename);cleanups.unshift(()=>reopened.close());
    const restarted=new CodexDeliveryService({store:reopened,bridge:f.bridge,adapter:f.adapter});
    f.remote.active=false;await restarted.reconcile();
    expect(await restarted.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    expect((await restarted.queue(thread)).items[0]).toMatchObject({canEdit:false,canSteer:false,canDelete:false});
    await expect(restarted.actOnQueue(thread,{...base,action:'delete'})).rejects.toMatchObject({status:409});
    await expect(restarted.actOnQueue(thread,{...action,text:'another edit'})).rejects.toMatchObject({status:409});
    expect(f.state.updates).toBe(1);expect(f.remote.starts).toBe(0);expect(restarted.list(thread)[0].text).toBe('follow up');
    f.remote.queue[0].input=[{type:'text',text:'uncertain edit',text_elements:[]}];
    expect(await restarted.actOnQueue(thread,action)).toMatchObject({status:'edited'});
    expect(restarted.list(thread)[0]).toMatchObject({text:'uncertain edit',status:'queued'});expect(f.state.updates).toBe(1);
  });
  it('recovers a lost acknowledgement only from exact edited native content, including a consumed queue',async()=>{
    const f=queueFixture(),base=await f.queued(),action={...base,action:'edit' as const,text:'confirmed by history'};
    f.state.lostUpdate=true;expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    f.remote.queue=[];
    f.remote.items.push({turnId:'active-turn',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text:'old different text',text_elements:[]}]}});
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    f.remote.items[0].item.content=[{type:'text',text:'confirmed by history',text_elements:[]}];
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'edited'});
    expect(f.service.list(thread)[0]).toMatchObject({text:'confirmed by history',turnId:'active-turn',status:'accepted'});expect(f.state.updates).toBe(1);
  });
  it('keeps mismatched acknowledgements uncertain and permits retry only for explicit pre-dispatch rejection',async()=>{
    const f=queueFixture(),base=await f.queued(),action={...base,action:'edit' as const,text:'safe edit'};
    f.state.rejectUpdate=true;await expect(f.service.actOnQueue(thread,action)).rejects.toMatchObject({status:409});expect(f.service.list(thread)[0].text).toBe('follow up');
    f.state.rejectUpdate=false;f.state.wrongUpdateReceipt=true;f.state.skipUpdate=true;
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});
    expect(await f.service.actOnQueue(thread,action)).toMatchObject({status:'unknown'});expect(f.state.updates).toBe(1);
  });
});
it.each(['groupQueueBlockedMessage','groupSupplyUnavailableMessage'] as const)('keeps the confirmed pool refusal from an authentic native ingress (%s)',async key=>{
 const reason=(await import('../src/shared/brain-inference'))[key];const f=fixture();await f.service.sendLocal(thread,{requestId,text:'local'});
 f.service.observeLocalEvent({method:'item/started',params:{threadId:thread,turnId:'turn',item:{type:'userMessage',clientId:requestId}}});
 f.service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn',status:'failed',error:{message:'unexpected status 409 Conflict: '+reason+', private hidden data, url: http://127.0.0.1:60000/'+'x'.repeat(43)+'/v1/responses'}}}});
 expect(f.store.get(requestId)).toMatchObject({status:'failed',error:reason});
});

it('matches a late user message to its exact completed turn and publishes disconnect uncertainty only for affected sessions',async()=>{
 const f=fixture(),changed=vi.fn();
 const service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter,onChange:changed});
 await service.sendLocal(thread,{requestId,text:'queued'});
 service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'earlier',status:'interrupted'}}});
 service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'target',status:'completed'}}});
 service.observeLocalEvent({method:'item/started',params:{threadId:thread,turnId:'target',item:{type:'userMessage',clientId:requestId}}});
 expect(f.store.get(requestId)?.status).toBe('completed');
 const other=crypto.randomUUID();
 await service.sendLocal(thread,{requestId:other,text:'still pending'});
 changed.mockClear();
 service.observeLocalEvent({method:'butler/connectionClosed',params:{}});
 expect(f.store.get(other)?.status).toBe('delivery_unknown');
 expect(f.store.get(requestId)?.status).toBe('completed');
 expect(changed.mock.calls).toEqual([[thread]]);
});

it('interrupts the expected active turn while a native send is pending, and rejects stale or revoked targets',async()=>{
 const f=fixture(),rpc=f.bridge.request.bind(f.bridge),write=vi.fn();
 let enter!:()=>void,unblock!:()=>void;
 const sending=new Promise<void>(resolve=>{enter=resolve;}),paused=new Promise<void>(resolve=>{unblock=resolve;});
 f.bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
   if(method==='thread/resume'){enter();await paused;}
   if(method==='thread/read')return {thread:{id:thread,status:{type:'active'}}} as T;
   if(method==='thread/turns/list')return {data:[{id:'active',status:'inProgress'}]} as T;
   if(method==='turn/interrupt'){write(params);return {} as T;}
   return rpc<T>(method,params);
 };
 const inFlight=f.service.sendLocal(thread,{requestId,text:'queued'});
 try{
   await sending;
   await expect(f.service.interrupt(thread,'old',()=>{})).rejects.toThrow('已结束或更换');
   await expect(f.service.interrupt(thread,'active',()=>{throw Error('revoked');})).rejects.toThrow('revoked');
   expect(write).not.toHaveBeenCalled();
   expect(await f.service.interrupt(thread,'active',()=>{})).toEqual({accepted:true});
   expect(write.mock.calls).toEqual([[{threadId:thread,turnId:'active'}]]);
 }finally{unblock();await inFlight;}
});

it('recovers the exact stop command without dispatching twice or reading a different session',async()=>{
  const {service,filename}=fixture();
  const id=crypto.randomUUID(),threadId=crypto.randomUUID(),foreign=crypto.randomUUID(),turnId='active-turn';
  let complete!:()=>void;
  const perform=vi.fn(()=>new Promise<void>(done=>{complete=done;}));
  const first=service.submitStop(threadId,turnId,id,perform);
  expect((await service.submitStop(threadId,turnId,id,perform)).status).toBe('unknown');
  expect(service.stopReceipt(foreign,id)).toBeNull();
  await expect(service.submitStop(threadId,'later-turn',id,perform)).rejects.toMatchObject({status:409});
  complete();
  const receipt=await first;
  expect(receipt).toEqual({threadId,turnId,requestId:id,status:'accepted'});
  const reopened=new CodexDeliveryStore(filename);
  try{expect(reopened.stopReceipt(threadId,id)).toEqual(receipt);}finally{reopened.close();}
  expect(perform).toHaveBeenCalledTimes(1);
});

it('finishes an exact daemon turn from a push even if reconciliation is still waiting on history',async()=>{
 const f=fixture();
 await f.service.send(thread,{requestId,text:'daemon'});
 const event={method:'turn/completed',params:{threadId:thread,turn:{id:'turn-original',status:'completed'}}};
 f.service.observeLocalEvent({...event,params:{...event.params,threadId:other}});
 expect(f.store.get(requestId)?.status).toBe('running');
 let signal!:()=>void,finish!:(value:{status:string})=>void;
 const started=new Promise<void>(r=>signal=r),slow=new Promise<{status:string}>(r=>finish=r);
 f.adapter.readTurn=async()=>{signal();return slow};
 const sync=f.service.reconcile();await started;
 f.service.observeLocalEvent(event);
 finish({status:'failed'});await sync;
 expect(f.store.get(requestId)?.status).toBe('completed');
 expect(f.remote.starts).toBe(1);
});

it('keeps a daemon completion received before queue/start responds',async()=>{
 const f=fixture(),request=f.bridge.request.bind(f.bridge);
 f.bridge.request=async<T>(method:string,params:unknown)=>{
  const result=await request<T>(method,params);
  if(method==='thread/queue/start')f.service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn-original',status:'completed'}}});
  return result;
 };
 expect((await f.service.send(thread,{requestId,text:'early'})).status).toBe('completed');
 expect(f.remote.starts).toBe(1);
});

it('skips routine daemon polling, repairs a missed completion and checks immediately after disconnect',async()=>{
 vi.useFakeTimers();
 for(const disconnect of [false,true]){
  const f=fixture();
  await f.service.send(thread,{requestId,text:'daemon'});
  f.remote.status='completed';
  await f.service.reconcile('timer');
  expect(f.store.get(requestId)?.status).toBe('running');
  if(disconnect)f.service.observeLocalEvent({method:'butler/connectionClosed',params:{}});
  else await vi.advanceTimersByTimeAsync(16000);
  await f.service.reconcile('timer');
  expect(f.store.get(requestId)?.status).toBe('completed');
  expect(f.remote.starts).toBe(1);
 }
});

it('does no delivery SQL on idle ticks and wakes for an uncertain submission without replaying it',async()=>{
 vi.useFakeTimers();
 const f=fixture();
 await f.service.reconcile('timer');
 const sql=vi.spyOn(DatabaseSync.prototype,'prepare');
 try{
  for(let i=0;i<30;i++){
   vi.advanceTimersByTime(2000);
   await f.service.reconcile('timer');
  }
  expect(sql).not.toHaveBeenCalled();
 }finally{sql.mockRestore();}
 f.remote.lostAdd=true;
 expect((await f.service.send(thread,{requestId,text:'uncertain'})).status).toBe('delivery_unknown');
 f.remote.ready=false;
 await f.service.reconcile('timer');
 f.remote.ready=true;
 await f.service.reconcile('timer');
 expect(f.store.get(requestId)?.status).toBe('queued');
 await f.service.reconcile('timer');
 expect(f.store.get(requestId)?.status).toBe('running');
 expect([f.remote.adds,f.remote.starts]).toEqual([1,1]);
});

it('uses live push deadlines without rereading the ledger and checks immediately on manual recovery',async()=>{
 vi.useFakeTimers();
 const f=fixture();
 await f.service.send(thread,{requestId,text:'live'});
 await f.service.reconcile('timer');
 vi.advanceTimersByTime(15000);
 await f.service.reconcile('timer');
 const sql=vi.spyOn(DatabaseSync.prototype,'prepare');
 try{
  vi.advanceTimersByTime(13000);
  f.service.observeLocalEvent({method:'item/agentMessage/delta',params:{threadId:thread,turnId:'turn-original',delta:'output'}});
  vi.advanceTimersByTime(3000);
  await f.service.reconcile('timer');
  expect(sql).not.toHaveBeenCalled();
 }finally{sql.mockRestore();}
 f.remote.status='completed';
 await f.service.reconcile();
 expect(f.store.get(requestId)?.status).toBe('completed');
});

it('wakes an idle timer for a saved queue cleanup even when the delivery is already complete',async()=>{
 const f=queueFixture(),action=await f.queued();
 f.store.update(requestId,{status:'completed',turnId:'active-turn'});
 await f.service.reconcile('timer');
 f.store.saveQueueAction({...action,threadId:thread,requestId,status:'steered',turnId:'active-turn',queueCleared:0,message:null});
 await f.service.reconcile('timer');
 expect(f.remote.queue).toHaveLength(0);
 expect(f.state.deletes).toBe(1);
 expect(f.state.steers).toBe(0);
});

it('wakes for the pushed receipt of a local steer whose acknowledgement was lost',async()=>{
 const f=queueFixture();
 await f.service.sendLocal(thread,{requestId,text:'local'});
 f.remote.active=true;f.state.lostSteer=true;
 const {items,activeTurnId}=await f.service.queue(thread);
 const result=await f.service.actOnQueue(thread,{queueId:items[0].id,revision:items[0].revision,expectedTurnId:activeTurnId,action:'steer'});
 expect(result.status).toBe('unknown');
 await f.service.reconcile('timer');
 expect(f.state.deletes).toBe(0);
 f.service.observeLocalEvent({method:'item/started',params:{threadId:thread,turnId:activeTurnId,item:{type:'userMessage',clientId:requestId}}});
 await f.service.reconcile('timer');
 expect([f.state.deletes,f.state.steers,f.remote.starts]).toEqual([1,1,0]);
 expect(f.store.get(requestId)).toMatchObject({turnId:activeTurnId,status:'running'});
});

it('recovers an uncertain queue edit on timer ticks after restart without resending',async()=>{
 const f=queueFixture(),base=await f.queued();
 f.state.lostUpdate=true;f.state.skipUpdate=true;
 await f.service.actOnQueue(thread,{...base,action:'edit',text:'revised'});
 f.store.close();
 const store=new CodexDeliveryStore(f.filename);
 cleanups.unshift(()=>store.close());
 const service=new CodexDeliveryService({store,bridge:f.bridge,adapter:f.adapter});
 await service.reconcile('timer');
 expect(store.get(requestId)?.status).toBe('delivery_unknown');
 f.remote.queue[0].input=[{type:'text',text:'revised',text_elements:[]}];
 await service.reconcile('timer');
 expect(store.get(requestId)).toMatchObject({status:'queued',text:'revised'});
 expect([f.state.updates,f.remote.adds,f.remote.starts]).toEqual([1,1,0]);
});

it('shares one timer status read for multiple messages in the same native turn',async()=>{
 const f=fixture();
 for(const id of [requestId,imageOne]){
  f.store.create(thread,{requestId:id,text:'one turn'});
  f.store.update(id,{status:'running',turnId:'turn-original'});
 }
 let reads=0;
 f.adapter.readTurn=async()=>({status:++reads===1?'completed':'failed'});
 await f.service.reconcile('timer');
 expect(f.store.get(requestId)?.status).toBe('completed');
 expect(f.store.get(imageOne)?.status).toBe('completed');
 expect(reads).toBe(1);
});

it('keeps the timer quiet during live output and completes all the matching inputs from the terminal event',async()=>{
 vi.useFakeTimers();
 const f=fixture();
 await f.service.send(thread,{requestId,text:'daemon'});
 f.store.create(thread,{requestId:imageOne,text:'steer'});
 f.store.update(imageOne,{status:'accepted',turnId:'turn-original'});
 await vi.advanceTimersByTimeAsync(13000);
 f.service.observeLocalEvent({method:'item/agentMessage/delta',params:{threadId:thread,turnId:'turn-original',delta:'output'}});
 f.remote.status='failed';
 await vi.advanceTimersByTimeAsync(3000);await f.service.reconcile('timer');
 expect(f.store.get(requestId)?.status).toBe('running');
 f.service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn-original',status:'completed'}}});
 expect(f.store.get(requestId)?.status).toBe('completed');
 expect(f.store.get(imageOne)?.status).toBe('completed');
});

it('offers static help on a personal resume without changing messages, dispatch count or unrelated threads',async()=>{
 for(const enabled of [true,false]){
  const f=fixture(),rpc=vi.spyOn(f.bridge,'request');
  const service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter,
   guideForThread:id=>enabled&&id===thread?'/example/guide-stdio.js':undefined});
  const text='如何在云舱浏览器打开网页？';
  await service.sendLocal(thread,{requestId,text});
  expect(rpc.mock.calls.map(c=>c[0])).toEqual(['thread/resume','thread/queue/add']);
  const resume=rpc.mock.calls[0][1] as {config?:Record<string,unknown>};
  if(enabled)expect(resume.config).toMatchObject({
   'mcp_servers.cloustra_guide.enabled_tools':['cloustra_help'],
   'mcp_servers.cloustra_guide.omit_tools_from':['deferred','code_mode'],
  });
  else expect(resume.config).toBeUndefined();
  expect(rpc.mock.calls[1][1]).toEqual({threadId:thread,input:[{type:'text',text,text_elements:[]}],clientUserMessageId:requestId});
  expect(f.store.get(requestId)?.text).toBe(text);
 }
});

it('requests the guide only for the routed join, never in the submitted user input',async()=>{
 const f=fixture(),rpc=vi.spyOn(f.bridge,'request');
 const service=new CodexDeliveryService({store:f.store,bridge:f.bridge,adapter:f.adapter,guideForThread:()=>({ordinaryWorkspaceSession:true})});
 const text='你知道Mspace吗';
 await service.sendLocal(thread,{requestId,text});
 expect(rpc.mock.calls[0]).toEqual(['thread/resume',{threadId:thread,excludeTurns:true},{ordinaryWorkspaceSession:true}]);
 expect(rpc.mock.calls[1]).toEqual(['thread/queue/add',{threadId:thread,input:[{type:'text',text,text_elements:[]}],clientUserMessageId:requestId}]);
 expect(f.store.get(requestId)?.text).toBe(text);
});

it.each(['normal','lost','fast','refused'] as const)('resumes via an empty native turn with no message and a single receipt (%s)',async mode=>{
 const {bridge,service,remote,store}=fixture(),rpc=bridge.request.bind(bridge);
 const starts:unknown[]=[];
 bridge.request=async<T>(method:string,params:unknown):Promise<T>=>{
  if(method==='thread/turns/list'){
   expect(params).toEqual({threadId:thread,sortDirection:'desc',itemsView:'notLoaded',limit:1});
   return {data:[{id:'paused',status:'interrupted'}]} as T;
  }
  if(method==='turn/start'){
   starts.push(params);
   if(mode==='lost')throw Error('reply lost');
   if(mode==='refused'&&starts.length===1)throw Object.assign(Error('disconnected'),{delivery:'not-sent'});
   if(mode==='fast')service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn-original',status:'completed'}}});
   return {turn:{id:'turn-original',status:'inProgress'}} as T;
  }
  return rpc<T>(method,params);
 };
 const resume=()=>service.continueTurn(thread,'paused',{requestId},()=>{});
 if(mode==='refused')expect((await resume()).status).toBe('failed');
 const [a,b]=await Promise.all([resume(),resume()]);
 expect(a.status).toBe(mode==='lost'?'delivery_unknown':mode==='fast'?'completed':'running');expect(b).toEqual(a);
 expect(starts).toEqual(Array(mode==='refused'?2:1).fill({threadId:thread,input:[],turnTrigger:'resume_interrupted_task'}));
 expect(remote.starts).toBe(0);expect(remote.adds).toBe(0);
 expect(remote.resumeParams).toMatchObject({threadId:thread,excludeTurns:true});
 expect(service.list(thread)).toEqual([]);expect(store.list(thread,[requestId])).toEqual([]);
 expect(service.hasPendingForArchive(thread)).toBe(mode==='normal'||mode==='refused');
 if(mode==='lost'){await service.reconcile();expect((await resume()).status).toBe('delivery_unknown');expect(starts).toHaveLength(1);}
 else{
  service.observeLocalEvent({method:'turn/completed',params:{threadId:thread,turn:{id:'turn-original',status:'completed'}}});
  expect(service.hasPendingForArchive(thread)).toBe(false);
  expect((await resume()).status).toBe('completed');
 }
});

it('rejects stale, queued, archived or revoked continuations before submitting any input',async()=>{
 const {bridge,adapter,store,remote}=fixture(),rpc=bridge.request.bind(bridge);
 let head={id:'newer',status:'interrupted'},archived=false;
 bridge.request=async<T>(method:string,params:unknown):Promise<T>=>method==='thread/turns/list'?{data:[head]} as T:rpc<T>(method,params);
 const service=new CodexDeliveryService({bridge,adapter,store,isArchived:()=>archived});
 const resume=(check=()=>{})=>service.continueTurn(thread,'paused',{requestId},check);
 await expect(resume()).rejects.toMatchObject({status:409});
 head={id:'paused',status:'completed'};
 await expect(resume()).rejects.toMatchObject({status:409});
 head.status='interrupted';remote.active=true;
 await expect(resume()).rejects.toMatchObject({status:409});
 remote.active=false;remote.queue.push({id:'ahead',clientUserMessageId:'queued'});
 await expect(resume()).rejects.toThrow('排队消息');
 remote.queue=[];let checks=0;
 await expect(resume(()=>{if(++checks===2)throw Error('revoked');})).rejects.toThrow('revoked');
 archived=true;
 await expect(resume()).rejects.toThrow('已归档');
 await expect(service.sendLocal(thread,{requestId,text:'manual'})).rejects.toThrow('已归档');
 expect(store.get(requestId)).toBeNull();expect(remote.adds).toBe(0);
});
