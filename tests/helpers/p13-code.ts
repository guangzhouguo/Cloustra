import { mkdtempSync, mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { OrchestrationStore } from '../../src/server/orchestration/store.js';
import { CodeWorkspace, prepareCodeRepository } from '../../src/server/orchestration/code-workspace.js';
import { codeHash, type CodeContract } from '../../src/server/orchestration/code-contract.js';
import type { ToolScope } from '../../src/server/orchestration/types.js';
import {gatewayHash,type GatewayContract} from '../../src/server/orchestration/gateway-contract.js';
export function p13Fixture(nested=false,gateway?:GatewayContract,configure?:(contract:CodeContract)=>void){
 const directory=realpathSync(mkdtempSync(join(tmpdir(),'p13-code-'))),source=join(directory,'source');mkdirSync(source);
 const workerFile=nested?'src/worker.mjs':'worker.mjs';
 for(const [p,text] of Object.entries({'main.mjs':'export const main=0;\n',[workerFile]:'export const worker=0;\n','tests.test.mjs':'import assert from "node:assert/strict"; assert.equal(1,1);\n'})){mkdirSync(join(source,p,'..'),{recursive:true});writeFileSync(join(source,p),text);}
 const git=(...args:string[])=>execFileSync('/usr/bin/git',args,{cwd:source,encoding:'utf8',env:{PATH:process.env.PATH,HOME:'/nonexistent',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).trim();
 git('init','-q');git('add','main.mjs',workerFile,'tests.test.mjs');git('-c','user.name=P13','-c','user.email=p13@example.invalid','commit','-qm','fixture baseline');
 const slot={goal:'Implement worker function',writeFiles:[workerFile],testFiles:['tests.test.mjs'],requiredOutputFields:['summary','tests','limits']};
 const contract:CodeContract={version:1,sourceRepo:source,baseline:git('rev-parse','HEAD'),workspaceRoot:join(directory,'owned'),readFiles:['main.mjs',workerFile,'tests.test.mjs'],testFiles:['tests.test.mjs'],main:{...slot,writeFiles:['main.mjs'],goal:'Implement main function'},workers:{fix:slot}};
 configure?.(contract);prepareCodeRepository(contract);
 let now=Date.now(),store=new OrchestrationStore(join(directory,'state.sqlite'),{now:()=>now});
 const run=store.createRun({objective:'Implement code',coordinationPolicy:'adaptive-v1',codeContract:contract,...(gateway?{gatewayContract:gateway}:{}),limits:{maxTasks:2,maxParallelWorkers:2,maxAttempts:2,maxMainTurns:6}}),lease=store.acquireLease(run.id,'owner',300000);
 const main=store.schedule(lease,[],[{role:'main',dedupeKey:'main',input:'code task'}])[0];store.claimCommand(lease,main.id);store.bindThread(lease,main.id,'main-thread');store.beginSubmission(lease,main.id);store.ackCommand(lease,main.id,'main-turn');
 const mainScope:ToolScope={...lease,commandId:main.id};delete (mainScope as any).expiresAt;
 store.planRun(mainScope,{requestId:'plan',mode:'delegated',reason:'Worker and main work independently',acceptance:'Tests pass',ownWork:'main.mjs'});
 const task=store.delegate(mainScope,{requestId:'delegate',taskKey:'fix',capability:'analysis',instruction:'Do your host slot',acceptance:'Host code tests'});
 store.finishCommand(lease,main.id,{status:'completed',text:JSON.stringify({status:'waiting',summary:'Dispatch worker'})});
 const worker=store.schedule(lease,[],[{role:'worker',taskId:task.id,dedupeKey:'worker',input:'code worker'}])[0];store.claimCommand(lease,worker.id);store.bindThread(lease,worker.id,gateway?'deepseek-thread-'+gatewayHash(worker.id):'worker-thread');if(!gateway){store.beginSubmission(lease,worker.id);store.ackCommand(lease,worker.id,'worker-turn');}
 const workerScope:ToolScope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:worker.id};
 let nextScope:ToolScope|undefined;
 const finishWorker=()=>{if(store.snapshot(run.id).commands.find(c=>c.id===worker.id)?.status==='completed')return;store.finishCommand(lease,worker.id,{status:'completed',text:JSON.stringify({taskId:task.id,attempt:1,answer:'Implemented',evidence:'publication'})});};
 const activateMain=()=>{if(nextScope)return nextScope;finishWorker();const c=store.schedule(lease,[],[{role:'main',dedupeKey:'main-review',input:'review code'}])[0];store.claimCommand(lease,c.id);store.bindThread(lease,c.id,'main-thread');store.beginSubmission(lease,c.id);store.ackCommand(lease,c.id,'review-turn');return nextScope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:c.id};};
 return {directory,source,contract,run,task,lease,main,worker,get mainScope(){return activateMain();},workerScope,get store(){return store;},reopen(){store.close();store=new OrchestrationStore(join(directory,'state.sqlite'),{now:()=>now});},advance(){now+=400000;},workspace(scope=workerScope,crash?:(key:string)=>void){return new CodeWorkspace(store,scope,crash);},seedPassed(scope=workerScope){const state=new CodeWorkspace(store,scope).state();store.codeAccess(scope,(_r,_c,put)=>put(`test:${state.actor}:unit-synthetic`,{state:'completed',treeHash:state.treeHash,passed:true}));},finishWorker,accept(){new CodeWorkspace(store,activateMain()).inspect(task.id);store.review(activateMain(),{requestId:'accept',taskId:task.id,resultId:store.snapshot(run.id).tasks[0].resultId!,decision:'accept',reason:'Inspected exact code and tests'});},codeHash};
}
