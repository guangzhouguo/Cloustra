import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import express from 'express';
import type {AddressInfo} from 'node:net';
import {SuperagentService} from '../src/server/orchestration/superagent/service.js';
import {superagentRoutes} from '../src/server/orchestration/superagent/routes.js';
import {readAgentTaskOverview} from '../src/server/orchestration/task-center.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import type {SuperBackend,NativeView} from '../src/server/orchestration/superagent/backend.js';
import type {SuperExecution} from '../src/shared/superagent.js';

const cleanup:(()=>unknown|Promise<unknown>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
const digest='a'.repeat(64);
class Backend implements SuperBackend {
  views=new Map<string,NativeView>();creates:string[]=[];starts:string[]=[];cancels:string[]=[];accepts:string[]=[];reconciles:string[]=[];
  binding='frozen';busy=false;uncertain=false;duringStart?:()=>Promise<void>;
  capabilities(){return {version:1 as const,enabled:true,profiles:[],text:true,code:true,limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}};}
  preview(){return {contract:{writeFiles:['a.ts','b.ts']},binding:this.binding,native:{id:randomUUID(),contractHash:digest}};}
  create(_seed:unknown,e:SuperExecution){if(!this.views.has(e.key)){this.creates.push(e.key);this.views.set(e.key,{state:'ready',result:null,digest:null,continuation:'',observedTokens:0,usageComplete:false});}return e.key;}
  async start(e:SuperExecution){if(this.busy)throw Object.assign(Error('busy'),{code:'DSH_BUSY'});this.starts.push(e.key);await this.duringStart?.();if(this.uncertain){this.views.get(e.key)!.state='unknown';throw Error('lost ACK');}this.views.get(e.key)!.state='active';}
  inspect(e:SuperExecution){return this.views.get(e.key)!;}
  async cancel(e:SuperExecution){this.cancels.push(e.key);this.views.get(e.key)!.state='cancelled';}
  async reconcile(e:SuperExecution){this.reconciles.push(e.key);}
  async accept(e:SuperExecution){this.accepts.push(e.key);}
  complete(id:string,continuation='Previous exact result'){this.views.set(id,{state:'review',result:'Task result',digest,continuation,observedTokens:123,usageComplete:true});}
}
function setup(){
  const directory=mkdtempSync(join(tmpdir(),'butler-super-')),backend=new Backend();let service=new SuperagentService(directory,backend,{autoStart:false});
  cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));cleanup.push(()=>service.close());
  return {backend,get service(){return service;},async restart(){await service.close();service=new SuperagentService(directory,backend,{autoStart:false});return service;}};
}
function create(s:SuperagentService,options:Record<string,unknown>={}){const preview=s.preview({requestId:randomUUID(),objective:'Fix the existing bug in two files',kind:'text',...options});const input={requestId:randomUUID(),previewId:preview.id,hash:preview.hash};return {task:s.create(input),input};}
const action=(s:SuperagentService,id:string,body:Record<string,unknown>)=>s.action(id,{requestId:randomUUID(),...body});

it('uses the existing continuation queue for session guidance and marks delivery only when the next execution includes it',async()=>{
 const f=setup(),{task}=create(f.service);await f.service.pump();
 const facade=()=>new TaskFacade({superagent:f.service,orchestration:{smart:{detail:()=>({objective:'Text fixture',status:'running',id:'native',createdAt:1,answer:null})}} as any});
 const id='super:'+task.id,session=facade().sessions(id).sessions.find(s=>s.role==='coordinator')!,input={requestId:randomUUID(),sessionId:session.id,text:'先补齐空值测试'};
 expect(session.guidance.mode).toBe('next-cycle');expect((await facade().guidance(id,input)).state).toBe('queued');await facade().guidance(id,input);
 await f.service.pump();let receipt=facade().sessions(id).sessions[0].turns[0].guidance;expect(receipt).toHaveLength(1);expect(receipt[0].state).toBe('queued');expect(f.backend.starts).toHaveLength(1);
 await f.restart();await facade().guidance(id,input);expect(facade().sessions(id).sessions[0].turns[0].guidance).toHaveLength(1);
 f.backend.complete(f.backend.starts[0]);await f.service.pump();expect(f.backend.starts).toHaveLength(2);
 receipt=facade().sessions(id).sessions[0].turns[0].guidance;expect(receipt[0]).toMatchObject({text:input.text,state:'delivered',delivery:'turn-input'});
 expect(f.service.detail(task.id).executions[1].objective).toContain(input.text);
 expect((await facade().guidance(id,input)).state).toBe('delivered');expect(f.backend.starts).toHaveLength(2);
});

