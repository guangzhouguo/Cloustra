import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {SuperagentService} from '../src/server/orchestration/superagent/service.js';
import {superHash,validateArtifact} from '../src/server/orchestration/superagent/contract.js';
import type {NativeView,SuperBackend} from '../src/server/orchestration/superagent/backend.js';
import type {SuperExecution,SuperSeed,SuperNativePolicy} from '../src/shared/superagent.js';
import type {DshDevelopmentPlan} from '../src/shared/dsh-development.js';

const clean:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of clean.splice(0).reverse())await fn();});
class Native implements SuperBackend {
  views=new Map<string,NativeView>();created:SuperExecution[]=[];started:SuperExecution[]=[];accepted:string[]=[];cancelled:string[]=[];binding='scope';duringStart?:()=>Promise<void>;
  capabilities(){return {version:1 as const,enabled:true,text:true,code:true,profiles:[],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}};}
  preview(_s:SuperSeed,_o:string,_k:string,_p?:SuperNativePolicy){return {binding:this.binding,contract:{scope:'frozen'},native:{id:randomUUID(),contractHash:'a'.repeat(64)}};}
  create(_s:SuperSeed,e:SuperExecution){if(!this.views.has(e.key)){this.created.push(structuredClone(e));this.views.set(e.key,{state:'ready',result:null,digest:null,observedTokens:null,usageComplete:false,continuation:''});}return e.key;}
  async start(e:SuperExecution){this.started.push(structuredClone(e));this.views.get(e.key)!.state='active';await this.duringStart?.();}
  inspect(e:SuperExecution){return this.views.get(e.key)!;}
  async cancel(e:SuperExecution){this.cancelled.push(e.key);this.views.get(e.key)!.state='cancelled';}
  async reconcile(_e:SuperExecution){}
  async reconcileUsage(e:SuperExecution){const v=this.views.get(e.key)!;v.usageComplete=true;}
  async accept(e:SuperExecution){this.accepted.push(e.key);}
  finish(e:SuperExecution,text='complete result',extra:Partial<NativeView>={}){this.views.set(e.key,{state:'review',result:text,digest:superHash(text),continuation:text,reviewMaterial:text,observedTokens:100,usageComplete:true,quiescent:true,requests:1,...extra});}
}
function setup(){
  const dir=mkdtempSync(join(tmpdir(),'super-collab-')),native=new Native();let service=new SuperagentService(dir,native,{autoStart:false});
  clean.push(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
  return {native,get service(){return service;},async restart(){await service.close();service=new SuperagentService(dir,native,{autoStart:false});}};
}
function create(s:SuperagentService,extra:Record<string,unknown>={}){
  const p=s.preview({requestId:randomUUID(),objective:'Complete the provided task',kind:'text',mode:'codex',collaborationMode:'direct',...extra});
  return s.create({requestId:randomUUID(),previewId:p.id,hash:p.hash});
}
const action=(s:SuperagentService,id:string,extra:Record<string,unknown>)=>s.action(id,{requestId:randomUUID(),...extra});

const developmentPlan:DshDevelopmentPlan={version:1,complexity:'simple',rationale:'One scoped change',harnessId:'codex',strategy:'direct',mainGoal:'Implement and test',workers:[],evaluation:[{id:'behavior',criterion:'Meets the requested behavior',method:'Check final diff and test receipt'}]};
const developmentEvidence=(status:'passed'|'failed'|'unknown'='passed')=>{
 const digest=superHash('complete result');
 return {codeEvidence:{verified:true,treeHash:'final-tree',tests:[]},development:{status:status==='passed'?'completed' as const:'blocked' as const,developmentPlan,reviewedDigest:digest,message:null,developmentReview:{expertDigest:digest,checks:[{id:'behavior',status,evidenceRefs:['final:'+digest],explanation:'Exact native evidence'}]}}};
};
it('reuses one DSH development execution and binds its review to the current artifact',async()=>{
 const f=setup(),t=create(f.service,{kind:'code',profileId:'project',collaborationMode:'dsh-development'});await f.service.pump();
 expect(f.native.started).toHaveLength(1);expect(f.native.started[0].policy).toMatchObject({leader:true,provider:'codex',developmentMode:'dsh-plan-v1'});
 expect(f.native.started[0].objective).toContain('DeepSeek 开发计划');expect(f.native.started[0].objective).not.toContain('不创建子 Agent');
 f.native.finish(f.native.started[0],'complete result',developmentEvidence());await f.service.pump();
 const d=f.service.detail(t.id);expect(d).toMatchObject({canAccept:true,collaboration:{mode:'dsh-development',development:{developmentPlan},validation:'passed'}});expect(f.native.accepted).toHaveLength(0);
 f.native.finish(f.native.started[0],'Changed after review',developmentEvidence());await f.service.pump();
 expect(f.service.detail(t.id).canAccept).toBe(false);expect(f.native.started).toHaveLength(1);
 await expect(action(f.service,t.id,{action:'accept',digest:d.executions[0].digest,reason:'Old approval'})).rejects.toThrow();
});
it.each(['missing','unknown','stale'] as const)('keeps %s DeepSeek review evidence unaccepted without starting another model request',async kind=>{
 const f=setup(),t=create(f.service,{kind:'code',profileId:'project',collaborationMode:'dsh-development'});await f.service.pump();
 const evidence=developmentEvidence('unknown');
 if(kind==='stale')evidence.development.developmentReview.expertDigest='stale-artifact';
 f.native.finish(f.native.started[0],'complete result',kind==='missing'?{codeEvidence:evidence.codeEvidence}:kind==='stale'?{...evidence,state:'blocked',repair:{fingerprint:'stale',feedback:'Must not repair obsolete evidence'}}:evidence);await f.service.pump();
 expect(f.service.detail(t.id).canAccept).toBe(false);expect(f.service.detail(t.id).collaboration?.validation).toBe('unknown');expect(f.native.started).toHaveLength(1);
});
it('continues known DSH review failures with full prior evidence and stops repeated no-progress repairs',async()=>{
 const f=setup(),t=create(f.service,{kind:'code',profileId:'project',collaborationMode:'dsh-development'});await f.service.pump();
 const failed={...developmentEvidence('failed'),state:'blocked' as const,repair:{fingerprint:'same-failure',feedback:'Fix failed behavior'},continuation:'FULL PRIOR PATCH AND TEST FAILURE'};
 f.native.finish(f.native.started[0],'complete result',failed);await f.service.pump();
 expect(f.native.started).toHaveLength(2);expect(f.native.started[1].objective).toContain('FULL PRIOR PATCH AND TEST FAILURE');expect(f.native.started[1].policy?.developmentMode).toBe('dsh-plan-v1');
 f.native.finish(f.native.started[1],'complete result',failed);await f.service.pump();
 expect(f.native.started).toHaveLength(2);expect(f.service.detail(t.id)).toMatchObject({canAccept:false,notice:'SUPER_NO_PROGRESS'});
});
it('rejects text development mode and reserves planning and review within the existing task budget',async()=>{
 const f=setup();expect(()=>create(f.service,{collaborationMode:'dsh-development'})).toThrow('SUPER_DEVELOPMENT_CODE_ONLY');
 const t=create(f.service,{kind:'code',profileId:'project',collaborationMode:'dsh-development',budget:{tokenLimit:647999,maxRequests:48}});await f.service.pump();await f.service.pump();
 expect(f.native.started).toHaveLength(0);expect(f.service.detail(t.id).notice).toBe('SUPER_TOKEN_LIMIT');
});

it('direct mode dispatches one native executor without a leader and separates validation from acceptance',async()=>{
  const f=setup(),t=create(f.service);await f.service.pump();
  expect(f.native.started).toHaveLength(1);expect(f.native.started[0].policy).toMatchObject({leader:false,provider:'codex',strategy:'direct'});
  f.native.finish(f.native.started[0]);await f.service.pump();
  const d=f.service.detail(t.id);expect(d).toMatchObject({state:'review',canAccept:true,collaboration:{validation:'passed'}});expect(f.native.accepted).toHaveLength(0);
  await action(f.service,t.id,{action:'accept',digest:d.executions[0].digest,reason:'Reviewed'});expect(f.native.accepted).toEqual([f.native.started[0].key]);
});
it('consultation projects only its local question, then passes its exact answer to the executor',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'consult',objective:'PRIVATE FULL GOAL',consultation:'Which of these two names is clearer?'});await f.service.pump();
  expect(f.native.started).toHaveLength(1);expect(f.native.started[0].objective).toContain('two names');expect(f.native.started[0].objective).not.toContain('PRIVATE FULL GOAL');
  f.native.finish(f.native.started[0],'Exact expert answer');await f.service.pump();expect(f.native.started).toHaveLength(2);
  expect(f.native.started[1].objective).toContain('Exact expert answer');expect(f.native.started[1].objective).toContain('PRIVATE FULL GOAL');
  expect(f.service.detail(t.id).collaboration?.participants.map(p=>p.provider)).toEqual(['DeepSeek','Codex']);
});
it('review gets raw evidence without the author conclusion and cannot approve missing or stale checks',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'review'});await f.service.pump();
  f.native.finish(f.native.started[0],'AUTHOR CLAIMS SUCCESS',{reviewMaterial:'RAW ARTIFACT ONLY'});await f.service.pump();
  expect(f.native.started).toHaveLength(2);const reviewer=f.native.started[1];
  expect(reviewer.objective).toContain('RAW ARTIFACT ONLY');expect(reviewer.objective).not.toContain('AUTHOR CLAIMS SUCCESS');
  f.native.finish(reviewer,JSON.stringify({checks:[{id:'host-result',status:'passed',evidence:'nonempty'}]}));await f.service.pump();
  expect(f.service.detail(t.id).canAccept).toBe(false);expect(f.service.detail(t.id).collaboration?.validation).toBe('unknown');
  const checks=['host-result','independent-review'].map(id=>({id,status:'passed',evidence:'Artifact supports criterion'}));
  f.native.finish(reviewer,JSON.stringify({checks}));await f.service.pump();expect(f.service.detail(t.id).canAccept).toBe(true);
  f.native.finish(f.native.started[0],'CHANGED ARTIFACT');await f.service.pump();expect(f.service.detail(t.id).canAccept).toBe(false);
});
it('parallel text branches overlap, neither receives the sibling result, and synthesis waits for both',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'parallel',branches:['Analyze costs','Analyze quality']});await f.service.pump();
  expect(f.native.started).toHaveLength(2);expect(f.native.started.map(e=>e.policy?.provider)).toEqual(['deepseek','codex']);
  f.native.finish(f.native.started[0],'COST RESULT');await f.service.pump();expect(f.native.started).toHaveLength(2);
  f.native.finish(f.native.started[1],'QUALITY RESULT');await f.service.pump();expect(f.native.started).toHaveLength(3);
  expect(f.native.started[2].objective).toContain('COST RESULT');expect(f.native.started[2].objective).toContain('QUALITY RESULT');
  f.native.finish(f.native.started[2]);await f.service.pump();expect(f.service.detail(t.id).usage.observedTokens).toBe(300);
});
it('code parallel mode stays in the native contract executor and requires verified code evidence',async()=>{
  const f=setup(),t=create(f.service,{kind:'code',profileId:'project',collaborationMode:'parallel'});await f.service.pump();
  expect(f.native.started[0].policy).toMatchObject({strategy:'parallel',leader:false});
  f.native.finish(f.native.started[0],'Tests pass (unsupported claim)');await f.service.pump();expect(f.service.detail(t.id).canAccept).toBe(false);
  f.native.finish(f.native.started[0],'Done',{codeEvidence:{verified:true,treeHash:'exact-tree',tests:[]}});await f.service.pump();expect(f.service.detail(t.id).canAccept).toBe(true);
});
it('hands off only a known terminal failure, carries exact material and keeps one current owner',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'handoff',mode:'deepseek'});await f.service.pump();
  f.native.finish(f.native.started[0],'Cannot finish',{state:'blocked',continuation:'EXACT PARTIAL RESULT',quiescent:true});await f.service.pump();
  expect(f.native.started).toHaveLength(2);expect(f.native.started[1].policy?.provider).toBe('codex');expect(f.native.started[1].objective).toContain('EXACT PARTIAL RESULT');
  f.native.finish(f.native.started[1]);await f.service.pump();expect(f.service.detail(t.id).canAccept).toBe(true);
  await f.service.pump();expect(f.native.started).toHaveLength(2);
});
it.each(['unknown','unsettled'] as const)('does not hand off %s results, including after restart',async state=>{
  const f=setup(),t=create(f.service,{collaborationMode:'handoff',mode:'deepseek'});await f.service.pump();
  f.native.finish(f.native.started[0],'', {state:state==='unknown'?'unknown':'blocked',quiescent:false,usageComplete:false});await f.service.pump();await f.restart();await f.service.pump();
  expect(f.native.started).toHaveLength(1);expect(f.service.detail(t.id).canAccept).toBe(false);
});
it('atomically reserves parallel work and holds missing usage against all later steps and cycles',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'parallel',branches:['One','Two'],budget:{tokenLimit:400000,maxRequests:6}});await f.service.pump();
  expect(f.native.started).toHaveLength(2);
  for(const e of f.native.started)f.native.finish(e,'answer',{observedTokens:10,usageComplete:false});
  await f.service.pump();expect(f.native.started).toHaveLength(2);expect(f.service.detail(t.id).collaboration?.budget.heldTokens).toBe(323980);
  expect(f.service.detail(t.id).notice).toBe('SUPER_TOKEN_LIMIT');
  const g=setup(),u=create(g.service,{mode:'deepseek',budget:{tokenLimit:50000,maxRequests:1}});await g.service.pump();g.native.finish(g.native.started[0]);await g.service.pump();
  await action(g.service,u.id,{action:'message',text:'Followup'});await g.service.pump();await g.service.pump();expect(g.native.started).toHaveLength(1);expect(g.service.detail(u.id).notice).toBe('SUPER_REQUEST_LIMIT');
});
it('stop during dispatch prevents sibling launch, survives restart, and late usage remains visible',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'parallel',branches:['One','Two']});
  f.native.duringStart=async()=>{await action(f.service,t.id,{action:'stop',reason:'Stop now'});};
  await f.service.pump();await f.service.pump();expect(f.native.started).toHaveLength(1);expect(f.service.detail(t.id).state).toBe('stopped');
  f.native.finish(f.native.started[0],'late',{state:'cancelled',observedTokens:321});expect(f.service.detail(t.id).usage.observedTokens).toBe(321);
  await f.restart();await f.service.pump();expect(f.native.started).toHaveLength(1);
});
it('keeps criteria frozen and validates Unicode length, literal content and JSON without model judgment',()=>{
  const view:NativeView={state:'review',result:'😀中',digest:'exact',observedTokens:0,usageComplete:true,continuation:''};
  expect(validateArtifact([{id:'length',label:'length',type:'length',min:2,max:2},{id:'text',label:'text',type:'contains',text:'中'}],view).every(c=>c.status==='passed')).toBe(true);
  expect(validateArtifact([{id:'json',label:'JSON',type:'json',keys:['answer']}],{...view,result:'{"answer":0}'}).at(0)?.status).toBe('passed');
  expect(validateArtifact([{id:'json',label:'JSON',type:'json',keys:['answer']}],{...view,result:'[]'}).at(0)?.status).toBe('failed');
  const f=setup();expect(()=>create(f.service,{criteria:[{id:'host-result',label:'Override',type:'nonempty'}]})).toThrow('SUPER_CRITERIA_INVALID');
});
it('retains the same participant during explicit recovery, using a new recovery request only after positive ready evidence',async()=>{
  const f=setup(),t=create(f.service);await f.service.pump();const e=f.native.started[0];
  f.native.views.get(e.key)!.state='unknown';await f.service.pump();await f.restart();await f.service.pump();expect(f.native.started).toHaveLength(1);
  f.native.reconcile=async v=>{f.native.views.get(v.key)!.state='ready';};
  await action(f.service,t.id,{action:'reconcile'});await f.service.pump();expect(f.native.started).toHaveLength(2);expect(f.native.created).toHaveLength(1);expect(f.native.started[1].key).toBe(e.key);
});
it('keeps a time-limit stop latched and never starts a waiting consultation successor',async()=>{
  const f=setup(),t=create(f.service,{collaborationMode:'consult',consultation:'Narrow question'});await f.service.pump();
  const e=f.service.detail(t.id).executions[0];e.createdAt=Date.now()-1900000;f.service.store.set('execution',e.key,e);
  await f.service.pump();await f.service.pump();expect(f.service.detail(t.id).state).toBe('blocked');expect(f.service.detail(t.id).notice).toBe('SUPER_TIME_LIMIT');expect(f.native.started).toHaveLength(1);
});

