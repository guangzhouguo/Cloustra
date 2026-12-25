import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { AgentStore } from '../src/server/agents/store';
import { HarnessSupervisor } from '../src/server/agents/supervisor';
import { HandoffService, type AgentCodexPort } from '../src/server/agents/handoffs';
import { handoffInput, safeText } from '../src/server/agents/protocol';
import type { DriverFactory, DriverInput } from '../src/server/adapters/harness';
import type { AgentActor } from '../src/shared/agents';
import type { CodexDelivery } from '../src/shared/codex-sync';
const clean:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const c of clean.splice(0))await c();});
function gate<T>(){let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {resolve,promise};}
function fixture(factory?:DriverFactory,path=':memory:'){
 const store=new AgentStore(path),receipts=new Map<string,CodexDelivery>(),sent:unknown[]=[],interrupts:unknown[]=[];let ready=true,archived=false,allowed=true;
 store.setEnabled(true);
 const authorized=(a:AgentActor)=>allowed&&store.enabled()&&store.canWrite(a);
 const harness=new HarnessSupervisor(store,{projectRoot:'.',dataDir:'/tmp/agents-fixture',model:()=> 'deepseek-v4-flash',configured:()=>true,authorized,factory:factory??(async()=>({run:async(input)=>{input.onText?.('正在整理');input.onProgress?.('正在调用：list_sessions');return '最终回答，可交给 Codex';},close:async()=>{}}))});
 const port:AgentCodexPort={status:async()=>({state:ready?'ready':'unavailable',canSend:ready,reason:''}),assertTarget:async()=>{if(archived)throw Error('archived');},submit:async(threadId,request)=>{sent.push(request);const r:CodexDelivery={id:randomUUID(),threadId,...request,status:'accepted',turnId:'confirmed-turn',createdAt:'now',updatedAt:'now',error:null};receipts.set(request.requestId,r);return r;},receipt:(_thread,id)=>receipts.get(id)??null,interrupt:async(...args)=>{interrupts.push(args);}};
 const service=new HandoffService(store,harness,port,authorized);
 let closed=false;const close=async()=>{if(closed)return;closed=true;await service.close();await harness.close();store.close();};clean.push(close);
 const session=harness.create('local',{requestId:randomUUID(),title:'测试'});
 async function completed(){const run=harness.send('local',session.id,{requestId:randomUUID(),text:'请整理'});await expect.poll(()=>store.get('runs',run.id)?.status).toBe('completed');return store.list('messages',session.id).find(m=>m.runId===run.id&&m.role==='assistant'&&m.final)!;}
 async function proposal(){const m=await completed();return service.propose('local',{requestId:randomUUID(),sessionId:session.id,messageId:m.id,targetSessionId:'codex-test',text:m.text,intent:'delegate'});}
 return {store,harness,service,port,session,completed,proposal,sent,receipts,interrupts,close,setReady:(v:boolean)=>ready=v,setArchived:(v:boolean)=>archived=v,setAllowed:(v:boolean)=>allowed=v};
}
it('persists session and run idempotency and rejects changed payloads',async()=>{const f=fixture();const body={requestId:randomUUID(),text:'hello'};const r=f.harness.send('local',f.session.id,body);expect(f.harness.send('local',f.session.id,body).id).toBe(r.id);expect(()=>f.harness.send('local',f.session.id,{...body,text:'changed'})).toThrow('同一请求');await expect.poll(()=>f.store.get('runs',r.id)?.status).toBe('completed');expect(f.store.list('messages',f.session.id).filter(m=>m.role==='user')).toHaveLength(1);});
it('records streamed messages separately from final output and restores only this session context',async()=>{const inputs:DriverInput[]=[];const f=fixture(async()=>({run:async i=>{inputs.push(i);i.onText?.('step text');return 'final text';},close:async()=>{}}));await f.completed();const other=f.harness.create('local',{requestId:randomUUID(),title:'other'});const r=f.harness.send('local',other.id,{requestId:randomUUID(),text:'other prompt'});await expect.poll(()=>f.store.get('runs',r.id)?.status).toBe('completed');expect(inputs[1].referenceHistory).toBe('');await f.completed();expect(inputs[2].referenceHistory).toContain('final text');expect(inputs[2].referenceHistory).not.toContain('other prompt');});
it('requires final source, exact selected text, and rejects secret/path handoffs',async()=>{const f=fixture(),m=await f.completed();const body={requestId:randomUUID(),sessionId:f.session.id,messageId:m.id,targetSessionId:'target',text:'invented',intent:'review'};await expect(f.service.propose('local',body)).rejects.toThrow('原文');f.store.put('messages',{...m,final:false});await expect(f.service.propose('local',{...body,text:m.text})).rejects.toThrow('最终回答');f.store.put('messages',{...m,text:'sk-abcdef123'});await expect(f.service.propose('local',{...body,text:'sk-abcdef123'})).rejects.toThrow('凭据');expect(safeText('/Users/demo/private.txt token=secret')).not.toContain('private.txt');});
it('creates a preview without sending, and concurrent approvals send exactly once',async()=>{const f=fixture(),h=await f.proposal();expect(f.sent).toHaveLength(0);await Promise.all([f.service.approve('local',h.id),f.service.approve('local',h.id)]);await expect.poll(()=>f.sent.length).toBe(1);expect(f.service.get(h.id,'local').status).toBe('delivered');await f.service.approve('local',h.id);expect(f.sent).toHaveLength(1);expect(f.store.db.prepare("SELECT count(*) AS n FROM audit WHERE action='approve'").get()?.n).toBe(1);});
it('deduplicates proposal requests and blocks repeated content with a new id',async()=>{const f=fixture(),m=await f.completed(),body={requestId:randomUUID(),sessionId:f.session.id,messageId:m.id,targetSessionId:'target',text:m.text,intent:'review'};const a=await f.service.propose('local',body),b=await f.service.propose('local',body);expect(a.id).toBe(b.id);await expect(f.service.propose('local',{...body,requestId:randomUUID()})).rejects.toThrow('已向');});
it.each(['parentId','attachments','maxTokens','requiresApproval'])('rejects unsupported or client-controlled field %s',key=>{expect(handoffInput.safeParse({requestId:randomUUID(),sessionId:randomUUID(),messageId:randomUUID(),targetSessionId:'target',text:'hello',intent:'ask',[key]:false}).success).toBe(false);});
it.each([0,4])('rejects invalid hop cap %s',maxHops=>{expect(handoffInput.safeParse({requestId:randomUUID(),sessionId:randomUUID(),messageId:randomUUID(),targetSessionId:'target',text:'hello',intent:'ask',budget:{maxHops}}).success).toBe(false);});
it('rechecks archive, bridge and grants at approval without consuming a draft',async()=>{const f=fixture(),h=await f.proposal();f.setReady(false);await expect(f.service.approve('local',h.id)).rejects.toThrow('未就绪');f.setReady(true);f.setArchived(true);await expect(f.service.approve('local',h.id)).rejects.toThrow('archived');f.setArchived(false);f.setAllowed(false);await expect(f.service.approve('local',h.id)).rejects.toThrow('权限');expect(f.sent).toHaveLength(0);});
it('does not deliver an approval that loses a race to rejection',async()=>{const f=fixture(),h=await f.proposal(),g=gate<void>();f.port.assertTarget=()=>g.promise;const work=f.service.approve('local',h.id);await f.service.action('local',h.id,'reject');g.resolve();await work;expect(f.sent).toHaveLength(0);});
it('keeps unknown delivery terminal even when receipts later appear, never replays',async()=>{const f=fixture(),h=await f.proposal();f.port.submit=async()=>{throw Error('socket disconnected');};await f.service.approve('local',h.id);await expect.poll(()=>f.service.get(h.id,'local').status).toBe('unknown');await f.service.approve('local',h.id);expect(f.service.get(h.id,'local').status).toBe('unknown');});
it('interrupts only the exact turn in the owned receipt',async()=>{const f=fixture(),h=await f.proposal();await f.service.approve('local',h.id);await expect.poll(()=>f.service.get(h.id,'local').status).toBe('delivered');await f.service.action('local',h.id,'cancel');expect(f.interrupts).toEqual([['codex-test','confirmed-turn']]);});
it('expires drafts without sending and delivered waits without replaying',async()=>{const f=fixture(),h=await f.proposal();f.store.put('handoffs',{...h,deadline:Date.now()-1});expect((await f.service.approve('local',h.id)).status).toBe('failed');expect(f.sent).toHaveLength(0);});
it('isolates device ownership even when both devices have write permission',()=>{const f=fixture(),a=`device:${randomUUID()}` as const,b=`device:${randomUUID()}` as const;f.store.grant(a.slice(7),true);f.store.grant(b.slice(7),true);const s=f.harness.create(a,{requestId:randomUUID(),title:'private'});expect(()=>f.harness.session(s.id,b)).toThrow('不存在');expect(f.harness.list(b)).toEqual([]);});
it('cancels queued work without stopping another run and suppresses late results',async()=>{const g=gate<string>();let closed=0;const f=fixture(async()=>({run:()=>g.promise,close:async()=>{closed++;g.resolve('late');}}));const first=f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'first'});await expect.poll(()=>f.store.get('runs',first.id)?.status).toBe('running');const second=f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'second'});await f.harness.stop('local',f.session.id,second.id);expect(closed).toBe(0);await f.harness.stop('local',f.session.id,first.id);expect(f.store.list('messages').filter(m=>m.role==='assistant'&&m.final)).toEqual([]);});
it('returns all event pages without skipping cursor ranges and supports reset',()=>{const f=fixture();for(let i=0;i<230;i++)f.store.event(f.session.id,'test',{i});const first=f.store.events(f.session.id,0),second=f.store.events(f.session.id,first.cursor);expect(first.events).toHaveLength(200);expect(second.events).toHaveLength(30);expect(f.store.events(f.session.id,99999).reset).toBe(true);});
it('recovers running/queued work as interrupted without re-execution',()=>{const dir=mkdtempSync(join(tmpdir(),'agents-recovery-')),path=join(dir,'agents.sqlite');let s=new AgentStore(path);s.put('runs',{id:randomUUID(),requestId:randomUUID(),sessionId:randomUUID(),actor:'local',text:'hello',status:'queued',createdAt:'now',deadline:Date.now()+10000});s.close();s=new AgentStore(path);expect(s.list('runs')[0].status).toBe('interrupted');s.close();rmSync(dir,{recursive:true,force:true});});
it('closes a driver created after cancellation before it sees any prompt',async()=>{const g=gate<Awaited<ReturnType<DriverFactory>>>();let calls=0,closes=0;const f=fixture(()=>g.promise),r=f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'cancel early'});await expect.poll(()=>f.store.get('runs',r.id)?.status).toBe('running');await f.harness.stop('local',f.session.id,r.id);g.resolve({run:async()=>{calls++;return 'bad';},close:async()=>{closes++;}});await expect.poll(()=>closes).toBe(1);expect(calls).toBe(0);});
it('fences queued execution when closure cannot be confirmed',async()=>{let starts=0;const f=fixture(async()=>{starts++;return {run:async()=> 'done',close:async()=>{throw Error('unconfirmed');}};});f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'one'});const second=f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'two'});await expect.poll(()=>f.store.get('runs',second.id)?.status).toBe('interrupted');expect(starts).toBe(1);});
it('does not include future queued prompts when rebuilding session history',async()=>{const g=gate<string>(),inputs:DriverInput[]=[];const f=fixture(async()=>({run:async input=>{inputs.push(input);return inputs.length===1?g.promise:'second result';},close:async()=>{g.resolve('first result');}}));f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'first prompt'});const second=f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'future secret intent'});await expect.poll(()=>inputs.length).toBe(1);expect(inputs[0].referenceHistory).not.toContain('future secret intent');g.resolve('first result');await expect.poll(()=>f.store.get('runs',second.id)?.status).toBe('completed');expect(inputs[1].referenceHistory).toContain('first result');});
it('persists approval drafts and marks attempted handoffs unknown after restart',async()=>{const f=fixture(),h=await f.proposal(),dir=mkdtempSync(join(tmpdir(),'handoff-recovery-')),path=join(dir,'agents.sqlite');let s=new AgentStore(path);s.put('handoffs',h);s.put('handoffs',{...h,id:randomUUID(),status:'delivering'});s.close();s=new AgentStore(path);expect(s.list('handoffs').map(h=>h.status)).toEqual(['pending_approval','unknown']);s.close();rmSync(dir,{recursive:true,force:true});});