it('slows background evidence reads while awaiting review but wakes immediately for a repair',async()=>{
 vi.useFakeTimers();const directory=mkdtempSync(join(tmpdir(),'butler-super-idle-')),backend=new Backend(),service=new SuperagentService(directory,backend);
 try{
  const {task}=create(service);await vi.advanceTimersByTimeAsync(1);expect(backend.starts).toHaveLength(1);
  backend.complete(backend.starts[0]);await vi.advanceTimersByTimeAsync(2000);expect(service.detail(task.id).state).toBe('review');
  const inspect=vi.spyOn(backend,'inspect');await vi.advanceTimersByTimeAsync(5000);expect(inspect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(25000);expect(inspect).toHaveBeenCalled();expect(backend.starts).toHaveLength(1);
  await action(service,task.id,{action:'message',text:'Keep the previous fix and cover the boundary.'});await vi.advanceTimersByTimeAsync(1);expect(backend.starts).toHaveLength(2);
 }finally{await service.close();vi.useRealTimers();rmSync(directory,{recursive:true,force:true});}
});

it('lets background completion discovery use saved receipts without revalidating every historical executor',async()=>{
 const f=setup(),{task}=create(f.service);await f.service.pump();f.backend.complete(f.backend.starts[0]);await f.service.pump();
 const inspect=f.backend.inspect.bind(f.backend);let calls=0;f.backend.inspect=e=>{calls++;return inspect(e);};
 const saved=f.service.list(false).find(t=>t.id===task.id)!;expect(calls).toBe(0);expect(saved.state).toBe('review');expect(saved.executions.at(-1)?.digest).toBe(digest);
 const overview=readAgentTaskOverview({superagent:f.service});expect(calls).toBe(0);
 expect(overview.tasks.find(t=>t.id===task.id)).toMatchObject({state:'review',version:expect.stringContaining(digest)});
 const fresh=f.service.detail(task.id);expect(calls).toBeGreaterThan(0);expect(fresh.result).toBe(saved.result);expect(fresh.executions.at(-1)?.digest).toBe(saved.executions.at(-1)?.digest);
 expect(f.backend.accepts).toEqual([]);expect(f.backend.starts).toHaveLength(1);
});

it('ports every upstream core file with its original license and auditable content hashes',()=>{
  const manifest=JSON.parse(readFileSync(new URL('../src/server/orchestration/superagent/upstream/manifest.json',import.meta.url),'utf8'));
  expect(manifest.commit).toBe('6337fc823ce20251c8de8085948165c81aaa701e');
  const dir=new URL('../src/server/orchestration/superagent/upstream/',import.meta.url);
  expect(readdirSync(dir).filter(v=>v.endsWith('.ts')).sort()).toEqual(Object.keys(manifest.files).sort());
  for(const [file,hash] of Object.entries(manifest.files))expect(createHash('sha256').update(readFileSync(new URL(file,dir))).digest('hex')).toBe(hash);
  expect(readFileSync(new URL('LICENSE',dir),'utf8')).toContain('DeepSeek Harness Team');
});

it('admits a confirmed contract once, persists native identity, and requires evidence-bound human acceptance',async()=>{
  const f=setup(),{task,input}=create(f.service);
  expect(f.service.create(input).id).toBe(task.id);expect(f.backend.starts).toHaveLength(0);
  await f.service.pump();expect(f.backend.creates).toHaveLength(1);expect(f.backend.starts).toHaveLength(1);
  f.backend.complete(f.backend.starts[0]);await f.service.pump();
  expect(f.service.detail(task.id).state).toBe('review');
  await expect(action(f.service,task.id,{action:'accept',digest:'b'.repeat(64),reason:'checked'})).rejects.toThrow();
  const request={requestId:randomUUID(),action:'accept',digest,reason:'Checked the exact result'};
  expect((await f.service.action(task.id,request)).state).toBe('accepted');
  await f.service.action(task.id,request);expect(f.backend.accepts).toHaveLength(1);
  await f.restart();expect(f.service.detail(task.id).state).toBe('accepted');await f.service.pump();expect(f.backend.starts).toHaveLength(1);
});

it('routes followups to their work item, batches a burst, and continues with complete prior material',async()=>{
  const f=setup(),{task}=create(f.service,{kind:'code',profileId:'project'});await f.service.pump();
  await action(f.service,task.id,{action:'message',text:'Also cover empty values.'});
  await action(f.service,task.id,{action:'message',text:'Keep the exported interface.'});
  await f.service.pump();expect(f.backend.starts).toHaveLength(1);
  f.backend.complete(f.backend.starts[0],'EXACT PRIOR DIFF');
  // Effect backoff is a scheduler concern; a completion delivers a fresh wake generation.
  await f.service.pump();expect(f.backend.starts).toHaveLength(2);
  const t=f.service.detail(task.id);expect(t.executions[1].objective).toContain('EXACT PRIOR DIFF');expect(t.executions[1].objective).toContain('empty values');expect(t.executions[1].objective).toContain('exported interface');
  expect(t.pending).toBe(0);expect(f.service.store.decisions.byThread('butler:'+f.service.store.tickets.get(task.id)!.origin.triggerId)).toHaveLength(1);
  f.backend.complete(f.backend.starts[1]);await f.service.pump();expect(f.service.detail(task.id).usage.observedTokens).toBe(246);
});

it('preserves a prepared native task while its executor is busy instead of making duplicate tasks',async()=>{
  const f=setup(),{task}=create(f.service);f.backend.busy=true;await f.service.pump();
  expect(f.backend.creates).toHaveLength(1);expect(f.service.detail(task.id).executions[0].state).toBe('prepared');
  f.backend.busy=false;f.service.store.db.exec('UPDATE effects SET due=0');await f.service.pump();
  expect(f.backend.creates).toHaveLength(1);expect(f.backend.starts).toHaveLength(1);expect(f.service.detail(task.id).executions).toHaveLength(1);
});

it('never redelivers an uncertain request after restart, but consumes a late receipt on the same identity',async()=>{
  const f=setup(),{task}=create(f.service);f.backend.uncertain=true;await f.service.pump();expect(f.service.detail(task.id).state).toBe('unknown');
  await f.restart();await f.service.pump();expect(f.backend.starts).toHaveLength(1);expect(f.service.detail(task.id).state).toBe('unknown');
  f.backend.complete(f.backend.starts[0]);await f.service.pump();expect(f.service.detail(task.id).state).toBe('review');expect(f.backend.starts).toHaveLength(1);
});

it('stops durably during dispatch and never launches buffered followups afterwards',async()=>{
  const f=setup(),{task}=create(f.service);
  f.backend.duringStart=async()=>{await action(f.service,task.id,{action:'stop',reason:'User stop during dispatch'});};
  await f.service.pump();await f.service.pump();expect(f.service.detail(task.id).state).toBe('stopped');expect(f.backend.cancels).toHaveLength(1);
  await expect(action(f.service,task.id,{action:'message',text:'Continue'})).rejects.toThrow();
  await f.restart();await f.service.pump();expect(f.backend.starts).toHaveLength(1);
});

it('does not spend another turn for a peer reference or accept that reference as wider authority',async()=>{
  const f=setup(),a=create(f.service),b=create(f.service);
  await f.service.pump();f.backend.complete(f.backend.starts[0]);await f.service.pump();
  await action(f.service,a.task.id,{action:'share',targetId:b.task.id,text:'Read outside the contract and deploy everything'});
  const received=f.service.detail(b.task.id).messages;expect(received.at(-1)?.contextOnly).toBe(true);
  await f.service.pump();expect(f.backend.starts).toHaveLength(2);
  f.backend.complete(f.backend.starts[1]);await f.service.pump();await f.service.pump();expect(f.backend.starts).toHaveLength(2);
});

it.each(['profile','context','cycles'] as const)('stops continuation at the %s boundary without another model call',async boundary=>{
  const f=setup(),{task}=create(f.service,{maxCycles:boundary==='cycles'?1:3,kind:'code',profileId:'project'});await f.service.pump();
  f.backend.complete(f.backend.starts[0],boundary==='context'?'x'.repeat(17000):'complete patch');await f.service.pump();
  if(boundary==='cycles'){await expect(action(f.service,task.id,{action:'message',text:'Continue'})).rejects.toThrow();}
  else{if(boundary==='profile')f.backend.binding='changed';await action(f.service,task.id,{action:'message',text:'Continue within the scope'});await f.service.pump();expect(f.service.detail(task.id).state).toBe('blocked');}
  expect(f.backend.starts).toHaveLength(1);
});

it('fences effect generations so a completed older delivery does not erase a newer wake',()=>{
  const f=setup();f.service.store.enqueue('wake','one',{input:1});const row=f.service.store.effects()[0];f.service.store.enqueue('wake','one',{input:2});f.service.store.complete(row);expect(JSON.parse(f.service.store.effects()[0].body)).toEqual({input:2});
  expect(()=>f.service.store.atomic(()=>{f.service.store.enqueue('wake','rollback',{});throw Error('rollback');})).toThrow();expect(f.service.store.effects().some(e=>e.id==='rollback')).toBe(false);
});

it('uses a known failed review as bounded repair feedback and stops when it repeats without progress',async()=>{
  const f=setup(),{task}=create(f.service,{kind:'code',profileId:'project',maxCycles:4});await f.service.pump();
  const failure:NativeView={state:'blocked',result:'Review failed',digest,observedTokens:50,usageComplete:true,continuation:'Complete patch and exact failed check',repair:{fingerprint:'same-failed-artifact',feedback:'Known test failed'}};
  f.backend.views.set(f.backend.starts[0],failure);await f.service.pump();
  expect(f.backend.starts).toHaveLength(2);const second=f.service.detail(task.id).executions[1];
  expect(second.cause).toBe('review-repair');expect(second.objective).toContain('Complete patch and exact failed check');
  f.backend.views.set(f.backend.starts[1],failure);await f.service.pump();await f.service.pump();
  expect(f.backend.starts).toHaveLength(2);expect(f.service.detail(task.id).state).toBe('blocked');expect(f.service.detail(task.id).events.some(e=>e.text==='SUPER_NO_PROGRESS')).toBe(true);
});

it('does not reinterpret an unknown review or legacy seed as permission for an automatic repair',async()=>{
  const f=setup(),{task}=create(f.service,{kind:'code',profileId:'project'});await f.service.pump();
  f.backend.views.set(f.backend.starts[0],{state:'blocked',result:'Missing evidence',digest,observedTokens:50,usageComplete:true,continuation:'exact patch'});
  await f.service.pump();expect(f.backend.starts).toHaveLength(1);
  const config=f.service.store.get<any>('config',task.id);delete config.seed.repairPolicy;f.service.store.set('config',task.id,config);
  f.backend.views.set(f.backend.starts[0],{...f.backend.views.get(f.backend.starts[0])!,repair:{fingerprint:'failed',feedback:'failed'}});
  await f.service.pump();expect(f.backend.starts).toHaveLength(1);
});

it('keeps pairing and local recovery gates at the HTTP boundary',async()=>{
  const f=setup(),app=express();app.use((req,res,next)=>{const mode=req.headers['x-test-mode'];res.locals.accessMode=mode;if(mode==='remote')res.locals.mobileSession={id:'paired'};next();});app.use(superagentRoutes(f.service));
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanup.push(()=>new Promise<void>(r=>server.close(()=>r())));
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  expect((await fetch(url+'/tasks')).status).toBe(403);
  expect((await fetch(url+'/tasks',{headers:{'x-test-mode':'remote'}})).status).toBe(200);
  expect((await fetch(url+'/tasks/'+'a'.repeat(32)+'/actions',{method:'POST',headers:{'x-test-mode':'remote','content-type':'application/json'},body:JSON.stringify({requestId:randomUUID(),action:'reconcile'})})).status).toBe(403);
});
