import {afterEach,expect,it} from 'vitest';
import {mkdirSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTemp} from './helpers/private-temp';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {hasCompleteFileRead,projectSharedFileReadReview,projectWorkerExecutionEvidence} from '../src/server/orchestration/worker-execution-evidence.js';
import type {CommandRecord,ToolScope} from '../src/server/orchestration/types.js';

const cleanups:(()=>void)[]=[];
afterEach(()=>{for(const cleanup of cleanups.splice(0))cleanup();});
function example(startB:number,manyReads=false,reviewReads=false){
 const dir=realpathSync(privateTemp(join(tmpdir(),'worker-trace-'))),source=join(dir,'repo');mkdirSync(source);
 let now=1000;
 const store=new OrchestrationStore(join(dir,'state.sqlite'),{now:()=>now});
 cleanups.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const sha256=codeHash('test-data'),testFile='scope.test.mjs';
 const slot=(key:string)=>({goal:'Implement '+key,writeFiles:[key+'.mjs'],testFiles:[testFile],requiredOutputFields:['summary']});
 const shared={id:'F1',name:'input.txt',size:9,sha256,data:Buffer.from('test-data').toString('base64')};
 const run=store.createRun({objective:'Check evidence',coordinationPolicy:'adaptive-v1',codeContract:{version:1,...(reviewReads?{sharedFileReadVersion:1 as const}:{}),sourceRepo:source,workspaceRoot:join(dir,'work'),baseline:'a'.repeat(40),
  readFiles:['main.mjs','a.mjs','b.mjs',testFile],testFiles:[testFile],main:slot('main'),workers:{a:slot('a'),b:slot('b')}}},
  manyReads?[shared,{...shared,id:'F2',name:'other.txt'}]:[shared]);
 const lease=store.acquireLease(run.id,'controller',300000);
 function begin(c:CommandRecord,thread:string):ToolScope{
  store.claimCommand(lease,c.id);store.bindThread(lease,c.id,thread);store.beginSubmission(lease,c.id);store.ackCommand(lease,c.id,'turn-'+c.id);
  return {runId:run.id,commandId:c.id,owner:lease.owner,epoch:lease.epoch};
 }
 const main=begin(store.schedule(lease,[],[{role:'main',dedupeKey:'plan',input:'plan'}])[0],'main');
 store.planRun(main,{requestId:'plan',mode:'delegated',reason:'Separate slots',ownWork:'integrate',acceptance:'tests'});
 const tasks=['a','b'].map(taskKey=>store.delegate(main,{requestId:'task-'+taskKey,taskKey,capability:'analysis',instruction:'Use file',acceptance:'tested'}));
 store.finishCommand(lease,main.commandId,{status:'completed',text:JSON.stringify({status:'waiting',summary:'scheduled'})});
 const cmds=store.schedule(lease,[],tasks.map(t=>({role:'worker' as const,input:'Implement slot',dedupeKey:t.taskKey,taskId:t.id})));
 const scopes:ToolScope[]=[],publications:string[]=[];
 function start(i:number){scopes[i]=begin(cmds[i],'worker-'+i);}
 function work(i:number){
  const scope=scopes[i],t=tasks[i],actor=[t.id,t.revision,t.attempt].join(':'),test='test:'+actor+':passed';
  store.callTaskFileTool(scope,'butler_files',{});
  store.callTaskFileTool(scope,'butler_read_file',{id:'F1',limit:3});
  store.callTaskFileTool(scope,'butler_read_file',{id:'F1',offset:3});
  if(manyReads){
   for(let limit=1;limit<=20;limit++)store.callTaskFileTool(scope,'butler_read_file',{id:'F1',limit});
   store.callTaskFileTool(scope,'butler_read_file',{id:'F2'});
  }
  const publication={actor,treeHash:codeHash(i),contractHash:codeHash(run.codeContract),testReceipt:test};
  store.codeAccess(scope,(_r,_c,put)=>{
   put(test,{actor,treeHash:publication.treeHash,passed:true,exitCode:0,state:'completed'});
   put('published:'+actor,publication);
  });
  store.callTaskFileTool(scope,'butler_read_file',{id:'F1',offset:9});
  publications[i]=codeHash(publication);
  store.finishCommand(lease,scope.commandId,{status:'completed',text:JSON.stringify({taskId:t.id,attempt:1,answer:'done',evidence:'published'})});
 }
 now=1100;start(0);
 if(startB<1200){now=startB;start(1);if(reviewReads)store.callTaskFileTool(scopes[1],'butler_read_file',{id:'F1'});}
 now=1200;work(0);
 if(startB>=1200){now=startB;start(1);}
 now=1400;work(1);
 const review=begin(store.schedule(lease,[],[{role:'main',dedupeKey:'review',input:'inspect'}])[0],'main');
 for(const [i,t] of tasks.entries()){
  const actor=[t.id,t.revision,t.attempt].join(':');
  store.codeAccess(review,(_r,_c,put)=>put('inspected:'+actor,{commandId:review.commandId,publicationHash:publications[i]}));
  store.review(review,{requestId:'accept-'+i,taskId:t.id,resultId:store.snapshot(run.id).tasks[i].resultId!,decision:'accept',reason:'verified'});
 }
 return {store,run,sha256,cmds,tasks,review,lease,publications};
}
it('binds each accepted slot to its own publication, acknowledges real overlap and emits only snapshot metadata',()=>{
 const {store,run,sha256,cmds}=example(1150);
 const {workers,overlaps}=store.workerExecutionEvidence(run.id);
 expect(workers.map(w=>[w.slot,w.commandId,w.ackedAt,w.publishedAt,w.finishedAt])).toEqual([['a',cmds[0].id,1100,1200,1200],['b',cmds[1].id,1150,1400,1400]]);
 for(const w of workers)expect(w.fileAccesses).toEqual([{tool:'butler_files',at:w.publishedAt},{tool:'butler_read_file',at:w.publishedAt,fileId:'F1',sha256,format:'text',offset:0,nextOffset:3},{tool:'butler_read_file',at:w.publishedAt,fileId:'F1',sha256,format:'text',offset:3,nextOffset:null}]);
 expect(overlaps).toEqual([{ref:'worker-overlap:'+cmds.map(c=>c.id).join(':'),slots:['a','b'],commandIds:cmds.map(c=>c.id),startAt:1150,endAt:1200,durationMs:50}]);
});
it('bounds review context while retaining a read from a second file and excluding post-publication reads',()=>{
 const {store,run}=example(1150,true);
 for(const w of store.workerExecutionEvidence(run.id).workers){
  expect(w.fileAccesses).toHaveLength(12);expect(w.omittedFileAccesses).toBe(11);
  expect(w.fileAccesses.some(e=>e.tool==='butler_read_file'&&e.fileId==='F2')).toBe(true);
  expect(w.fileAccesses.some(e=>e.tool==='butler_read_file'&&e.offset===9)).toBe(false);
 }
});
it.each([1200,1250])('does not report a positive window for serial execution (second ack at %d)',time=>{
 const {store,run}=example(time);
 const evidence=store.workerExecutionEvidence(run.id);expect(evidence.workers).toHaveLength(2);expect(evidence.overlaps).toEqual([]);
});
it('excludes failed, superseded and wrongly attributed events from a successful sibling',()=>{
 const {store,run,cmds,sha256}=example(1150),snapshot=store.snapshot(run.id),a=cmds[0].id,b=cmds[1].id;
 const project=()=>projectWorkerExecutionEvidence(snapshot,key=>store.codeRecord(run.id,key),new Map([['F1',sha256]]));
 const end=snapshot.events.find(e=>e.type==='command.finished'&&e.payload.commandId===a)!;
 end.payload.status='failed';expect(project().workers.map(w=>w.slot)).toEqual(['b']);expect(project().overlaps).toEqual([]);
 end.payload.status='completed';
 const publication=snapshot.events.find(e=>e.type==='code.receipt'&&String(e.payload.receiptKey).startsWith('published:')&&e.payload.commandId===a)!;
 publication.payload.commandId=b;expect(project().workers.map(w=>w.slot)).toEqual(['b']);
 publication.payload.commandId=a;
 const worker=snapshot.commands.find(c=>c.id===a)!;
 worker.attempt=2;expect(project().workers.map(w=>w.slot)).toEqual(['b']);worker.attempt=1;
 const reads=snapshot.events.filter(e=>e.type==='task.files.accessed'&&e.payload.tool==='butler_read_file'&&e.payload.commandId===a);
 reads[0].runId='unrelated-run';reads[1].payload.sha256='0'.repeat(64);
 expect(project().workers[0].fileAccesses.map(r=>r.tool)).toEqual(['butler_files']);
});