it('notifies only committed transactions and drops nested rollback events',()=>{
 const f=fixture(),seen:number[]=[];f.store.changes.on('change',()=>seen.push(f.store.cursor()));const start=f.store.cursor();
 expect(()=>f.store.transaction(()=>{f.store.event(f.session.id,'ghost');throw Error('rollback');})).toThrow('rollback');
 expect(seen).toEqual([]);expect(f.store.cursor()).toBe(start);
 f.store.transaction(()=>{f.store.event(f.session.id,'one');expect(()=>f.store.transaction(()=>{f.store.event(f.session.id,'ghost');throw Error('nested');})).toThrow('nested');f.store.event(f.session.id,'two');expect(seen).toEqual([]);});
 expect(seen).toEqual([start+2,start+2]);expect(f.store.events(f.session.id,start).events.map(e=>e.type)).toEqual(['one','two']);
});
it('rolls back a nested run without starting the driver',async()=>{
 const f=fixture();expect(()=>f.store.transaction(()=>{f.harness.send('local',f.session.id,{requestId:randomUUID(),text:'rollback'});throw Error('rollback');})).toThrow();
 await new Promise<void>(r=>setImmediate(r));expect(f.store.list('runs')).toEqual([]);expect(f.store.list('messages')).toEqual([]);
});
it('returns the same receipt for concurrent create and send requests',async()=>{
 const f=fixture(),create={requestId:randomUUID(),title:'concurrent'},send={requestId:randomUUID(),text:'once'};
 const sessions=await Promise.all([0,1].map(async()=>f.harness.create('local',create)));expect(sessions[0].id).toBe(sessions[1].id);
 const runs=await Promise.all([0,1].map(async()=>f.harness.send('local',sessions[0].id,send)));expect(runs[0].id).toBe(runs[1].id);
 await expect.poll(()=>f.store.get('runs',runs[0].id)?.status).toBe('completed');expect(f.store.list('messages',sessions[0].id).filter(m=>m.role==='user')).toHaveLength(1);
});
it('observes prepared, queued and failed receipts and emits without a view refresh',async()=>{
 const f=fixture(),h=await f.proposal();const submit=f.port.submit;f.port.submit=async(...args)=>{const r={...await submit(...args),status:'submitting' as const,turnId:null};f.receipts.set(h.id,r);return r;};
 await f.service.approve('local',h.id);await expect.poll(()=>f.receipts.has(h.id)).toBe(true);let events=0;f.store.changes.on('change',()=>events++);
 f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'queued'});f.service.observeActive();expect(f.store.get('handoffs',h.id)?.status).toBe('delivered');
 f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'failed'});f.service.observeActive();expect(f.store.get('handoffs',h.id)?.status).toBe('failed');expect(events).toBe(2);
});
it('cancels immediately after approval before the dispatch boundary',async()=>{
 const f=fixture(),h=await f.proposal();await f.service.approve('local',h.id);expect((await f.service.action('local',h.id,'cancel')).notSent).toBe(true);
 await new Promise<void>(r=>setImmediate(r));expect(f.sent).toEqual([]);expect(f.store.get('handoffs',h.id)?.status).toBe('cancelled');
});
it('keeps cancellation requested after RPC ack until an exact interrupted receipt',async()=>{
 const f=fixture(),h=await f.proposal();await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);
 expect((await f.service.action('local',h.id,'cancel')).status).toBe('cancel_requested');f.service.observeActive();expect(f.interrupts).toHaveLength(1);
 f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'interrupted'});f.service.observeActive();expect(f.store.get('handoffs',h.id)?.status).toBe('cancelled');
});
it('retains stop intent until a late exact turn appears, without resubmitting',async()=>{
 const f=fixture(),h=await f.proposal(),g=gate<CodexDelivery>();f.port.submit=()=>g.promise;await f.service.approve('local',h.id);
 await expect.poll(()=>f.store.get('handoffs',h.id)?.dispatchStarted).toBe(true);expect((await f.service.action('local',h.id,'cancel')).status).toBe('cancel_requested');expect(f.interrupts).toEqual([]);
 const r:CodexDelivery={id:randomUUID(),threadId:'codex-test',requestId:h.id,text:h.envelope.text,status:'accepted',turnId:'late-turn',createdAt:'now',updatedAt:'now',error:null};f.receipts.set(h.id,r);g.resolve(r);
 await expect.poll(()=>f.interrupts.length).toBe(1);expect(f.interrupts[0]).toEqual(['codex-test','late-turn']);expect(f.store.get('handoffs',h.id)?.status).toBe('cancel_requested');
});
it.each(['reject','cancel'] as const)('allows a new proposal after an unsent %s, but not after delivery',async action=>{
 const f=fixture(),h=await f.proposal(),body={requestId:randomUUID(),sessionId:h.sessionId,messageId:h.envelope.from.messageId,targetSessionId:h.envelope.to.sessionId,text:h.envelope.text,intent:'ask'};
 await f.service.action('local',h.id,action);const next=await f.service.propose('local',body);expect(next.id).not.toBe(h.id);await f.service.approve('local',next.id);await expect.poll(()=>f.sent.length).toBe(1);
 await expect(f.service.propose('local',{...body,requestId:randomUUID()})).rejects.toThrow('已向');
});
it.each(['~/work/secret.txt','ghp_abcdefghijklmnop','xoxb-123456-secret','AKIAABCDEFGHIJKLMNOP','https://user:secret@example.com/path','file:///Volumes/secret.txt','-----BEGIN RSA PRIVATE KEY-----\nprivate material\n-----END RSA PRIVATE KEY-----'])('redacts common sensitive format %s',value=>{expect(safeText(value)).not.toContain(value);});

