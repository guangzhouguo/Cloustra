import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

/** Read live native status without resuming threads, sending messages or
 * rewriting historical receipts whose terminal status was never recorded. */
export async function idleCodexReceipts(records,bridge){
 const idle=new Set(),threads=new Map();
 for(const record of records){
  if(!record.turnId||!['running','accepted'].includes(record.status))continue;
  if(!threads.has(record.threadId)){
   let quiet=false;
   try{
    const state=await bridge.request('thread/read',{threadId:record.threadId,includeTurns:false});
    if(['idle','notLoaded'].includes(state.thread?.status?.type)){
     const queue=await bridge.request('thread/queue/list',{threadId:record.threadId});
     quiet=Array.isArray(queue.data)&&queue.data.length===0&&!queue.nextCursor;
    }
   }catch{/* An unavailable native owner cannot prove that a receipt is idle. */}
   threads.set(record.threadId,quiet);
  }
  if(threads.get(record.threadId))idle.add(record.requestId);
 }
 return idle;
}

export function desktopUpgradeWorkPending(dataDir,active,idleReceipts=new Set()){
 if(active>0)return true;
 const checks=[
  ['state.sqlite','tasks',"status IN ('queued','running')"],
  ['account-phones.sqlite','turns',"state='planning'"],
  ['uw.sqlite','uw_tasks',"status IN ('queued','running','waiting','sending')"],
  ['uw-chatgpt.sqlite','chat_requests',"status IN ('queued','running')"],
  ['codex-deliveries.sqlite','codex_deliveries',"status IN ('submitting','accepted','running','queued')"],
  ['agents.sqlite','records',"kind='runs' AND json_extract(body,'$.status') IN ('queued','running')"],
  ['browser.sqlite','browser_jobs',"json_extract(record,'$.job.status') IN ('queued','running') OR json_type(record,'$.job.verification')='object'"],
  ['codex-teams/teams.sqlite','runs',"json_extract(body,'$.phase') IN ('planning','workers','synthesis')"],
  ['agent-workbench/codex-server.sqlite','sessions',"COALESCE(json_extract(body,'$.state') NOT IN ('idle','completed','failed'),1)"],
  ['brain-inference/native-desktop/native-desktop.sqlite','turns',"state NOT IN ('released','terminal')"],
  ['mail/mail.sqlite','mail_sends',"json_extract(payload,'$.status')='sending'"],
 ];
 for(const [name,table,where]of checks){
  const path=join(dataDir,name);if(!existsSync(path))continue;
  let db;
  try{
   db=new DatabaseSync(path,{readOnly:true});
   if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
   if(table==='codex_deliveries'){
    if(db.prepare(`SELECT requestId FROM ${table} WHERE ${where}`).all().some(record=>!idleReceipts.has(record.requestId)))return true;
   }else if(Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get().n)>0)return true;
  }catch{return true;}finally{db?.close();}
 }
 return false;
}
