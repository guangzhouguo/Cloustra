import {expect,it} from 'vitest';
import {codeTaskDecision,textTaskDecision} from '../src/server/orchestration/agent-task-decision.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';
import type {SmartTask} from '../src/shared/smart-task.js';
import type {CodeProductService} from '../src/server/orchestration/code-product.js';

const jobId='11111111-1111-4111-8111-111111111111';
const code=()=>({id:jobId,preview:{decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1',profileId:'enrolled',objective:'Two independent changes',contractHash:'a'.repeat(64),contract:{workers:{one:{},two:{}}}},
 leader:{status:'expert',rounds:[],message:'PRIVATE_HANDOFF',developmentPlan:{version:1,strategy:'parallel-workers',rationale:'两部分修改互不依赖，分别测试后由主执行器集成。',workers:[{slot:'one'},{slot:'two'}],evaluation:[]}},
 commands:[{id:'main',role:'main',status:'acked',acknowledged:true},{id:'one',role:'worker',status:'queued',acknowledged:false},{id:'two',role:'worker',status:'queued',acknowledged:false}],tasks:[],diffs:[],stages:[],final:null,acceptance:null}) as unknown as CodeProductDetail;
const text=()=>({decisionPolicy:'dsh-v1',codexRunId:null,route:{provider:'deepseek',mode:'auto',reason:'Legacy route'},leader:{status:'completed',message:'PRIVATE_FINAL_ANSWER',decision:{phase:'plan',action:'finish',reason:'只需整理你提供的材料。'}}}) as unknown as SmartTask;

it('keeps a parallel plan separate from queued work and exposes no handoff or raw final answer',()=>{
 const result=codeTaskDecision(code(),'running')!;
 expect(result).toMatchObject({planned:{strategy:'parallel-workers',workerCount:2,source:'dsh'},observed:{executorConfirmed:true,workerExecutionsConfirmed:0,workerExecutionsCompleted:0},nextStep:null});
 expect(JSON.stringify(result)).not.toContain('PRIVATE_HANDOFF');
 expect(textTaskDecision(text(),'submitted')).toMatchObject({planned:{strategy:'self',reason:'只需整理你提供的材料。'},observed:{executorConfirmed:false}});
 expect(JSON.stringify(textTaskDecision(text(),'submitted'))).not.toContain('PRIVATE_FINAL_ANSWER');
});
it('counts confirmed execution rounds independently of planned slots and preserves uncertain submissions',()=>{
 const d=code();d.commands=[{...d.commands[1],id:'one-1',status:'completed',acknowledged:true},{...d.commands[1],id:'one-2',status:'acked',acknowledged:true},{...d.commands[2],id:'two',status:'failed',acknowledged:true}];
 expect(codeTaskDecision(d,'running')!.observed).toMatchObject({workerExecutionsConfirmed:3,workerExecutionsCompleted:1});
 d.commands.push({...d.commands[0],id:'unknown',status:'unknown',acknowledged:null});
 expect(codeTaskDecision(d,'unknown')!.observed).toMatchObject({workerExecutionsConfirmed:null,workerExecutionsCompleted:null});
});
it('retains the original plan when review is blocked and shows only its recorded next step',()=>{
 const d=code();d.leader!.status='blocked';d.leader!.message='缺少对象输入的测试证据。';
 expect(codeTaskDecision(d,'failed')).toMatchObject({planned:{strategy:'parallel-workers'},nextStep:'缺少对象输入的测试证据。'});
 d.leader!.message='执行回执格式不符合合同。';
 expect(codeTaskDecision(d,'failed')!.nextStep).toBe('执行回执格式不符合合同。');
});
it('does not invent a decision or rationale for an old receipt without a saved reason',()=>{
 const d=text();delete d.leader!.decision;
 expect(textTaskDecision(d,'submitted')).toMatchObject({planned:{strategy:'pending',reason:null,source:'host'}});
 delete d.decisionPolicy;expect(textTaskDecision(d,'submitted')).toBeUndefined();
 const c=code();delete c.preview.decisionPolicy;delete c.leader;expect(codeTaskDecision(c,'created')).toBeUndefined();
});
it('does not infer a self/direct decision when a saved DS task has no available leader summary',()=>{
 const t=text();delete t.leader;expect(textTaskDecision(t,'unknown')).toBeUndefined();
 const d=code();delete d.leader;expect(codeTaskDecision(d,'unknown')).toBeUndefined();
});
it('preserves an explicit material request and limits the public reason without exposing final text',()=>{
 const d=text();d.leader!.status='blocked';d.leader!.message='请提供需要整理的会议记录。';d.leader!.decision={phase:'plan',action:'blocked',reason:'缺少待整理材料。'};
 expect(textTaskDecision(d,'failed')).toMatchObject({planned:{strategy:'blocked',reason:'缺少待整理材料。'},nextStep:d.leader!.message});
 d.leader!.decision.reason='x'.repeat(900);expect(textTaskDecision(d,'failed')!.planned.reason).toHaveLength(500);
});
it('treats a text expert without an acknowledgement as unknown rather than started',()=>{
 const d=text();d.codexRunId='expert';d.codex={commands:[{role:'main',status:'unknown'}]} as SmartTask['codex'];d.leader!.decision={phase:'plan',action:'delegate',reason:'需要独立核查所给材料。'};
 expect(textTaskDecision(d,'unknown')).toMatchObject({planned:{strategy:'delegate'},observed:{executorConfirmed:null}});
 d.codex!.commands[0].status='acked';expect(textTaskDecision(d,'running')!.observed.executorConfirmed).toBe(true);
});
it('never replaces an absent initial reason with a later cancellation message',()=>{
 const d=text();d.leader!.decision={phase:'plan',action:'blocked',reason:null};d.leader!.status='blocked';d.leader!.message='请补充材料。';
 expect(textTaskDecision(d,'failed')).toMatchObject({planned:{reason:null},nextStep:'请补充材料。'});
 d.leader!.status='cancelled';d.leader!.message='用户取消，不再处理。';
 expect(textTaskDecision(d,'cancelled')).toMatchObject({planned:{reason:null},nextStep:null});
 const c=code();delete c.leader!.developmentPlan;c.leader!.decision={phase:'plan',action:'blocked',reason:null};c.leader!.status='cancelled';c.leader!.message=d.leader!.message;
 expect(codeTaskDecision(c,'cancelled')).toMatchObject({planned:{strategy:'blocked',reason:null},nextStep:null});
});
it('distinguishes a legacy automatic rule from an explicit user choice',()=>{
 const d=code();delete d.leader;delete d.preview.decisionPolicy;delete d.preview.developmentMode;d.preview.executionMode='direct';d.preview.leadMode='auto';d.preview.contract.workers={};
 expect(codeTaskDecision(d,'created')).toMatchObject({planned:{strategy:'direct',source:'host'}});
 d.preview.leadMode='deep';expect(codeTaskDecision(d,'created')).toMatchObject({planned:{strategy:'direct',source:'user'}});
 const t=text();delete t.leader;delete t.decisionPolicy;t.leadMode='auto';t.route={version:1,provider:'codex',mode:'codex',method:'local-rules',modelCalls:0,reason:'按你的选择，由 Codex 分析并完成任务。'};
 expect(textTaskDecision(t,'created')).toMatchObject({planned:{strategy:'direct',source:'host',reason:null}});
 t.leadMode='deep';expect(textTaskDecision(t,'created')).toMatchObject({planned:{source:'user',reason:t.route.reason}});
});
it('projects trace and decision from one detail read without exposing them on summary lists',()=>{
 const d=code(),trace={version:1,artifact:{digest:null,treeHash:null,verified:false},reviewCurrent:false,criteria:[],tests:[],sources:[],limits:{testsOmitted:0,sourcesOmitted:0}};let reads=0,traceReads=0;
 const service={detail:()=>{reads++;return d;},taskSummaries:()=>[{kind:'code',id:jobId,title:'Task',workType:'code',source:'butler',state:'running',stage:'Working',updatedAt:1,version:'v',localActionRequired:false}],developmentTrace:(_id:string,detail:CodeProductDetail)=>{traceReads++;expect(detail).toBe(d);return trace;}} as unknown as CodeProductService;
 const facade=new TaskFacade({code:service}),snapshot=facade.snapshot('code:'+jobId);
 expect(snapshot.task.decision?.planned.strategy).toBe('parallel-workers');expect(snapshot.evidence.trace).toEqual(trace);expect(reads).toBe(1);expect(traceReads).toBe(1);
 const list=facade.listSummary();expect(list.tasks[0]).not.toHaveProperty('decision');expect(list.tasks[0]).not.toHaveProperty('evidence');expect(reads).toBe(1);
});

it('counts one distinct expert separately from internal workers and does not double-count repeated reads',()=>{
 const d=text();d.codexRunId='expert';const command={id:'native-command',role:'main',status:'completed'};
 d.codex={commands:[command,command]} as SmartTask['codex'];
 expect(textTaskDecision(d,'submitted')?.observed).toMatchObject({expertExecutionsConfirmed:1,expertExecutionsCompleted:1,workerExecutionsConfirmed:0});
 command.status='unknown';expect(textTaskDecision(d,'unknown')?.observed.expertExecutionsConfirmed).toBeNull();
});
