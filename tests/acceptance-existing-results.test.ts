import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {acceptanceBackend} from '../src/server/acceptance/backend';
import {AcceptanceService} from '../src/server/acceptance/service';
import type {TaskCenterServices} from '../src/server/orchestration/task-center';
import type {AgentTaskKind} from '../src/shared/agent-task-center';

const directories:string[]=[];afterEach(()=>directories.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})));
const summary='已修复下载名称，原结果完整保留。',reason='已查看交付内容并核对。';
const records={
 super:{title:'历史协作',state:'accepted',canAccept:false,canContinue:false,result:summary,executions:[{key:'run-1',digest:'artifact'}],events:[{type:'accepted',text:reason}],collaboration:{artifactDigest:'artifact',checks:[{label:'实际结果完整',status:'passed',source:'reviewer',evidence:'独立核查记录',digest:'artifact'}]}},
 code:{preview:{objective:'历史代码任务',contractHash:'contract'},final:{verified:true,treeHash:'tree',digest:'artifact'},active:false,commands:[],stages:[{key:'current-test',state:'completed',passed:true,treeHash:'tree'},{key:'old-test',state:'completed',passed:false,treeHash:'old'}],report:summary,acceptance:{decision:'accept',reason,digest:'artifact'}},
 text:{objective:'历史文字任务',createdAt:1,status:'completed',resultDigest:'artifact',answer:summary,acceptance:{decision:'accept',reason,digest:'artifact'}},
 plan:{revisions:[{revision:1,plan:{title:'历史计划'}}],cancelled:false,result:{digest:'artifact',status:'completed',active:false,answer:summary,tests:[{name:'saved-test',passed:true}],acceptance:{decision:'accept',reason}}},
 legacy:{run:{objective:'历史运行',createdAt:1,control:{canAccept:true},finalReport:summary,acceptance:{decision:'accept',reason,reportDigest:'artifact'}},reportDigest:'artifact'},
};
function adapter(kind:AgentTaskKind,record:unknown){
 const service={detail:()=>record,action:()=>{throw Error('Read must not dispatch or accept');}};
 const services=kind==='super'?{superagent:service}:kind==='code'?{code:service}:kind==='plan'?{plans:service}:kind==='text'?{orchestration:{smart:service}}:{orchestration:service};
 return acceptanceBackend(services as unknown as TaskCenterServices);
}
it.each(['super','code','text','plan','legacy'] as const)('shows the saved %s result without creating checklist rounds or changing task decisions',kind=>{
 const record=structuredClone(records[kind]),before=JSON.stringify(record),directory=mkdtempSync(join(tmpdir(),'acceptance-existing-'));directories.push(directory);
 const service=new AcceptanceService(directory,adapter(kind,record)),target={kind,id:'existing'};
 const view=service.detail(target);
 expect(view.source.existingResult?.summary).toBe(summary);expect(view.source.existingResult?.review).toEqual({decision:'accept',reason,current:true});
 expect(view).toMatchObject({revision:0,checks:[],rounds:[],reviews:[],accepted:0,complete:false});
 expect(()=>service.assertAccepted(target)).not.toThrow();expect(JSON.stringify(record)).toBe(before);
 const db=new DatabaseSync(join(directory,'acceptance.sqlite'),{readOnly:true});try{expect(db.prepare('SELECT count(*) AS n FROM reports').get()?.n).toBe(0);}finally{db.close();}
});
it('distinguishes historical test evidence and stale approval from the current result',()=>{
 const record=structuredClone(records.code);record.acceptance.digest='old-artifact';
 const source=adapter('code',record).source({kind:'code',id:'existing'});
 expect(source.existingResult?.review?.current).toBe(false);
 expect(source.existingResult?.checks.find(c=>c.label==='current-test')?.current).toBe(true);
 expect(source.existingResult?.checks.find(c=>c.label==='old-test')).toMatchObject({status:'failed',current:false});
});
it('reads Codex-backed text task reports and does not invent an approval for an unreviewed result',()=>{
 const codex=structuredClone(records.legacy);const record={objective:'Codex text',createdAt:1,resultDigest:null,answer:null,codex};
 expect(adapter('text',record).source({kind:'text',id:'existing'}).existingResult?.review?.current).toBe(true);
 const pending={...records.super,state:'review',events:[],canAccept:true};
 expect(adapter('super',pending).source({kind:'super',id:'existing'}).existingResult?.review).toBeNull();
});