async function finalReply(f:ReturnType<typeof fixture>){
 const h=await f.proposal();await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);
 f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'completed'});
 const turn={threadId:'codex-test',turnId:'confirmed-turn',status:'completed',items:[{id:'exact-final',turnId:'confirmed-turn',role:'assistant' as const,kind:'agentMessage',assistantPhase:'final' as const,text:'这是 Codex 的最终分析。',timestamp:null}]};
 f.port.readTurn=async()=>turn;f.service.observeActive();await expect.poll(()=>f.store.get('replies',h.id)?.status).toBe('pending_approval');return {h,turn,reply:f.store.get('replies',h.id)!};
}
it('discovers an exact final reply without running DSH, then enqueues once after concurrent human approval',async()=>{
 const inputs:DriverInput[]=[],f=fixture(async()=>({run:async input=>{inputs.push(input);return '最终分析';},close:async()=>{}}));const {h,reply}=await finalReply(f);
 expect(f.store.list('runs')).toHaveLength(1);f.service.view(h.sessionId,'local');f.service.observeActive();expect(f.store.list('runs')).toHaveLength(1);
 const body={requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text};
 const [a,b]=await Promise.all([f.service.replies.approve('local',h.id,body),f.service.replies.approve('local',h.id,body)]);expect(a.runId).toBe(b.runId);
 await expect.poll(()=>f.store.get('runs',a.runId!)?.status).toBe('completed');expect(f.store.list('runs')).toHaveLength(2);expect(inputs[1].text).toContain('外部参考资料');expect(inputs[1].text).toContain('exact-final');
 expect(f.store.get('runs',a.runId!)?.source).toEqual(reply.source);
 await expect(f.service.replies.approve('local',h.id,{...body,text:'不同内容'})).rejects.toThrow('同一请求');
 const m=f.store.list('messages').find(m=>m.runId===a.runId&&m.role==='assistant')!;
 await expect(f.service.propose('local',{requestId:randomUUID(),sessionId:h.sessionId,messageId:m.id,targetSessionId:'other',text:m.text,intent:'ask'})).rejects.toThrow('一次人工往返');
});
it.each(['thread','turn','message-turn','commentary','tool','question','multiple','attachment','secret','inProgress'])('does not create a reply from ambiguous or untrusted %s output',async problem=>{
 const f=fixture(),h=await f.proposal();await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'completed'});
 const item:any={id:'final',turnId:'confirmed-turn',role:'assistant',kind:'agentMessage',assistantPhase:'final',text:'reply',timestamp:null};const turn:any={threadId:'codex-test',turnId:'confirmed-turn',status:'completed',items:[item]};
 if(problem==='thread')turn.threadId='neighbor';if(problem==='turn')turn.turnId='neighbor';if(problem==='message-turn')item.turnId='neighbor';if(problem==='commentary')item.assistantPhase='commentary';if(problem==='tool')item.role='tool';if(problem==='question')item.asyncQuestions=[{}];if(problem==='multiple')turn.items.push({...item,id:'another'});if(problem==='attachment')item.hasUnshownAttachments=true;if(problem==='secret')item.text='ghp_secretvalue';if(problem==='inProgress')turn.status='inProgress';
 let reads=0;f.port.readTurn=async()=>{reads++;return turn;};f.service.observeActive();await new Promise<void>(r=>setImmediate(r));expect(reads).toBe(1);expect(f.store.list('replies')).toEqual([]);expect(f.store.list('runs')).toHaveLength(1);
 f.service.observeActive();expect(reads).toBe(1);f.store.put('handoffs',{...f.store.get('handoffs',h.id)!,replyDeadline:Date.now()-1});f.service.observeActive();expect(f.store.get('handoffs',h.id)?.replyCheck).toBe('unavailable');
});
it.each(['text','messageId','receipt','expired'])('invalidates a preview when its %s changes before approval',async change=>{
 const f=fixture(),{h,reply,turn}=await finalReply(f);
 if(change==='text')turn.items[0].text='changed';if(change==='messageId')turn.items[0].id='different';if(change==='receipt')f.receipts.set(h.id,{...f.receipts.get(h.id)!,turnId:'other'});if(change==='expired')f.store.put('replies',{...reply,deadline:Date.now()-1});
 const result=await f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text});expect(result.status).toBe('invalid');expect(f.store.list('runs')).toHaveLength(1);
});
it('rejects a reply or revoked approval while source validation is pending',async()=>{
 const f=fixture(),{h,reply,turn}=await finalReply(f),g=gate<typeof turn>();f.port.readTurn=()=>g.promise;
 const work=f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text});f.setAllowed(false);g.resolve(turn);await expect(work).rejects.toThrow('权限');expect(f.store.list('runs')).toHaveLength(1);
 f.setAllowed(true);f.service.replies.reject('local',h.id);await expect(f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text})).rejects.toThrow('已处理');
});
it('respects the single-hop budget even after Codex completes',async()=>{
 const f=fixture(),h=await f.proposal();f.store.put('handoffs',{...h,envelope:{...h.envelope,budget:{...h.envelope.budget,maxHops:1}}});await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'completed'});let reads=0;f.port.readTurn=async()=>{reads++;throw Error('should not read');};f.service.observeActive();expect(reads).toBe(0);expect(f.store.get('handoffs',h.id)?.replyCheck).toBe('unavailable');
});
it('persists default-off opt-in and a forwarded reply across restart without enqueueing it again',async()=>{
 const f=fixture(),{h,reply}=await finalReply(f),dir=mkdtempSync(join(tmpdir(),'reply-recovery-')),path=join(dir,'agents.sqlite');
 let store=new AgentStore(path);expect(store.enabled()).toBe(false);store.setEnabled(true);store.put('sessions',f.session);store.put('handoffs',{...h,status:'completed',turnId:reply.source.turnId});store.put('replies',{...reply,status:'forwarded',runId:'old-run'});store.put('runs',{id:'old-run',requestId:randomUUID(),sessionId:h.sessionId,actor:'local',status:'queued',text:reply.text,createdAt:'now',deadline:Date.now()+180000,source:reply.source});store.close();
 store=new AgentStore(path);expect(store.enabled()).toBe(true);expect(store.get('replies',h.id)?.status).toBe('forwarded');expect(store.get('runs','old-run')?.status).toBe('interrupted');store.close();rmSync(dir,{recursive:true,force:true});
});
it('approves a legacy pending draft without new dispatch fields and permits retry only for definitely unsent receipts',async()=>{
 const f=fixture(),draft=await f.proposal(),{dispatchStarted,notSent,...legacy}=draft;f.store.put('handoffs',legacy);
 await f.service.approve('local',legacy.id);await expect.poll(()=>f.sent.length).toBe(1);
 f.receipts.set(legacy.id,{...f.receipts.get(legacy.id)!,turnId:null,queueId:null,status:'failed'});f.service.observeActive();
 // A previously confirmed turn is incompatible with a later no-turn receipt; never erase its identity.
 expect(f.store.get('handoffs',legacy.id)?.turnId).toBe('confirmed-turn');expect(f.store.get('handoffs',legacy.id)?.notSent).toBe(false);
 const fresh={...draft,id:randomUUID(),fingerprint:'separate',status:'delivering' as const,dispatchStarted:true,notSent:false};f.store.put('handoffs',fresh);
 f.receipts.set(fresh.id,{...f.receipts.get(legacy.id)!,requestId:fresh.id});f.service.observeActive();expect(f.store.get('handoffs',fresh.id)?.notSent).toBe(true);
});
it('allows a new request after delivery confirms failure before any submission',async()=>{
 const f=fixture(),h=await f.proposal();f.port.submit=async(threadId,request)=>{const r:CodexDelivery={id:randomUUID(),threadId,...request,status:'failed',turnId:null,queueId:null,createdAt:'now',updatedAt:'now',error:null};f.receipts.set(request.requestId,r);return r;};
 await f.service.approve('local',h.id);await expect.poll(()=>f.store.get('handoffs',h.id)?.status).toBe('failed');expect(f.store.get('handoffs',h.id)?.notSent).toBe(true);
 const retry=await f.service.propose('local',{requestId:randomUUID(),sessionId:h.sessionId,messageId:h.envelope.from.messageId,targetSessionId:h.envelope.to.sessionId,text:h.envelope.text,intent:'ask'});expect(retry.status).toBe('pending_approval');expect(retry.id).not.toBe(h.id);
});

