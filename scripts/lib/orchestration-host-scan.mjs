/** Read-only maintenance preflight. Never instantiate stores or migrate data. */
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,readdirSync,readFileSync} from 'node:fs';
import {join,relative} from 'node:path';
const fail=code=>{throw Object.assign(Error(code),{code});};
const ensure=(v,c='HOST_SCAN_CORRUPT')=>{if(!v)fail(c);};
const active=new Set(['dispatching','acked','unknown']);
const gatewayPending=new Set(['prepared','dispatching','streaming','unknown']);
function walk(root,visit){
 for(const entry of readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'))){
  const path=join(root,entry.name);ensure(!entry.isSymbolicLink(),'HOST_PATH_SYMLINK');
  if(entry.isDirectory())walk(path,visit);else{ensure(entry.isFile()&&lstatSync(path).nlink===1,'HOST_FILE_UNSAFE');visit(path);}
 }
}
function body(value){const v=JSON.parse(value);ensure(v&&typeof v==='object'&&!Array.isArray(v));return v;}
function inspectOrchestration(db,tables,result){
 const runs=new Map(db.prepare('SELECT id,body FROM runs').all().map(r=>[r.id,body(r.body)]));
 const commands=new Map(db.prepare('SELECT id,run_id,role,task_id,attempt,status,body FROM commands').all().map(r=>{
  const b=body(r.body);ensure(runs.has(r.run_id)&&b.id===r.id&&b.runId===r.run_id&&b.status===r.status&&['queued','dispatching','acked','unknown','completed','failed'].includes(r.status));
  return [r.id,{...r,revision:b.taskRevision}];
 }));
 const retries=new Map();
 for(const r of db.prepare('SELECT source_command_id,target_command_id,run_id FROM command_retries').all()){
  const source=commands.get(r.source_command_id),target=commands.get(r.target_command_id);
  ensure(source&&target&&source.status==='failed'&&source.run_id===r.run_id&&target.run_id===r.run_id&&source.role===target.role&&source.task_id===target.task_id);
  retries.set(source.id,target.id);
 }
 const retried=c=>{
  const seen=new Set();let current=c;
  while(retries.has(current.id)){ensure(!seen.has(current.id));seen.add(current.id);current=commands.get(retries.get(current.id));}
  return current!==c&&current.status==='completed';
 };
 // Validate every retry chain, including chains unrelated to an unknown receipt.
 for(const c of commands.values())retried(c);
 const settled=c=>c.status==='completed'||c.status==='failed'&&retried(c);
 result.active+=Number(db.prepare('SELECT count(*) n FROM leases WHERE expires_at>?').get(Date.now()).n);
 result.unknown+=[...commands.values()].filter(c=>active.has(c.status)).length;
 const records=tables.has('code_state')?db.prepare('SELECT rowid AS sequence,run_id,key,body FROM code_state ORDER BY rowid').all().map(r=>({...r,value:body(r.body)})):[];
 for(const r of records)ensure(runs.has(r.run_id));
 for(const r of records){
  const v=r.value;
  // A partial write remains actionable even if a terminal command/run claims success.
  if(r.key.startsWith('effect:')&&['prepared','unknown','conflict'].includes(v.state)){result.unknown++;continue;}
  if(!r.key.startsWith('test:')||v.state!=='unknown')continue;
  const runCommands=[...commands.values()].filter(c=>c.run_id===r.run_id);
  const actorCommands=runCommands.filter(c=>v.actor==='main'?c.role==='main':c.role==='worker'&&`${c.task_id}:${c.revision}:${c.attempt}`===v.actor);
  const final=records.some(x=>x.run_id===r.run_id&&x.key==='final'&&typeof x.value.treeHash==='string');
  const finalSettled=runs.get(r.run_id).status==='completed'&&final&&runCommands.length>0&&runCommands.every(settled);
  const retested=actorCommands.length>0&&actorCommands.every(settled)&&typeof v.treeHash==='string'&&records.some(x=>x.run_id===r.run_id&&x.sequence>r.sequence&&x.key.startsWith('test:')&&x.value.actor===v.actor&&x.value.treeHash===v.treeHash&&x.value.state==='completed'&&x.value.passed===true);
  const replaced=actorCommands.length>0&&actorCommands.every(c=>c.status==='failed'&&retried(c));
  if(finalSettled||retested||replaced)result.historicalUnknown++;else result.unknown++;
 }
 for(const table of ['gateway_requests','gateway_code_rounds'])if(tables.has(table)){
  for(const row of db.prepare(`SELECT command_id,run_id,body FROM ${table}`).all()){
   const v=body(row.body),c=commands.get(row.command_id);ensure(c&&c.run_id===row.run_id&&(!v.commandId||v.commandId===c.id));
   if(!gatewayPending.has(v.state))continue;
   if(c.status==='failed'&&retried(c))result.historicalUnknown++;else result.unknown++;
  }
 }
}
export function scanManagedData(dataDir){
 const result={active:0,unknown:0,historicalUnknown:0,observed:[],databases:[],sessions:0};
 if(!existsSync(dataDir))return result;
 ensure(!lstatSync(dataDir).isSymbolicLink(),'HOST_PATH_SYMLINK');
 walk(dataDir,path=>{
  if(path.endsWith('/code-session.json')){const identity=body(readFileSync(path,'utf8'));if(identity.kind==='butler-controlled-code-v2')result.economicsVersion=1;if(identity.economics?.receiptMode)result.receiptProjectionVersion=1;if(identity.economics?.planningMode)result.contractPlanningVersion=1;if(identity.economics?.workflowMode)result.workflowMemoryVersion=1;}
  if(!path.endsWith('.sqlite')||path.endsWith('/instance.sqlite')||path.includes('/workspaces/'))return;
  const db=new DatabaseSync(path,{readOnly:true});
  try{
   db.exec('PRAGMA query_only=ON; BEGIN');
   const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
   const rel=relative(dataDir,path);
   const kind=tables.has('runs')||tables.has('commands')||rel.endsWith('orchestration.sqlite')?'orchestration':tables.has('catalog_environment')||rel.endsWith('catalog.sqlite')?'catalog':tables.has('previews')||tables.has('jobs')||rel.endsWith('product.sqlite')?'product':null;
   const version=Number(db.prepare('PRAGMA user_version').get().user_version);
   if(rel.endsWith('economics.sqlite')){ensure(version===1&&tables.has('policy')&&tables.has('calls')&&tables.has('events'),'HOST_SCHEMA_UNSUPPORTED');result.economicsVersion=1;const policies=db.prepare('SELECT value FROM policy').all().map(r=>body(r.value));if(policies.some(p=>p.receiptMode))result.receiptProjectionVersion=1;if(policies.some(p=>p.planningMode))result.contractPlanningVersion=1;if(policies.some(p=>p.workflowMode))result.workflowMemoryVersion=1;}
   if(kind)ensure(version===({orchestration:17,catalog:1,product:0}[kind]),'HOST_SCHEMA_UNSUPPORTED');
   const schemaHash=createHash('sha256').update(JSON.stringify(db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all())).digest('hex');
   result.databases.push({path:rel,kind,version,schemaHash});if(kind)result.observed.push({kind,version});
   if(kind==='orchestration'){
    ensure(Number(db.prepare('PRAGMA application_id').get().application_id)===0x4d424f31,'HOST_SCHEMA_UNSUPPORTED');
    result.sessions++;inspectOrchestration(db,tables,result);
   }
   if(kind==='product'){result.unknown+=Number(db.prepare("SELECT count(*) n FROM requests WHERE state='pending'").get().n);const previews=db.prepare('SELECT value FROM previews').all().map(r=>body(r.value));if(previews.some(v=>v.economics))result.economicsVersion=1;if(previews.some(v=>v.economics?.receiptMode))result.receiptProjectionVersion=1;if(previews.some(v=>v.economics?.planningMode))result.contractPlanningVersion=1;if(previews.some(v=>v.economics?.workflowMode))result.workflowMemoryVersion=1;}
   if(kind==='catalog')ensure(tables.has('catalog_profiles')&&tables.has('catalog_batches'),'HOST_SCHEMA_UNSUPPORTED');
   db.exec('ROLLBACK');
  }catch(e){if(e.code?.startsWith('HOST_'))throw e;fail('HOST_SCAN_CORRUPT');}finally{db.close();}
 });return result;
}
