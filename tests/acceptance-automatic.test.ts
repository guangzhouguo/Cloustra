import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AcceptanceService,type AcceptanceBackend} from '../src/server/acceptance/service.js';
import {automaticReport,type AutomaticReport} from '../src/server/acceptance/automatic.js';
import type {AgentTaskOverview,AgentTaskSummary} from '../src/shared/agent-task-center.js';
import type {TaskCenterServices} from '../src/server/orchestration/task-center.js';
const dirs:string[]=[];afterEach(()=>{dirs.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true}));});
const target={kind:'super' as const,id:'a'.repeat(32)};
function report(version='v1'):AutomaticReport{return {checks:[{id:'C1',title:'输出包含所需内容',method:'核对已执行的检查',expected:'包含指定内容',requiredEvidence:['text']}],round:{sourceVersion:version,provenance:{entry:'host check',environment:'test host',capturedAt:new Date().toISOString()},cases:[{id:'C1',status:'pass',observation:'实测通过',surface:'cli',evidence:[{name:'output.json',mime:'application/json',description:'实际输出与检查回执',inspected:true,base64:Buffer.from('{"output":"ok","check":true}').toString('base64')}]}]}};}
function overview(state:AgentTaskSummary['state']='review',version='v1'):AgentTaskOverview{return {version:1,observedAt:Date.now(),available:{text:true,code:true,plan:true,superagent:true},warnings:[],tasks:[{...target,title:'真实检查',state,version,stage:state,updatedAt:1,startedAt:1,finishedAt:2,source:'butler',workType:'text',localActionRequired:false}]};}
function fixture(){const path=mkdtempSync(join(tmpdir(),'acceptance-auto-'));dirs.push(path);let version='v1';const finish=vi.fn(async()=>{}),repair=vi.fn(async()=>{}),backend:AcceptanceBackend={source:()=>({title:'任务',version,canReview:true,canRepair:true}),automatic:()=>report(version),finish,repair};return {path,backend,finish,repair,service:new AcceptanceService(path,backend),version:(v:string)=>version=v};}
function decision(service:AcceptanceService,kind='accept'){const v=service.detail(target);return {requestId:randomUUID(),expectedRevision:v.revision,checkId:'C1',roundId:v.items[0].roundId,decision:kind,reason:'核对后确认'};}

it('publishes separate host and independent text review evidence and completes only after every human decision',async()=>{
 const f=fixture(),result='验收前核对结果',digest='artifact';
 const checks=[{id:'host-result',label:'非空结果',status:'passed',source:'host',evidence:'非空文本',digest},{id:'host-result',label:'非空结果',status:'passed',source:'reviewer',evidence:'独立核查确认非空',digest},{id:'independent-review',label:'符合原始文字要求',status:'passed',source:'reviewer',evidence:'根据原始文本判断；未运行测试',digest}];
 const services={superagent:{detail:()=>({kind:'text',state:'review',executions:[{digest}],collaboration:{artifactDigest:digest,participants:[],checks}})}} as unknown as TaskCenterServices;
 const report=automaticReport(services,target,{title:'文字核查',version:'v1',canReview:true,canRepair:false,existingResult:{summary:result,checks:[],review:null}})!;
 expect(new Set(report.checks.map(c=>c.id)).size).toBe(3);
 expect(report.checks.filter(c=>c.id.startsWith('reviewer-')).every(c=>c.method.includes('不是宿主实测'))).toBe(true);
 f.service.publishAutomatic(target,report);expect(f.service.detail(target).items.every(i=>i.state==='pass')).toBe(true);
 for(const item of f.service.detail(target).items){const v=f.service.detail(target);await f.service.decide(target,{requestId:randomUUID(),expectedRevision:v.revision,checkId:item.check.id,roundId:item.roundId,decision:'accept',reason:'已核对原文与独立判断'},'user');}
 expect(f.finish).toHaveBeenCalledTimes(1);expect(f.service.detail(target).delivery).toBe('accepted');
});
it.each(['failed','unknown','stale'] as const)('never accepts %s independent text review evidence',state=>{
 const f=fixture(),digest='artifact';
 const services={superagent:{detail:()=>({kind:'text',state:'blocked',executions:[{digest}],collaboration:{artifactDigest:digest,participants:[],checks:[{id:'independent-review',label:'独立判断',status:state==='stale'?'passed':state,source:'reviewer',evidence:'核查依据',digest:state==='stale'?'old-artifact':digest}]}})}} as unknown as TaskCenterServices;
 const report=automaticReport(services,target,{title:'文字核查',version:'v1',canReview:true,canRepair:false})!;
 f.service.publishAutomatic(target,report);const view=f.service.detail(target),item=view.items[0];
 expect(item.state).not.toBe('pass');expect(()=>f.service.review(target,{requestId:randomUUID(),expectedRevision:view.revision,checkId:item.check.id,roundId:item.roundId,decision:'accept',reason:'尝试接受'},'user')).toThrow('ACCEPTANCE_EVIDENCE_REQUIRED');
});