it('fences an in-flight reply approval immediately when shutdown begins, before other dispatches drain',async()=>{
 const f=fixture(),{h,reply,turn}=await finalReply(f),second=await f.proposal(),delivery=gate<CodexDelivery>(),read=gate<typeof turn>();
 f.port.submit=()=>delivery.promise;await f.service.approve('local',second.id);await expect.poll(()=>f.store.get('handoffs',second.id)?.dispatchStarted).toBe(true);
 let reading=false;f.port.readTurn=()=>{reading=true;return read.promise;};
 const approval=f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text}).then(()=>false,()=>true);
 await expect.poll(()=>reading).toBe(true);const closing=f.service.close();read.resolve(turn);
 try{expect(await approval).toBe(true);expect(f.store.list('runs')).toHaveLength(2);}
 finally{delivery.resolve({id:randomUUID(),threadId:'codex-test',requestId:second.id,text:second.envelope.text,status:'failed',turnId:null,queueId:null,createdAt:'now',updatedAt:'now',error:null});await closing;}
});
it('rechecks authorization after slow driver initialization before a returned reply reaches the model',async()=>{
 const driver=gate<Awaited<ReturnType<DriverFactory>>>();let prompts=0,closes=0,calls=0;
 const f=fixture(async()=>{calls++;return calls===1?{run:async()=> 'source answer',close:async()=>{}}:driver.promise;});const {h,reply}=await finalReply(f);
 const approved=await f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text});await expect.poll(()=>calls).toBe(2);
 f.setAllowed(false);driver.resolve({run:async()=>{prompts++;return 'must not execute';},close:async()=>{closes++;}});
 await expect.poll(()=>closes).toBe(1);expect(prompts).toBe(0);expect(f.store.get('runs',approved.runId!)?.status).toBe('interrupted');
});
it.each(['inProgress','interrupted','failed'] as const)('rejects a final message whose native turn status contradicts completed: %s',async turnStatus=>{
 const f=fixture(),{h,reply,turn}=await finalReply(f);Object.assign(turn.items[0],{turnStatus});
 const result=await f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text});
 expect(result.status).toBe('invalid');expect(f.store.list('runs')).toHaveLength(1);
});
it('consumes a reply once even when concurrent approvals use different request IDs',async()=>{
 const f=fixture(),{h,reply}=await finalReply(f),body={messageId:reply.source.messageId,revision:reply.revision,text:reply.text};
 const attempts=await Promise.allSettled([randomUUID(),randomUUID()].map(requestId=>f.service.replies.approve('local',h.id,{...body,requestId})));
 expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(attempts.filter(r=>r.status==='rejected')).toHaveLength(1);
 const run=f.store.get('replies',h.id)!.runId!;await expect.poll(()=>f.store.get('runs',run)?.status).toBe('completed');expect(f.store.list('runs')).toHaveLength(2);
});
it('honors rejection while a reply approval is awaiting the exact native message',async()=>{
 const f=fixture(),{h,reply,turn}=await finalReply(f),read=gate<typeof turn>();let reading=false;f.port.readTurn=()=>{reading=true;return read.promise;};
 const approval=f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text}).then(()=>false,()=>true);
 await expect.poll(()=>reading).toBe(true);f.service.replies.reject('local',h.id);read.resolve(turn);
 expect(await approval).toBe(true);expect(f.store.get('replies',h.id)?.status).toBe('rejected');expect(f.store.list('runs')).toHaveLength(1);
});
it('cancels a queued return without starting its model or replaying the approved card',async()=>{
 const gateRun=gate<string>();let calls=0;const f=fixture(async()=>({run:async()=>++calls===1?'source':gateRun.promise,close:async()=>{if(calls>1)gateRun.resolve('late');}}));const {h,reply}=await finalReply(f);
 f.harness.send('local',h.sessionId,{requestId:randomUUID(),text:'occupy worker'});await expect.poll(()=>calls).toBe(2);
 const body={requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text};const approved=await f.service.replies.approve('local',h.id,body);
 expect(f.store.get('runs',approved.runId!)?.status).toBe('queued');await f.harness.stop('local',h.sessionId,approved.runId!);gateRun.resolve('finished');
 await expect.poll(()=>f.store.list('runs').filter(r=>r.status==='completed').length).toBe(2);
 expect(calls).toBe(2);expect((await f.service.replies.approve('local',h.id,body)).runId).toBe(approved.runId);expect(f.store.get('runs',approved.runId!)?.status).toBe('cancelled');
});
it('rolls back reply approval, run, receipt and notifications together before retrying explicitly',async()=>{
 const f=fixture(),{h,reply}=await finalReply(f),receipt=f.store.receipt.bind(f.store),cursor=f.store.cursor(),body={requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text};let notifications=0;
 f.store.changes.on('change',()=>notifications++);f.store.receipt=(...args)=>{if(args[3]==='replies')throw Error('simulated disk write failure');return receipt(...args);};
 await expect(f.service.replies.approve('local',h.id,body)).rejects.toThrow('disk write');await new Promise<void>(r=>setImmediate(r));
 expect(f.store.get('replies',h.id)?.status).toBe('pending_approval');expect(f.store.list('runs')).toHaveLength(1);expect(f.store.cursor()).toBe(cursor);expect(notifications).toBe(0);
 f.store.receipt=receipt;const approved=await f.service.replies.approve('local',h.id,body);await expect.poll(()=>f.store.get('runs',approved.runId!)?.status).toBe('completed');expect(f.store.list('runs')).toHaveLength(2);
});
it.each(['pending_approval','running','cancelled'] as const)('recovers real persisted approval receipts after restart from %s without replay',async state=>{
 const dir=mkdtempSync(join(tmpdir(),'phase3-durable-')),snapshot=join(dir,'snapshot.sqlite'),answer=gate<string>();let calls=0;
 const f=fixture(async()=>({run:async()=>++calls===1?'source':answer.promise,close:async()=>{if(calls>1)answer.resolve('late');}})),{h,reply,turn}=await finalReply(f);
 const body={requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text};let runId:string|undefined;
 if(state!=='pending_approval'){
  runId=(await f.service.replies.approve('local',h.id,body)).runId!;await expect.poll(()=>calls).toBe(2);
  if(state==='cancelled')await f.harness.stop('local',h.sessionId,runId);
 }
 // Snapshot committed SQLite state as if the process disappeared, including real request receipts.
 f.store.db.prepare('VACUUM INTO ?').run(snapshot);const delivery=f.receipts.get(h.id)!;await f.close();
 let restartedPrompts=0;const restarted=fixture(async()=>({run:async()=>{restartedPrompts++;return 'manual return';},close:async()=>{}}),snapshot);
 try{
  restarted.receipts.set(h.id,delivery);restarted.port.readTurn=async()=>turn;restarted.service.observeActive();restarted.service.view(h.sessionId,'local');await new Promise<void>(r=>setImmediate(r));
  expect(restartedPrompts).toBe(0);expect(restarted.sent).toEqual([]);
  const resumed=await restarted.service.replies.approve('local',h.id,body);
  if(state==='pending_approval'){await expect.poll(()=>restarted.store.get('runs',resumed.runId!)?.status).toBe('completed');expect(restartedPrompts).toBe(1);}
  else{expect(resumed.runId).toBe(runId);expect(restarted.store.get('runs',runId!)?.status).toBe(state==='running'?'interrupted':'cancelled');expect(restartedPrompts).toBe(0);}
  await expect(restarted.service.replies.approve('local',h.id,{...body,requestId:randomUUID()})).rejects.toThrow('已处理');
 }finally{await restarted.close();rmSync(dir,{recursive:true,force:true});}
});
it('preserves a completed receipt when an interrupt acknowledgement arrives late, without automatically returning the reply',async()=>{
 const f=fixture(),h=await f.proposal(),ack=gate<void>();await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);
 f.port.interrupt=()=>ack.promise;const cancel=f.service.action('local',h.id,'cancel');
 f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'completed'});f.port.readTurn=async()=>({threadId:'codex-test',turnId:'confirmed-turn',status:'completed',items:[{id:'final-after-stop',turnId:'confirmed-turn',turnStatus:'completed',role:'assistant',kind:'agentMessage',assistantPhase:'final',text:'completed before interrupt',timestamp:null}]});
 f.service.observeActive();ack.resolve();expect((await cancel).status).toBe('completed');await expect.poll(()=>f.store.get('replies',h.id)?.status).toBe('pending_approval');expect(f.store.list('runs')).toHaveLength(1);
});
it('keeps attempted handoffs unknown after crash even if a completed receipt later appears',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'phase3-unknown-')),snapshot=join(dir,'snapshot.sqlite'),f=fixture(),h=await f.proposal();await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);
 const delivery={...f.receipts.get(h.id)!,status:'completed' as const};f.store.db.prepare('VACUUM INTO ?').run(snapshot);await f.close();
 const restarted=fixture(undefined,snapshot);try{let reads=0;restarted.receipts.set(h.id,delivery);restarted.port.readTurn=async()=>{reads++;throw Error('must not infer recovery');};restarted.service.observeActive();
  expect(restarted.service.get(h.id,'local').status).toBe('unknown');expect(restarted.store.list('replies')).toEqual([]);expect(reads).toBe(0);expect(restarted.sent).toEqual([]);
 }finally{await restarted.close();rmSync(dir,{recursive:true,force:true});}
});
it('rejects preflight approvals after shutdown without reading the closed database',async()=>{
 const f=fixture(),{h,reply}=await finalReply(f),target=gate<void>();let preflight=false;f.port.assertTarget=()=>{preflight=true;return target.promise;};
 const approval=f.service.replies.approve('local',h.id,{requestId:randomUUID(),messageId:reply.source.messageId,revision:reply.revision,text:reply.text}).then(()=>null,error=>error);
 await expect.poll(()=>preflight).toBe(true);await f.close();target.resolve();expect(await approval).toMatchObject({status:403});
 await expect(f.service.replies.approve('local',h.id,{})).rejects.toMatchObject({status:403});await expect(f.service.approve('local',h.id)).rejects.toMatchObject({status:403});
});
it.each(['safe final','ghp_privatevalue'])('discards in-flight discovery when the experiment is disabled: %s',async text=>{
 const f=fixture(),h=await f.proposal();await f.service.approve('local',h.id);await expect.poll(()=>f.sent.length).toBe(1);f.receipts.set(h.id,{...f.receipts.get(h.id)!,status:'completed'});
 const turn={threadId:'codex-test',turnId:'confirmed-turn',status:'completed',items:[{id:'final',turnId:'confirmed-turn',turnStatus:'completed' as const,role:'assistant' as const,kind:'agentMessage',assistantPhase:'final' as const,text,timestamp:null}]},read=gate<typeof turn>();f.port.readTurn=()=>read.promise;
 f.service.observeActive();f.store.setEnabled(false);read.resolve(turn);await new Promise<void>(r=>setImmediate(r));
 expect(f.store.list('replies')).toEqual([]);expect(f.store.get('handoffs',h.id)?.replyCheck).toBe('waiting');expect(f.store.list('runs')).toHaveLength(1);
});

it('does not query idle handoffs on every delivery tick, but wakes on a new proposal and expires it',async()=>{
 const {vi}=await import('vitest');
 const {service,store,proposal}=fixture();
 service.observeActive();
 const query=vi.spyOn(store.db,'prepare');
 try{
  for(let i=0;i<30;i++)service.observeActive();
  expect(query).not.toHaveBeenCalled();
  const handoff=await proposal();
  store.put('handoffs',{...handoff,deadline:Date.now()-10});
  service.observeActive();
  expect(store.get('handoffs',handoff.id)?.status).toBe('failed');
  service.observeActive();query.mockClear();service.observeActive();
  expect(query).not.toHaveBeenCalled();
 }finally{query.mockRestore();}
});
