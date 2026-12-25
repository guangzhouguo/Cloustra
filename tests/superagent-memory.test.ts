import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {SuperagentService} from '../src/server/orchestration/superagent/service.js';
import type {SuperBackend,NativeView} from '../src/server/orchestration/superagent/backend.js';
import type {SuperExecution} from '../src/shared/superagent.js';
import type {SessionDialogueSnapshot} from '../src/shared/session-dialogue.js';
import {superHash} from '../src/server/orchestration/superagent/contract.js';
import {buildLayeredMemory,memoryEntries} from '../src/server/session-memory-layers.js';
import {selectRoleMemory} from '../src/server/orchestration/superagent/memory.js';

const clean:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of clean.splice(0).reverse())await fn();});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'super-memory-')),sourceId=randomUUID();
 let binding='source-binding',loads=0,pause:(()=>Promise<void>)|undefined;
 const snapshot:SessionDialogueSnapshot={sessionId:sourceId,complete:true,note:'synthetic',revision:'r1',observedAt:new Date().toISOString(),messages:[
  {id:'old',role:'user',text:'约束[端口]：本次使用端口 4327。',timestamp:'2026-11-01T00:00:00Z'},
  {id:'fix',role:'user',text:'更正[端口]：本次使用端口 57691。',timestamp:'2026-11-01T01:00:00Z'},
  {id:'claim',role:'assistant',text:'状态：端口修复已完成，所有测试通过。',timestamp:'2026-11-01T02:00:00Z'},
 ]};
 const started:SuperExecution[]=[],views=new Map<string,NativeView>();
 const backend:SuperBackend={capabilities:()=>({version:1,enabled:true,text:true,code:false,profiles:[],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}),
  preview:()=>({binding:'frozen',contract:{}}),create:(_s,e)=>{views.set(e.key,{state:'ready',result:null,digest:null,continuation:'',observedTokens:null,usageComplete:false});return e.key;},
  start:async e=>{started.push(structuredClone(e));views.get(e.key)!.state='active';},inspect:e=>views.get(e.key)!,cancel:async e=>{views.get(e.key)!.state='cancelled';},reconcile:async()=>{},accept:async()=>{}};
 const options={autoStart:false,memoryProvider:{list:()=>[{id:sourceId,title:'指定来源',binding}],load:async()=>{loads++;await pause?.();return structuredClone(snapshot);}}};
 let service=new SuperagentService(dir,backend,options);
 clean.push(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
 return {snapshot,sourceId,started,views,get loads(){return loads;},get service(){return service;},setBinding(v:string){binding=v;},setPause(fn:()=>Promise<void>){pause=fn;},
  create(extra:Record<string,unknown>={}){const p=service.preview({requestId:randomUUID(),kind:'text',mode:'codex',objective:'请确认当前端口，不能声称自己执行过测试。',collaborationMode:'direct',memoryMode:'sourced-v1',memorySessionId:sourceId,...extra});return service.create({requestId:randomUUID(),previewId:p.id,hash:p.hash});},
  finish(e:SuperExecution,text='57691'){views.set(e.key,{state:'review',result:text,digest:superHash(text),continuation:text,reviewMaterial:text,observedTokens:42,usageComplete:true,quiescent:true});},
  async restart(){await service.close();service=new SuperagentService(dir,backend,options);},
 };
}
it('projects corrected source once, records observation without changing routing, and preserves source history',async()=>{
 const f=fixture(),task=f.create();await f.service.pump();
 expect(f.started).toHaveLength(1);expect(f.started[0].policy?.provider).toBe('codex');
 expect(f.started[0].objective).toContain('57691');expect(f.started[0].objective).not.toContain('4327');
 const receipt=f.service.detail(task.id).memory![0];expect(receipt.routing).toMatchObject({mode:'observe',actual:'direct'});
 const history=await f.service.memory.recall(task.id,{query:'端口',includeInactive:true});
 expect(history).toMatchObject({matches:expect.arrayContaining([expect.objectContaining({status:'superseded'})])});
 f.finish(f.started[0]);await f.service.pump();await f.restart();
 expect(f.service.detail(task.id).memory![0]).toEqual(receipt);expect(f.started).toHaveLength(1);
});
it('rebuilds review context from current evidence and excludes author success claims',async()=>{
 const f=fixture(),task=f.create({collaborationMode:'review'});await f.service.pump();
 f.snapshot.messages.push({id:'second',role:'user',text:'更正[端口]：本次使用端口 58878。',timestamp:'2026-11-01T03:00:00Z'});
 f.finish(f.started[0]);await f.service.pump();
 const review=f.started[1].objective;expect(review).toContain('58878');expect(review).not.toContain('所有测试通过');
 const receipts=f.service.detail(task.id).memory!;expect(receipts).toHaveLength(2);expect(receipts[0].snapshot).not.toBe(receipts[1].snapshot);
 const old=receipts[0].sources.find(s=>s.text.includes('57691'))!;
 expect(await f.service.memory.recall(task.id,{ref:old.ref})).toMatchObject({status:'superseded'});
});
it('rejects edited/deleted source references and references from another task',async()=>{
 const f=fixture(),task=f.create();await f.service.pump();
 const ref=f.service.detail(task.id).memory![0].sources.find(s=>s.text.includes('57691'))!.ref;
 expect(await f.service.memory.recall(task.id,{ref})).toMatchObject({text:expect.stringContaining('57691')});
 f.snapshot.messages[1].text='更正[端口]：本次使用端口 9999。';
 await expect(f.service.memory.recall(task.id,{ref})).rejects.toThrow('SUPER_MEMORY_SOURCE_INVALIDATED');
 const other=f.create();await expect(f.service.memory.recall(other.id,{ref})).rejects.toThrow('SUPER_MEMORY_REFERENCE_UNAVAILABLE');
});
it('blocks changed source binding before dispatch and keeps old tasks opt-out',async()=>{
 const f=fixture(),task=f.create();f.setBinding('different-project');await f.service.pump();await f.service.pump();
 expect(f.started).toHaveLength(0);expect(f.service.detail(task.id).state).toBe('blocked');
 const old=f.create({memoryMode:undefined,memorySessionId:undefined});await f.service.pump();
 expect(f.started).toHaveLength(1);expect(f.service.detail(old.id).memory).toBeUndefined();expect(f.loads).toBe(0);
});
it('does not dispatch after cancellation during an asynchronous source read',async()=>{
 const f=fixture(),task=f.create();let release!:()=>void,entered!:()=>void;
 const ready=new Promise<void>(r=>{entered=r;});f.setPause(()=>{entered();return new Promise<void>(r=>{release=r;});});
 const pump=f.service.pump();await ready;
 await f.service.action(task.id,{requestId:randomUUID(),action:'stop',reason:'stop while reading'});release();await pump;
 expect(f.started).toHaveLength(0);expect(f.service.detail(task.id).state).toBe('stopped');
});
it('never silently drops required constraints at the role budget, and excludes weak preference candidates',()=>{
 const f=fixture();f.snapshot.messages.push({id:'large',role:'user',text:'约束[范围]：必须保留'+ 'x'.repeat(6000),timestamp:null});
 const entries=memoryEntries(buildLayeredMemory(f.snapshot,{projectId:null,binding:'test'}));
 expect(selectRoleMemory(entries,'review','端口',400).omittedConstraints).toBeGreaterThan(0);
});
it('keeps recall read-only and cannot accept an unknown native result',async()=>{
 const f=fixture(),task=f.create();await f.service.pump();f.views.get(f.started[0].key)!.state='unknown';await f.service.pump();
 await f.service.memory.recall(task.id,{query:'端口'});await f.restart();await f.service.pump();
 expect(f.started).toHaveLength(1);expect(f.service.detail(task.id)).toMatchObject({state:'unknown',canAccept:false});
});
it('retains known constraints on partial reads and recovers only the undispatched role',async()=>{
 const f=fixture(),task=f.create({collaborationMode:'review'});await f.service.pump();
 const full=structuredClone(f.snapshot.messages);f.snapshot.messages=[];f.snapshot.complete=false;
 f.finish(f.started[0]);await f.service.pump();await f.service.pump();
 expect(f.started).toHaveLength(1);expect(f.service.detail(task.id).state).toBe('blocked');
 f.snapshot.messages=full;f.snapshot.complete=true;
 await f.service.action(task.id,{requestId:randomUUID(),action:'reconcile'});await f.service.pump();
 expect(f.started).toHaveLength(2);expect(f.started[1].key).toContain('review');
 expect(f.started[1].objective).toContain('57691');
});