it('preserves old tasks, collects a new completion without opening UI, and survives restart exactly once',()=>{
 const f=fixture();f.service.observe(overview());expect(f.service.detail(target).revision).toBe(0);
 f.service.observe(overview('running','run2'));f.version('v2');f.service.observe(overview('review','v2'));
 expect(f.service.detail(target).items[0].state).toBe('pass');expect(f.service.detail(target).reviews).toEqual([]);
 const restart=new AcceptanceService(f.path,f.backend);restart.observe(overview('review','v2'));restart.publishAutomatic(target,report('v2'));
 expect(restart.detail(target).rounds).toHaveLength(1);expect(restart.detail(target).generation).toBe('ready');
 const file=restart.detail(target).rounds[0].cases[0].evidence[0];expect(Buffer.from(restart.evidence(target,file.id).base64,'base64').toString()).toContain('"check":true');
 expect(f.finish).not.toHaveBeenCalled();
});
it('saves plan and evidence atomically and blocks bypass when evidence collection fails',()=>{
 const f=fixture();f.service.observe(overview('running'));f.backend.automatic=()=>{const r=report();r.round.cases[0].evidence[0].base64='invalid';return r;};f.service.observe(overview());
 const v=f.service.detail(target);expect(v.checks).toEqual([]);expect(v.rounds).toEqual([]);expect(v.generation).toBe('failed');expect(()=>f.service.assertAccepted(target)).toThrow('ACCEPTANCE_CHECKS_PENDING');
 f.backend.automatic=()=>report();f.service.observe(overview());expect(f.service.detail(target).generation).toBe('ready');
});
it('finishes only after the human decision, and retries an uncertain native receipt with the same identity',async()=>{
 const f=fixture();f.service.publishAutomatic(target,report());const input=decision(f.service);f.finish.mockRejectedValueOnce(Error('lost response'));
 await expect(f.service.decide(target,input,'user')).rejects.toThrow('ACCEPTANCE_DELIVERY_PENDING');await f.service.decide(target,input,'user');
 expect(f.finish.mock.calls).toHaveLength(2);expect(f.finish.mock.calls[0]).toEqual(f.finish.mock.calls[1]);expect(f.service.detail(target).reviews).toHaveLength(1);expect(f.service.detail(target).delivery).toBe('accepted');
});
it('returns to the same task once and requires fresh review after automatic retest',async()=>{
 const f=fixture();f.service.publishAutomatic(target,report());const input=decision(f.service,'request_changes');
 await f.service.decide(target,input,'user');await f.service.decide(target,input,'user');expect(f.repair).toHaveBeenCalledTimes(1);expect(f.service.detail(target).delivery).toBe('repairing');
 f.version('v2');f.service.publishAutomatic(target,report('v2'));const v=f.service.detail(target);expect(v.rounds).toHaveLength(2);expect(v.items[0].state).toBe('pass');expect(v.complete).toBe(false);expect(v.reviews).toHaveLength(1);expect(v.delivery).toBeUndefined();expect(f.finish).not.toHaveBeenCalled();
});
it('never overwrites a manual checklist and never turns missing or uninspected evidence into a pass',()=>{
 const f=fixture();f.service.observe(overview('running'));f.service.plan(target,{requestId:randomUUID(),expectedRevision:0,checks:report().checks});f.service.observe(overview());expect(f.service.detail(target).rounds).toEqual([]);
 expect(()=>f.service.publishAutomatic(target,report())).toThrow('ACCEPTANCE_MANUAL_PLAN');
 const g=fixture(),r=report();r.round.cases[0].evidence[0].inspected=false;g.service.publishAutomatic(target,r);expect(g.service.detail(target).items[0].state).toBe('uncertain');expect(()=>g.service.review(target,decision(g.service),'user')).toThrow('ACCEPTANCE_EVIDENCE_REQUIRED');
});
it('collects current host test output, retains failed and absent checks, and refuses prose-only reviewer evidence',()=>{
 const services={code:{acceptanceEvidence:()=>({detail:{active:false,final:{verified:true,digest:'digest',treeHash:'tree'},preview:{contract:{project:true}},diffs:[],report:'Agent claims all tests passed',leader:{developmentPlan:{evaluation:[{id:'goal',criterion:'功能正确',method:'运行功能测试'}]},developmentReview:{expertDigest:'digest',checks:[{id:'goal',status:'passed',evidenceRefs:['expert-report'],explanation:'模型称通过'}]}}},tests:[{ref:'stage:test:main:1',selection:{check:'unit'},treeHash:'tree',passed:false,exitCode:1,stdout:'actual assertion failed',stderr:''}]})}} as unknown as TaskCenterServices;
 const r=automaticReport(services,{kind:'code',id:randomUUID()},{title:'code',version:'digest',canReview:true,canRepair:false})!;
 expect(r.round.cases.find(c=>c.id==='test-unit')?.status).toBe('fail');expect(r.round.cases.find(c=>c.id==='test-typecheck')?.status).toBe('blocked');expect(r.round.cases.find(c=>c.id.startsWith('goal-'))?.status).toBe('blocked');
 expect(Buffer.from(r.round.cases.find(c=>c.id==='test-unit')!.evidence[0].base64,'base64').toString()).toContain('actual assertion failed');
});

