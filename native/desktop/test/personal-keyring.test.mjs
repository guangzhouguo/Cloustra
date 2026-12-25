import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {workbenchKeyring} from '../web-passwords.mjs';

test('workbench keyring rejects other frames, stale sessions, lost focus and unchecked payloads',async()=>{
  const account={id:randomUUID(),brainId:randomUUID(),username:'fixture'};
  let trusted=true,calls=0;
  const accounts={generation:1,data:{account,session:{id:randomUUID(),expiresAt:Date.now()+60000},hosts:[{id:account.brainId}]},
    request:async(path,{body})=>{
      calls++;assert.equal(path,'website-passwords');
      assert.deepEqual(body.binding,{accountId:account.id,brainId:account.brainId});
      return {value:{marker:true}};
    }};
  const event={sender:{}};
  const handle=workbenchKeyring(accounts,e=>{if(e!==event||!trusted)throw Error('untrusted');});
  const status={action:'status'};
  await assert.rejects(handle({sender:{}},null));
  const a=await handle(event,null);
  assert.deepEqual(Object.keys(a).sort(),['binding','handle','owner']);
  await assert.rejects(handle(event,a.handle,{action:'put',password:'fixture'}));
  await assert.rejects(handle(event,a.handle,{action:'list',site:'0'.repeat(64)}));
  assert.deepEqual(await handle(event,a.handle,status),{marker:true});
  const b=await handle(event,null);
  await assert.rejects(handle(event,a.handle,status));
  trusted=false;await assert.rejects(handle(event,b.handle,status));
  trusted=true;accounts.generation++;await assert.rejects(handle(event,b.handle,status));
  const c=await handle(event,null);
  accounts.request=async()=>{accounts.data.session.id=randomUUID();return {value:{marker:true}};};
  await assert.rejects(handle(event,c.handle,status));
  assert.equal(calls,1);
});
