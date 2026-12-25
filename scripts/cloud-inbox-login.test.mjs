import {test} from 'vitest';
import assert from 'node:assert/strict';
import {resumeCloudInbox} from './cloud-inbox-login.mjs';

test('disabled login never starts Codex; a live bridge is left intact',async()=>{
  let calls=[];
  const run=async action=>{calls.push(action);return {canSend:true};};
  await resumeCloudInbox(false,run);
  assert.deepEqual(calls,[]);
  await resumeCloudInbox(true,run);
  assert.deepEqual(calls,['status']);
});
test('opted-in cold login starts through the existing guarded shared launcher',async()=>{
  const calls=[];
  const result=await resumeCloudInbox(true,async action=>{calls.push(action);return {canSend:action==='start'};});
  assert.deepEqual(calls,['status','start']);
  assert.equal(result.canSend,true);
});
test('an ordinary running desktop or version mismatch is never forcibly restarted',async()=>{
  const calls=[];
  const result=await resumeCloudInbox(true,async action=>{calls.push(action);if(action==='start')throw Error('existing desktop');return {canSend:false};});
  assert.equal(result.canSend,false);
  assert.deepEqual(calls,['status','start']);
  assert.match(result.reason,/existing desktop/);
});
test('restart-safe setup reopens the native desktop instead of starting an old pinned runtime',async()=>{
 const calls=[];
 await resumeCloudInbox(true,async action=>{calls.push(action);return {canSend:false};},true);
 assert.deepEqual(calls,['status','open-desktop']);
});
