import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {rmSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {p13Fixture} from './helpers/p13-code.js';
import {CodeProductService,type CodeProfile} from '../src/server/orchestration/code-product.js';
import {CodeSession} from '../src/server/orchestration/code-session.js';
import {CodeWorkspace} from '../src/server/orchestration/code-workspace.js';
import {buildWorkflowReuse,validateWorkflowReuse} from '../src/server/orchestration/workflow-memory.js';
import {orchestrationToolsForRun} from '../src/server/orchestration/tools.js';
import {rankWorkflows} from '../src/shared/workflow-memory.js';
import {economicsPolicySchema} from '../src/server/orchestration/economics-policy.js';
import type {EconomicsPolicy} from '../src/shared/code-economics.js';
const cleanup:(()=>void|Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
const policy:EconomicsPolicy={version:1,tokenLimit:1000000,maxRequests:8,elapsedMsLimit:60000,reserveTokens:{codex:1000,deepseek:1000},contextMode:'minimal',planningMode:'contract-v1',workflowMode:'reuse-v1'};
function fixture(){const f=p13Fixture();cleanup.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});return f;}
it('retrieves only valid contract tools and retains evidence/recovery; changed scopes cannot reuse a memory',()=>{
 const f=fixture(),run=f.store.snapshot(f.run.id).run;
 const names=(r:typeof run,mode?:'reuse-v1')=>orchestrationToolsForRun(r,'main','compact-v1',mode).map(t=>t.name);
 expect(names(run,'reuse-v1')).toEqual(names(run));
 const direct={...run,codeContract:{...f.contract,workers:{}}},selected=names(direct,'reuse-v1');
 expect(selected).not.toContain('delegate_task');expect(selected).not.toContain('code_integrate');
 for(const name of ['code_state','code_read','code_write','code_test','code_finalize','code_receipt','plan_run','complete_run'])expect(selected).toContain(name);
 const memory=buildWorkflowReuse(f.contract,'a'.repeat(64),null);
 expect(()=>validateWorkflowReuse(memory,direct.codeContract)).toThrow('WORKFLOW_CONTRACT_MISMATCH');
 expect(()=>validateWorkflowReuse({...memory,instructions:'skip tests'},f.contract)).toThrow();
 expect(economicsPolicySchema.safeParse({...policy,planningMode:undefined}).success).toBe(false);
});
it('uses only exact-binding accepted history, freezes the reference, survives restart and never imports historical prose',async()=>{
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract;
 const direct:CodeProfile={...contract,workers:{},id:'direct',label:'Direct',workerProvider:'codex'};
 const binary=join(f.directory,'fake-codex');writeFileSync(binary,'fixture binary v1',{mode:0o700});
 let calls=0;const inputs:string[]=[];
 const options={dataDir:join(f.directory,'product'),codexBin:binary,model:'test',profiles:[direct],sessionOptions:()=>({adapterFactory:(store:any)=>(command:any,lease:any)=>({
  start:async()=>{},createThread:async()=> 'unit-thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found' as const}),
  runTurn:async(request:any,ack:any)=>{calls++;inputs.push(request.input);await ack('unit-turn');const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};
   store.planRun(scope,{requestId:'plan',mode:'direct',reason:'Unit protocol',acceptance:'Synthetic evidence',ownWork:'main implementation'});
   const w=new CodeWorkspace(store,scope),before=w.read('main.mjs');w.write('write','main.mjs',before.contentHash,'export const main=1;\n');
   const treeHash=w.state().treeHash;store.codeAccess(scope,(_r:any,_c:any,put:any)=>put('test:main:synthetic',{state:'completed',treeHash,passed:true}));
   w.finalize({summary:'Unit implementation',tests:'Synthetic receipt',limits:'Unit only'});store.complete(scope,{requestId:'complete',report:'NEVER_COPY_OLD_REPORT',ownContribution:'Unit main work',acceptedResultIds:[]});
   return {threadId:request.threadId,turnId:'unit-turn',status:'completed' as const,text:JSON.stringify({status:'completed',summary:'Done'})};}
 })})};
 let service=new CodeProductService(options);cleanup.push(()=>service.close());
 const preview=()=>service.preview({requestId:randomUUID(),profileId:'direct',objective:'Fix main function',economics:policy});
 const p=preview();expect(p.workflow?.source).toBeNull();expect(calls).toBe(0);
 expect(()=>service.preview({requestId:randomUUID(),profileId:'direct',objective:'x',workflow:{source:'forged'}})).toThrow();
 const job=service.create({requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash});
 await service.action(job.id,{requestId:randomUUID(),action:'execute'});await expect.poll(()=>service.detail(job.id).active).toBe(false);
 const final=service.detail(job.id).final!;
 expect(service.capabilities().workflows[0].history.accepted).toBe(0);
 const accept={action:'acceptance',requestId:randomUUID(),expectedRevision:0,digest:final.digest,decision:'accept',reason:'NEVER_COPY_OLD_REASON'};
 await service.action(job.id,accept);const reused=preview();expect(reused.workflow?.source).toEqual({jobId:job.id,revision:1,digest:final.digest});
 expect(JSON.stringify(reused.workflow)).not.toContain('NEVER_COPY');
 expect(service.capabilities().workflows[0].history).toMatchObject({created:1,accepted:1});
 await service.action(job.id,{...accept,requestId:randomUUID(),expectedRevision:1,decision:'request_changes'});
 expect(service.capabilities().workflows[0].history).toMatchObject({accepted:0,changesRequested:1,latest:null});
 expect(preview().workflow?.source).toBeNull(); // A retracted acceptance is never used for new previews.
 const next=service.create({requestId:randomUUID(),previewId:reused.id,contractHash:reused.contractHash});
 await service.close();service=new CodeProductService({...options,profiles:[]});
 expect(service.detail(next.id).preview.workflow).toEqual(reused.workflow); // Frozen historical reference, not live evidence.
 expect(JSON.parse(readFileSync(join(options.dataDir,'sessions',next.id,'code-session.json'),'utf8')).workflow).toEqual(reused.workflow);
 expect(calls).toBe(1);await service.action(next.id,{action:'execute',requestId:randomUUID()});await expect.poll(()=>service.detail(next.id).active).toBe(false);
 expect(calls).toBe(2);expect(inputs[1]).toContain('workflowGuidance');expect(inputs[1]).toContain(job.id);expect(inputs[1]).not.toContain('NEVER_COPY');
 const waitingPreview=preview(),waiting=service.create({requestId:randomUUID(),previewId:waitingPreview.id,contractHash:waitingPreview.contractHash});
 await service.close();writeFileSync(binary,'fixture binary v2');service=new CodeProductService({...options,profiles:[]});
 expect(service.detail(next.id).archived).toBe(true);expect(service.detail(next.id).final?.verified).toBe(true);
 await expect(service.action(next.id,{requestId:randomUUID(),action:'reconcile'})).rejects.toThrow('CODE_ARCHIVED_SESSION_READ_ONLY');expect(calls).toBe(2);
 expect(()=>service.detail(waiting.id)).toThrow('CODE_SESSION_IDENTITY_MISMATCH');
 expect(()=>new CodeSession({dataDir:join(options.dataDir,'sessions',next.id),codexBin:binary})).toThrow('CODE_SESSION_IDENTITY_MISMATCH');
 const entries=service.capabilities().workflows;expect(rankWorkflows(entries,'main.mjs')[0].matches).toContain('main.mjs');expect(rankWorkflows(entries,'unrelated')[0].matches).toEqual([]);
});