it('resumes a persisted human completion after restart without another click',async()=>{
 const f=fixture();f.service.publishAutomatic(target,report());f.finish.mockRejectedValueOnce(Error('lost response'));
 await expect(f.service.decide(target,decision(f.service),'user')).rejects.toThrow('ACCEPTANCE_DELIVERY_PENDING');
 expect(f.service.detail(target).delivery).toBe('pending');const restart=new AcceptanceService(f.path,f.backend);await restart.resumeDeliveries();
 expect(restart.detail(target).delivery).toBe('accepted');expect(restart.detail(target).reviews).toHaveLength(1);expect(f.finish.mock.calls[0]).toEqual(f.finish.mock.calls[1]);
});

it('does not finish a newer result using an earlier pending confirmation',async()=>{
 const f=fixture();f.service.publishAutomatic(target,report());f.finish.mockRejectedValueOnce(Error('lost response'));
 await expect(f.service.decide(target,decision(f.service),'user')).rejects.toThrow('ACCEPTANCE_DELIVERY_PENDING');
 f.version('v2');f.service.publishAutomatic(target,report('v2'));await new AcceptanceService(f.path,f.backend).resumeDeliveries();
 expect(f.finish).toHaveBeenCalledTimes(1);expect(f.service.detail(target).items[0].state).toBe('pass');expect(f.service.detail(target).delivery).toBeUndefined();
});
it('recovers a lost repair ACK after restart using the same frozen feedback',async()=>{
 const f=fixture();f.service.publishAutomatic(target,report());f.repair.mockRejectedValueOnce(Error('lost response'));
 await expect(f.service.decide(target,decision(f.service,'request_changes'),'user')).rejects.toThrow('ACCEPTANCE_DELIVERY_PENDING');
 const restart=new AcceptanceService(f.path,f.backend);await restart.resumeDeliveries();await restart.resumeDeliveries();
 expect(f.repair).toHaveBeenCalledTimes(2);expect(f.repair.mock.calls[0]).toEqual(f.repair.mock.calls[1]);expect(restart.detail(target).delivery).toBe('repairing');
});

