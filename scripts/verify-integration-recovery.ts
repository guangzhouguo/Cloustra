/** Live regression on a fresh isolated product job; hold its old main writer through recovery. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';
import {CodeProductService,type CodeProductOptions} from '../src/server/orchestration/code-product.js';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {createOwnedAdapterFactory} from '../src/server/orchestration/owned-runtime.js';
import type {AgentAdapter} from '../src/server/orchestration/types.js';

const {values}=parseArgs({options:{live:{type:'boolean'},startup:{type:'string'},manifest:{type:'string'},output:{type:'string'}}});
if(!values.live||!values.startup||!values.manifest||!values.output||!isAbsolute(values.output))
  throw Error('Required: --live --startup FILE --manifest PREPARED_MANIFEST --output NEW_ABSOLUTE_DIR');
const startup=JSON.parse(readFileSync(values.startup,'utf8'));
const item=JSON.parse(readFileSync(values.manifest,'utf8')).cases.find((c:{id:string})=>c.id==='independent-modules');
assert.ok(item?.profile,'Prepare the standard independent-modules fixture first');
mkdirSync(values.output,{mode:0o700});
const root=realpathSync(values.output),codexBin=realpathSync(startup.codexBin);
const competingRoot=join(root,'competing-writer');
mkdirSync(competingRoot,{mode:0o700});
let holder:AgentAdapter|undefined;
const record:Record<string,unknown>={};
const options:CodeProductOptions={dataDir:join(root,'code'),codexBin,model:startup.mainModel,profiles:[item.profile],
  sessionOptions:(_id,dataDir)=>({adapterFactory:(_store,ledger)=>{
    const native={dataDir,dbPath:join(dataDir,'orchestration.sqlite'),codexBin,receiptMode:ledger?.policy.receiptMode,workflowMode:ledger?.policy.workflowMode};
    const owned=createOwnedAdapterFactory(native);
    const competitor=createOwnedAdapterFactory({...native,dataDir:competingRoot});
    return Object.assign((...args:Parameters<typeof owned>)=>{
      const [command,,snapshot]=args,adapter=owned(...args);
      if(!holder&&command.role==='main'&&command.threadId&&snapshot.tasks.length===2&&snapshot.tasks.every(t=>t.status==='submitted')){
        const resume=adapter.resumeThread.bind(adapter);
        adapter.resumeThread=async threadId=>{
          holder=competitor(...args);
          await holder.start();
          await holder.resumeThread(threadId);
          record.originalWriterHeld=true;
          checkpoint=workerEvidence(native.dbPath);
          return resume(threadId);
        };
      }
      return adapter;
    },{prepareRecovery:owned.prepareRecovery});
  }})};

const workerEvidence=(dbPath:string)=>{
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    const workers=db.prepare("SELECT body FROM commands WHERE role='worker' ORDER BY id").all();
    const publications=db.prepare("SELECT key,body FROM code_state WHERE key LIKE 'published:%' ORDER BY key").all();
    return {workers:workers.length,publications:publications.length,workerHash:codeHash(workers),publicationHash:codeHash(publications)};
  }finally{db.close();}
};
let checkpoint:ReturnType<typeof workerEvidence>|undefined;
const service=new CodeProductService(options);
async function settled(id:string){
  const deadline=Date.now()+600000;
  while(service.detail(id).active){if(Date.now()>deadline)throw Error('Timed out waiting for job');await delay(1000);}
  return service.detail(id);
}
try{
  const preview=service.preview({requestId:randomUUID(),profileId:item.profile.id,objective:item.objective,executionMode:'parallel',
    economics:{version:1,tokenLimit:600000,maxRequests:16,elapsedMsLimit:1800000,reserveTokens:{codex:100000,deepseek:16000},contextMode:'minimal',receiptMode:'compact-v1',planningMode:'contract-v1'}});
  const {id}=service.create({requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});
  const dbPath=join(options.dataDir,'sessions',id,'orchestration.sqlite');
  await service.action(id,{action:'execute',requestId:randomUUID()});
  const final=await settled(id);
  assert.equal(record.originalWriterHeld,true);
  assert.ok(checkpoint);
  assert.equal(checkpoint.workers,2);assert.equal(checkpoint.publications,2);
  const db=new DatabaseSync(dbPath,{readOnly:true});
  try{
    const rebinding=db.prepare("SELECT payload FROM events WHERE type='command.integration_rebinding'").all();
    assert.equal(rebinding.length,1);
    const event=JSON.parse(String(rebinding[0].payload));
    const command=JSON.parse(String(db.prepare('SELECT body FROM commands WHERE id=?').get(event.commandId)?.body));
    record.freshNativeBinding=command.status==='completed'&&!!command.threadId&&!!command.turnId&&
      command.previousMainThreadId===event.previousMainThreadId&&command.threadId!==event.previousMainThreadId;
    assert.equal(record.freshNativeBinding,true);
    record.integrationSubmissions=db.prepare("SELECT COUNT(*) AS n FROM events WHERE type='command.submission' AND json_extract(payload,'$.commandId')=?").get(command.id)?.n;
    assert.equal(record.integrationSubmissions,1);
  }finally{db.close();}
  record.failedCommands=final.commands.filter(c=>c.status==='failed'||c.status==='unknown').length;
  record.retryCommands=final.commands.filter(c=>c.retryOf).length;
  assert.equal(record.failedCommands,0);assert.equal(record.retryCommands,0);
  const after=workerEvidence(dbPath);
  record.workerCommandsUnchanged=after.workerHash===checkpoint.workerHash;record.publicationsUnchanged=after.publicationHash===checkpoint.publicationHash;
  record.finalVerified=final.final?.verified??false;record.integrated=final.final?.integrated.length??0;
  const checks=final.stages.filter(s=>s.key.startsWith('test:main:')&&s.treeHash===final.final?.treeHash).map(s=>s.passed);
  record.checks=checks;
  record.acceptedWorkers=final.tasks.filter(t=>t.status==='accepted'&&t.attempt===1).length;
  assert.deepEqual(checkpoint,after);assert.equal(final.status,'completed');assert.equal(record.finalVerified,true);
  assert.equal(record.integrated,2);assert.equal(record.acceptedWorkers,2);assert.ok(checks.length>0&&checks.every(passed=>passed===true));
}finally{
  try{await service.close();}finally{try{await holder?.close();}finally{writeFileSync(join(root,'result.json'),JSON.stringify(record,null,2)+'\n',{mode:0o600});}}
}
