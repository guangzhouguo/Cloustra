import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {idleCodexReceipts,desktopUpgradeWorkPending} from '../../../src/shared/desktop-update-work.mjs';

test('historical running receipts require live idle status and an empty native queue before update',async()=>{
 const records=[{requestId:'old',threadId:'thread',turnId:'turn',status:'running'},{requestId:'queued',threadId:'thread',turnId:null,status:'queued'}];
 let state='idle',queue=[],offline=false;const calls=[];
 const bridge={request:async(method)=>{calls.push(method);if(offline)throw Error('Offline');return method==='thread/read'?{thread:{status:{type:state}}}:{data:queue};}};
 assert.deepEqual([...await idleCodexReceipts(records,bridge)],['old']);
 state='notLoaded';assert.deepEqual([...await idleCodexReceipts(records,bridge)],['old']);
 state='active';assert.equal((await idleCodexReceipts(records,bridge)).size,0);
 state='idle';queue=[{id:'pending'}];assert.equal((await idleCodexReceipts(records,bridge)).size,0);
 queue=[];offline=true;assert.equal((await idleCodexReceipts(records,bridge)).size,0);
 assert.ok(calls.every(method=>['thread/read','thread/queue/list'].includes(method)));
 assert.equal(records[0].status,'running');
});
test('live idle receipts do not bypass HTTP work, other tasks, or an unconfirmed receipt',async()=>{
 const root=await mkdtemp(join(tmpdir(),'update-work-'));
 const db=new DatabaseSync(join(root,'codex-deliveries.sqlite'));
 try{
  db.exec("CREATE TABLE codex_deliveries(requestId TEXT,status TEXT);INSERT INTO codex_deliveries VALUES ('old','running')");
  assert.equal(desktopUpgradeWorkPending(root,0),true);
  assert.equal(desktopUpgradeWorkPending(root,0,new Set(['old'])),false);
  assert.equal(desktopUpgradeWorkPending(root,1,new Set(['old'])),true);
  db.exec("INSERT INTO codex_deliveries VALUES ('new','queued')");
  assert.equal(desktopUpgradeWorkPending(root,0,new Set(['old'])),true);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});

for(const fixture of [
 {path:'brain-inference/native-desktop/native-desktop.sqlite',schema:"CREATE TABLE turns(state TEXT);INSERT INTO turns VALUES ('active')",release:"UPDATE turns SET state='released'"},
 {path:'mail/mail.sqlite',schema:`CREATE TABLE mail_sends(payload TEXT);INSERT INTO mail_sends VALUES ('{"status":"sending"}')`,release:`UPDATE mail_sends SET payload='{"status":"sent"}'`},
])test('Windows update waits for imported background work: '+fixture.path,async()=>{
 const root=await mkdtemp(join(tmpdir(),'update-imported-work-'));
 await mkdir(dirname(join(root,fixture.path)),{recursive:true});
 const db=new DatabaseSync(join(root,fixture.path));
 try{
  db.exec(fixture.schema);
  assert.equal(desktopUpgradeWorkPending(root,0),true);
  db.exec(fixture.release);
  assert.equal(desktopUpgradeWorkPending(root,0),false);
 }finally{db.close();await rm(root,{recursive:true,force:true});}
});
