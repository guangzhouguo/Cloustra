import {expect,it} from 'vitest';
import {agentTaskState,smartTaskSummary,superTaskSummary,validAgentTaskTarget,type AgentTaskSummary} from '../src/shared/agent-task-center';
import {readAgentTaskOverview} from '../src/server/orchestration/task-center';
import {agentTaskObservations} from '../src/server/notifications/agent-tasks';
import {changeExcerpt} from '../src/client/AgentFileChanges';
const id='11111111-1111-4111-8111-111111111111';
const task=(extra:Partial<AgentTaskSummary>={}):AgentTaskSummary=>({id,kind:'text',title:'private task objective',source:'butler',workType:'text',state:'review',stage:'结果已保存',updatedAt:1000,startedAt:500,finishedAt:1000,version:'digest',localActionRequired:false,...extra});
it('prioritizes cancellation, uncertainty and live work over historical acceptance',()=>{
 expect(agentTaskState({status:'completed',acceptance:{decision:'accept'}})).toBe('accepted');
 expect(agentTaskState({status:'completed',active:true,acceptance:{decision:'accept'}})).toBe('running');
 expect(agentTaskState({status:'unknown',acceptance:{decision:'accept'}})).toBe('unknown');
 expect(agentTaskState({status:'cancelled',cancelPending:true,acceptance:{decision:'accept'}})).toBe('stopping');
 expect(agentTaskState({status:'completed',acceptance:{decision:'request_changes'}})).toBe('changes');
});
it('shows a plan once without leaking its appended instructions or duplicating expert runs',()=>{
 const raw:any={id,objective:'真实目标\n以下为外部 GPT 提出的执行建议 secret full payload',status:'completed',createdAt:1,updatedAt:10,startedAt:2,finishedAt:10,resultDigest:'digest',acceptance:null,codexRunId:'expert',events:[]};
 const result=readAgentTaskOverview({orchestration:{smart:{list:()=>[raw]},list:()=>[{id:'expert'}]} as any,
  code:{taskSummaries:()=>[task({kind:'code',id:'code-id'})]} as any,
  plans:{taskRecords:()=>[{id:'plan',createdAt:1,updatedAt:10,cancelled:false,revisions:[{revision:1,createdAt:1,taskId:id,plan:{title:'用户可读标题',target:{kind:'text'}}}]}]} as any});
 expect(result.tasks.map(t=>[t.kind,t.id])).toEqual([['code','code-id'],['plan','plan']]);
 expect(result.tasks.find(t=>t.kind==='plan')).toMatchObject({title:'用户可读标题',state:'review',source:'chatgpt'});
 expect(JSON.stringify(result)).not.toContain('secret full payload');
 expect(smartTaskSummary(raw).title).toBe('真实目标');
});
it('keeps old task identities separate and reports an unavailable source without fabricating success',()=>{
 const overview=readAgentTaskOverview({code:{taskSummaries:()=>{throw Error('private path');}} as any});
 expect(overview.tasks).toEqual([]);expect(overview.warnings).toHaveLength(1);expect(JSON.stringify(overview)).not.toContain('private path');
 expect(validAgentTaskTarget('text',id)).toEqual({kind:'text',id});
 expect(validAgentTaskTarget('code','../../escape')).toBeNull();
 expect(validAgentTaskTarget('unexpected',id)).toBeNull();
});
it('projects task-level notifications without private objectives, and keeps stop requests non-terminal',()=>{
 const observations=agentTaskObservations([task(),task({id:'stopped',state:'stopping'}),task({id:'unknown',state:'unknown'})]);
 expect(observations[0]).toMatchObject({source:'orchestration',sessionId:'text:'+id,status:'completed',hasResult:true});
 expect(observations[1].status).toBe('running');expect(observations[2]).toMatchObject({status:'input',inputId:'unknown:digest'});
 expect(JSON.stringify(observations)).not.toContain('private task objective');
});
it('trims only identical outer lines and preserves deletion, insertion and final newline evidence',()=>{
 const a=Array.from({length:20},(_,i)=>'line '+i).join('\n'),b=a.replace('line 10','changed 10');
 const result=changeExcerpt(a,b);expect(result.start).toBe(8);expect(result.before).toContain('line 10');expect(result.after).toContain('changed 10');expect(result.trimmed).toBe(true);
 expect(changeExcerpt(null,'new\n')).toMatchObject({before:'（原文件不存在）',after:'new\n'});
 expect(changeExcerpt('old',null).after).toBe('（文件已删除）');
 expect(changeExcerpt('one\n','one').before).toBe('one\n');
});
it('groups every recorded Super Agent cycle and expert under its parent without merging unrelated tasks',()=>{
 const parent:any={id:'a'.repeat(32),title:'相同目标',kind:'code',state:'review',stage:'待验收',createdAt:1,updatedAt:20,cancelPending:false,executions:[
  {key:'first',kind:'text',nativeId:id,createdAt:1,finishedAt:2},
  {key:'second',kind:'code',nativeId:'collaboration:internal',createdAt:3,finishedAt:20,digest:'final',collaboration:{participants:[{kind:'code',nativeId:'22222222-2222-4222-8222-222222222222'}]}},
 ]};
 const smart:any={id,objective:'private expert instructions',status:'completed',createdAt:1,updatedAt:10,startedAt:2,finishedAt:10,codexRunId:'expert',events:[]};
 const overview=readAgentTaskOverview({superagent:{list:()=>[parent]} as any,orchestration:{smart:{list:()=>[smart]},list:()=>[{id:'expert'}]} as any,code:{taskSummaries:()=>[task({kind:'code',id:'22222222-2222-4222-8222-222222222222'}),task({kind:'code',id:'unrelated',title:parent.title})]} as any});
 expect(overview.tasks.map(t=>[t.kind,t.id])).toEqual([['code','unrelated'],['super',parent.id]]);
 expect(overview.ownedTasks).toEqual([{kind:'text',id,parentId:parent.id},{kind:'code',id:'22222222-2222-4222-8222-222222222222',parentId:parent.id}]);
 expect(JSON.stringify(overview)).not.toContain('private expert instructions');
 expect(overview.available.superagent).toBe(true);
 expect(superTaskSummary({...parent,state:'stopped',cancelPending:true})).toMatchObject({state:'stopping',finishedAt:null});
 expect(superTaskSummary({...parent,state:'unknown'}).state).toBe('unknown');
 const notification=agentTaskObservations([superTaskSummary(parent)])[0];
 expect(notification).toMatchObject({sessionId:'super:'+parent.id,status:'completed',hasResult:true});
});
it('keeps native tasks visible when Super Agent records cannot be read, and validates stable parent links',()=>{
 const overview=readAgentTaskOverview({superagent:{list:()=>{throw Error('private database path');}} as any,code:{taskSummaries:()=>[task({kind:'code'})]} as any});
 expect(overview.tasks).toHaveLength(1);expect(overview.ownedTasks).toEqual([]);expect(overview.warnings).toHaveLength(1);
 expect(JSON.stringify(overview)).not.toContain('private database path');
 expect(validAgentTaskTarget('super','a'.repeat(32))).toEqual({kind:'super',id:'a'.repeat(32)});
 expect(validAgentTaskTarget('super',id)).toBeNull();expect(validAgentTaskTarget('super','../'+ 'a'.repeat(32))).toBeNull();
});