it('refreshes late cache classification on an accepted task without redispatching work',async()=>{
 const f=setup(),t=create(f.service);await f.service.pump();const e=f.native.started[0];
 f.native.finish(e,'done',{observedTokens:100,tokenBreakdown:{inputTokens:90,cachedInputTokens:80,uncachedInputTokens:10,outputTokens:10}});await f.service.pump();
 const ready=f.service.detail(t.id);await action(f.service,t.id,{action:'accept',digest:ready.executions[0].digest,reason:'Checked'});
 f.native.finish(e,'done',{observedTokens:120,tokenBreakdown:{inputTokens:110,cachedInputTokens:90,uncachedInputTokens:20,outputTokens:10}});
 expect(f.service.detail(t.id)).toMatchObject({state:'accepted',usage:{observedTokens:120,tokenBreakdown:{uncachedInputTokens:20,cachedInputTokens:90,outputTokens:10}}});
 expect(f.native.started).toHaveLength(1);
});


it('reconciles accepted usage across rounds without changing acceptance or executing another turn',async()=>{
 const f=setup(),t=create(f.service,{kind:'code',profileId:'project',budget:{tokenLimit:2000000,maxRequests:24}});await f.service.pump();
 const first=f.native.started[0];f.native.finish(first,'first',{codeEvidence:{verified:true,treeHash:'first',tests:[]},usageComplete:false,requests:3});await f.service.pump();
 expect(f.service.detail(t.id).collaboration?.budget).toMatchObject({requests:3,heldTokens:599900});
 await action(f.service,t.id,{action:'message',text:'Retain first result and refine it'});await f.service.pump();
 expect(f.native.started[1].objective).toContain('恢复上一轮已验证成果');
 f.native.finish(f.native.started[1],'second',{codeEvidence:{verified:true,treeHash:'second',tests:[]},usageComplete:false,requests:2});await f.service.pump();
 const d=f.service.detail(t.id);await action(f.service,t.id,{action:'accept',digest:d.executions.at(-1)!.digest,reason:'Approved both rounds'});
 await action(f.service,t.id,{action:'reconcile'});
 expect(f.service.detail(t.id)).toMatchObject({state:'accepted',usage:{complete:true,observedTokens:200},collaboration:{budget:{heldTokens:0,chargedTokens:200,requests:5}}});
 expect(f.native.started).toHaveLength(2);expect(f.native.accepted).toHaveLength(1);
 await f.restart();expect(f.service.detail(t.id).state).toBe('accepted');
});

it('unblocks an existing prepared repair after late usage releases its reservation',async()=>{
 const f=setup(),t=create(f.service,{kind:'code',profileId:'project',budget:{tokenLimit:700000,maxRequests:24}});await f.service.pump();
 f.native.finish(f.native.started[0],'first',{codeEvidence:{verified:true,treeHash:'first',tests:[]},usageComplete:false,requests:3});await f.service.pump();
 await action(f.service,t.id,{action:'message',text:'Repair within the same scope'});await f.service.pump();await f.service.pump();
 expect(f.service.detail(t.id).notice).toBe('SUPER_TOKEN_LIMIT');expect(f.native.started).toHaveLength(1);
 await action(f.service,t.id,{action:'reconcile'});await f.service.pump();
 expect(f.native.started).toHaveLength(2);expect(f.service.detail(t.id).collaboration?.budget).toMatchObject({tokenLimit:700000,chargedTokens:600100});
 expect(f.native.created).toHaveLength(2);
});
