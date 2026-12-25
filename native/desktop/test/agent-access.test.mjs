import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {workbenchKeyring} from '../web-passwords.mjs';

test('only a focused local keyring can enroll device SSH and the locked panel sees no grant IDs',async()=>{
 const brainId=randomUUID(),accounts={
  generation:1,data:{account:{id:randomUUID(),brainId},session:{id:randomUUID(),expiresAt:Date.now()+60000},hosts:[{id:brainId}]},
  request:async()=>({value:{salt:'fixture',check:{iv:'A'.repeat(16),data:'AAAA'}}}),
 };
 let focused=true,calls=0;
 const event={sender:{isFocused:()=>focused}},action={action:'device-ssh',operation:'status'};
 const permit={available:()=>true,manage:(_p,input,check)=>{check();calls++;assert.equal(input.operation,'status');return [];}};
 const local=workbenchKeyring(accounts,()=>{},'fixture',undefined,undefined,permit);
 const remote=workbenchKeyring(accounts,()=>{},undefined,undefined,()=>assert.fail('SSH must not trigger a model refresh'));
 const info=await local(event,null),overlay=await remote(event,null);
 assert.equal(info.deviceSsh,true);assert.equal(overlay.deviceSsh,undefined);
 assert.equal(info.deviceSshGrants,undefined);
 await assert.rejects(local(event,info.handle,action));
 await local(event,info.handle,{action:'status'});await remote(event,overlay.handle,{action:'status'});
 await assert.rejects(remote(event,overlay.handle,action));
 focused=false;await assert.rejects(local(event,info.handle,action));
 focused=true;assert.deepEqual(await local(event,info.handle,action),[]);
 accounts.generation++;await assert.rejects(local(event,info.handle,action));
 assert.equal(calls,1);
});

test('agent access stays on the focused, bound workbench and never falls back to website RPC',async()=>{
  const binding={accountId:randomUUID(),brainId:randomUUID()},sessionId=randomUUID();
  const status={action:'status'},action={action:'agent-access',input:status};
  const proof={...binding,sessionId,csrfToken:'fixture-csrf'};
  let focused=true,afterProof=()=>{},calls=0;
  const traffic=[],event={sender:{isFocused:()=>focused}};
  const accounts={
    origin:'https://hub.example.test',generation:1,
    data:{account:{id:binding.accountId,brainId:binding.brainId,username:'fixture'},
      session:{id:sessionId,expiresAt:Date.now()+60000},hosts:[{id:binding.brainId}]},
    request:async(path,{body})=>{
      calls++;assert.equal(path,'website-passwords');assert.deepEqual(body.operation,status);
      return {value:{salt:'fixture',check:{iv:'A'.repeat(16),data:'AAAA'}}};
    },
    credential:id=>{assert.equal(id,binding.accountId);return {token:'fixture-only'};},
    fetch:async(url,init)=>{
      assert.equal(url,accounts.origin+'/computers/'+binding.brainId+'/api/credentials/website-passwords');
      assert.equal(init.redirect,'error');assert.equal(init.headers.Origin,accounts.origin);
      traffic.push(init.method??'GET');
      if(!init.method){afterProof();return Response.json(proof);}
      assert.equal(init.headers['X-Butler-Token'],proof.csrfToken);
      assert.deepEqual(JSON.parse(init.body),{binding,sessionId,operation:action});
      return Response.json({updated:true});
    },
  };
  const bridge=workbenchKeyring(accounts,e=>assert.equal(e,event));
  const {handle}=await bridge(event,null);
  await assert.rejects(bridge(event,handle,action));
  await bridge(event,handle,status);
  await assert.rejects(bridge({sender:event.sender},handle,action));
  await assert.rejects(bridge(event,handle,{...action,sessionId}));
  focused=false;await assert.rejects(bridge(event,handle,action));
  assert.deepEqual(traffic,[]);
  focused=true;
  assert.deepEqual(await bridge(event,handle,action),{updated:true});
  assert.deepEqual(traffic.splice(0),['GET','POST']);
  afterProof=()=>{focused=false;};
  await assert.rejects(bridge(event,handle,action));
  assert.deepEqual(traffic.splice(0),['GET']);
  focused=true;afterProof=()=>{accounts.generation++;};
  await assert.rejects(bridge(event,handle,action));
  assert.deepEqual(traffic,['GET']);assert.equal(calls,1);
});