it('allows a declared source-diff inspection with verified actual changes, without treating it as a behavior test',()=>{
 const d={active:false,final:{verified:true,digest:'digest',treeHash:'tree'},preview:{contract:{project:true}},diffs:[{state:'final-verified',files:[{path:'src/value.ts',before:'old',after:'new'}]}],report:'done',leader:{developmentPlan:{evaluation:[{id:'scope',criterion:'仅修改指定文件',method:'审查最终 diff 与文件变更清单'},{id:'behavior',criterion:'功能可用',method:'运行功能测试'}]},developmentReview:{expertDigest:'digest',checks:[{id:'scope',status:'passed',evidenceRefs:['diff:src/value.ts'],explanation:'核对实际差异'},{id:'behavior',status:'passed',evidenceRefs:['diff:src/value.ts'],explanation:'仅凭差异声称行为正确'}]}}};
 const services={code:{acceptanceEvidence:()=>({detail:d,tests:[]})}} as unknown as TaskCenterServices;
 const r=automaticReport(services,{kind:'code',id:randomUUID()},{title:'code',version:'digest',canReview:true,canRepair:false})!;
 const goals=r.round.cases.filter(c=>c.id.startsWith('goal-'));expect(goals.map(c=>c.status)).toEqual(['pass','blocked']);
 expect(Buffer.from(goals[0].evidence[0].base64,'base64').toString()).toContain('"after": "new"');
});

it('carries the original agent criteria into repair instead of asking the user to recreate standards',async()=>{
 const f=fixture(),r=report();r.criteria=[{id:'original',criterion:'原始可观察要求',method:'运行指定测试'}];f.service.publishAutomatic(target,r);
 await f.service.decide(target,decision(f.service,'request_changes'),'user');expect(JSON.stringify(f.repair.mock.calls[0])).toContain('原始可观察要求');expect(JSON.stringify(f.repair.mock.calls[0])).toContain('original');
});
it('reads sealed historical evidence without invoking unavailable native executors',()=>{
 const f=fixture();f.service.publishAutomatic(target,report());const file=f.service.detail(target).items[0].result!.evidence[0];
 f.backend.source=()=>{throw Error('native executor unavailable');};expect(f.service.evidence(target,file.id).sha256).toBe(file.sha256);
 expect(()=>f.service.evidence({...target,id:'b'.repeat(32)},file.id)).toThrow('ACCEPTANCE_EVIDENCE_NOT_FOUND');
});
it('keeps a frozen check and its history when a repair renames an otherwise identical agent criterion',()=>{
 const f=fixture(),criterion={id:'first-id',criterion:'异常值返回未提供',method:'运行边界单元测试'};
 const detail={active:false,final:{verified:true,digest:'digest',treeHash:'tree'},preview:{contract:{project:true}},diffs:[],report:'done',leader:{developmentPlan:{evaluation:[criterion]},developmentReview:{expertDigest:'digest',checks:[{id:criterion.id,status:'passed',evidenceRefs:['stage:test:main:unit'],explanation:'边界测试通过'}]}}};
 const services={code:{acceptanceEvidence:()=>({detail,tests:[{ref:'stage:test:main:unit',selection:{check:'unit'},passed:true,exitCode:0,treeHash:'tree',stdout:'passed',stderr:''}]})}} as unknown as TaskCenterServices;
 const code={kind:'code' as const,id:randomUUID()},source={title:'code',version:'v1',canReview:true,canRepair:false};
 const first=automaticReport(services,code,source)!;f.service.publishAutomatic(target,first);const before=f.service.detail(target);
 criterion.id='renamed-id';detail.leader.developmentReview.checks[0].id=criterion.id;f.version('v2');
 const next=automaticReport(services,code,{...source,version:'v2'},before)!;f.service.publishAutomatic(target,next);
 expect(f.service.detail(target).checks).toEqual(before.checks);expect(f.service.detail(target).rounds).toHaveLength(2);expect(f.service.detail(target).items.at(-1)?.state).toBe('pass');
});