it('requires continuous coverage of the same frozen file in one encoding, including its terminal page',()=>{
 const file={id:'F1',sha256:'a'.repeat(64)};
 const page=(offset:number,nextOffset:number|null)=>({tool:'butler_read_file',fileId:file.id,sha256:file.sha256,format:'text',offset,nextOffset});
 expect(hasCompleteFileRead([page(0,3),page(4,null)],file)).toBe(false);
 expect(hasCompleteFileRead([page(0,3),{...page(3,null),format:'base64'}],file)).toBe(false);
 expect(hasCompleteFileRead([page(0,3),{...page(3,null),fileId:'F2'},{...page(3,null),sha256:'other'}],file)).toBe(false);
 expect(hasCompleteFileRead([page(3,null),page(0,2),page(1,3)],file)).toBe(true);
 expect(hasCompleteFileRead([page(0,null)],file)).toBe(true);
});

it('binds the review to the final tree, both integrated attempts, and complete worker reads within the overlap',()=>{
 const {store,run,sha256,cmds,tasks,review,lease,publications}=example(1150,false,true);
 const files=[{id:'F1',sha256}];
 const final={contractHash:codeHash(run.codeContract),integrated:tasks.map(t=>t.id),ownFiles:['main.mjs']};
 store.callTaskFileTool(review,'butler_read_file',{id:'F1'});
 store.codeAccess(review,(_r,_c,put)=>{
  for(const [i,t] of tasks.entries())put('integrated:'+t.id,{actor:'main',publicationHash:publications[i]});
  put('final',final);
 });
 store.finishCommand(lease,review.commandId,{status:'completed',text:JSON.stringify({status:'waiting',summary:'verified'})});
 const snapshot=store.snapshot(run.id),digest=codeHash({final,report:snapshot.run.finalReport});
 const plan={strategy:'parallel-workers',workers:[{slot:'a'},{slot:'b'}],sharedFileRead:'each-executor'};
 const record=(key:string)=>key==='dsh-handoff'?{plan}:store.codeRecord(run.id,key);
 const verify=()=>projectSharedFileReadReview(snapshot,record,files,digest)!;
 const ok=verify();
 expect(ok.passed).toBe(true);
 expect(ok.windows).toEqual([{slots:['a','b'],startAt:1150,endAt:1200,reads:[
  {slot:'a',fileId:'F1',firstAt:1200,lastAt:1200},{slot:'b',fileId:'F1',firstAt:1150,lastAt:1150}]}]);
 expect(ok.evidenceRefs).toEqual(['final:'+digest,'main-file-read:'+review.commandId,...cmds.map(c=>'worker-execution:'+c.id),'worker-overlap:'+cmds.map(c=>c.id).join(':')]);
 expect(projectSharedFileReadReview(snapshot,record,files,'b'.repeat(64))?.passed).toBe(false);
 // Both readers have full-file receipts, but b's remaining reads were after a finished.
 const early=snapshot.events.find(e=>e.type==='task.files.accessed'&&e.createdAt===1150&&e.payload.commandId===cmds[1].id)!;
 early.payload.sha256='wrong';
 expect(verify()).toMatchObject({passed:false,windows:[],readers:expect.arrayContaining([expect.objectContaining({slot:'b'})])});
 early.payload.sha256=sha256;
 const sequence=early.sequence;
 const siblingFinish=snapshot.events.find(e=>e.key==='command.finished:'+cmds[0].id)!;
 early.createdAt=siblingFinish.createdAt;early.sequence=siblingFinish.sequence+1;
 expect(verify().passed).toBe(false);
 early.createdAt=1150;early.sequence=sequence;
 const integrated=snapshot.events.find(e=>e.payload.receiptKey==='integrated:'+tasks[1].id)!;
 integrated.payload.commandId=cmds[1].id;
 expect(verify().passed).toBe(false);
 plan.sharedFileRead='as-needed';expect(verify()).toBeUndefined();
});
