import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {workbenchKeyring} from '../web-passwords.mjs';

async function fixture(onModelSaved){
  const binding={accountId:randomUUID(),brainId:randomUUID()},sessionId=randomUUID();
  const offer={ticket:randomUUID(),publicKey:Buffer.alloc(65,4).toString('base64')};
  const setup={configured:false,offer},proof={...binding,sessionId,csrfToken:'fixture-csrf',setup};
  const input={ticket:offer.ticket,publicKey:Buffer.alloc(65,5).toString('base64'),
    model:'deepseek-flash',box:{iv:'A'.repeat(16),data:'B'.repeat(48)}};
  const traffic=[],state={focused:true,expectedInput:input,reply:()=>Response.json({configured:true})};
  const event={sender:{isFocused:()=>state.focused}};
  const accounts={
    origin:'https://hub.example.test',generation:1,
    data:{account:{id:binding.accountId,brainId:binding.brainId,username:'fixture'},
      session:{id:sessionId,expiresAt:Date.now()+60000},hosts:[{id:binding.brainId}]},
    credential:id=>{assert.equal(id,binding.accountId);return {token:'fixture-only'};},
    request:async(path,{body})=>{
      traffic.push('website RPC');
      assert.equal(path,'website-passwords');
      assert.deepEqual(body.operation,{action:'status'});
      return {value:{check:null}};
    },
    fetch:async(url,init)=>{
      const method=init.method??'GET';
      traffic.push(method);
      assert.equal(url,accounts.origin+'/computers/'+binding.brainId+'/api/credentials/model-setup');
      assert.equal(init.redirect,'error');
      assert.equal(init.headers.Origin,accounts.origin);
      if(method==='GET'){
        assert.equal(init.body,undefined);
        assert.equal(init.headers['X-Cloustra-Model-Edit'],'1');
        assert.equal(init.headers['X-Cloustra-Model-Manage'],'1');
        return state.get?.()??Response.json(proof);
      }
      assert.equal(method,'POST');
      assert.equal(init.headers['X-Cloustra-Model-Manage'],state.expectedInput.intent==='manage'?'1':undefined);
      assert.equal(init.headers['X-Butler-Token'],proof.csrfToken);
      assert.deepEqual(JSON.parse(init.body),{binding,sessionId,input:state.expectedInput});
      return state.reply();
    },
  };
  const bridge=workbenchKeyring(accounts,e=>assert.equal(e,event),undefined,undefined,onModelSaved);
  const connect=async()=>(await bridge(event,null)).handle;
  const handle=await connect();
  const call=(raw,owner=handle)=>bridge(event,owner,raw);
  const send=(value,owner)=>call({action:'model-setup',input:value},owner);
  return {accounts,proof,setup,input,state,traffic,connect,send,call};
}

test('the existing account vault can manage model setup without replacing the password operations',async()=>{
  const ring=await fixture();
  assert.deepEqual(await ring.call({action:'status'}),{check:null});
  assert.equal(await ring.call(null),true);
  assert.deepEqual(await ring.send(null),ring.setup);
  assert.deepEqual(await ring.send(ring.input),{configured:true});
  assert.deepEqual(ring.traffic,['website RPC','GET','POST']);
});

test('model setup returns only the offer and admits one sealed submission on its issuing handle',async()=>{
  const f=await fixture();
  await assert.rejects(f.send(f.input));
  assert.deepEqual(await f.send(null),f.setup);
  assert.deepEqual(await f.send(f.input),{configured:true});
  await assert.rejects(f.send(f.input));
  assert.deepEqual(f.traffic,['GET','POST']);
});

test('the overlay refreshes the viewer once after a confirmed write without forwarding any data',async()=>{
  const notifications=[];
  const f=await fixture((...args)=>notifications.push(args));
  await f.send(null);
  assert.deepEqual(notifications,[]);
  await f.send(f.input);
  await assert.rejects(f.send(f.input));
  assert.deepEqual(notifications,[[]]);
});

test('the desktop bridge accepts one signed, sealed edit only after a matching edit offer',async()=>{
  const f=await fixture();
  const {ticket,publicKey,box}=f.input;
  const edit={ticket,publicKey,box,intent:'edit',owner:{
    publicKey:Buffer.alloc(91,1).toString('base64'),signature:Buffer.alloc(64,2).toString('base64'),
  }};
  f.state.expectedInput=edit;
  await f.send(null);
  await assert.rejects(f.send(edit));
  f.proof.setup={configured:true,edit:{offer:f.setup.offer,activeId:randomUUID(),generation:randomUUID(),
    baseUrl:'https://api.deepseek.com/anthropic',model:'deepseek-flash'}};
  assert.deepEqual(await f.send(null),f.proof.setup);
  await assert.rejects(f.send(f.input));
  await f.send(null);
  await assert.rejects(f.send({...edit,apiKey:'fixture-plaintext'}));
  await assert.rejects(f.send({...edit,owner:undefined}));
  assert.deepEqual(await f.send(edit),{configured:true});
  await assert.rejects(f.send(edit));
  assert.deepEqual(f.traffic,['GET','GET','GET','POST']);
});

test('a new workbench handle cannot inherit the previous offer',async()=>{
  const f=await fixture();
  await f.send(null);
  const replacement=await f.connect();
  await assert.rejects(f.send(f.input));
  await assert.rejects(f.send(f.input,replacement));
  assert.deepEqual(f.traffic,['GET']);
});

test('a configured host clears an outstanding offer and cannot receive another setup',async()=>{
  const f=await fixture();
  await f.send(null);
  f.proof.setup={configured:true};
  assert.deepEqual(await f.send(null),{configured:true});
  await assert.rejects(f.send(f.input));
  assert.deepEqual(f.traffic,['GET','GET']);
});

test('model setup requires focus before submission and before accepting the receipt',async()=>{
  const f=await fixture();
  await f.send(null);
  f.state.focused=false;
  await assert.rejects(f.send(f.input));
  assert.deepEqual(f.traffic,['GET']);
  f.state.focused=true;
  f.state.reply=()=>{f.state.focused=false;return Response.json({configured:true});};
  await assert.rejects(f.send(f.input));
  assert.deepEqual(f.traffic,['GET','POST']);
});

test('the account, brain and session must match both the proof and the current workbench',async()=>{
  for(const field of ['accountId','brainId','sessionId']){
    const f=await fixture();
    f.proof[field]=randomUUID();
    await assert.rejects(f.send(null),field);
    await assert.rejects(f.send(f.input),field);
    assert.deepEqual(f.traffic,['GET']);
  }
  for(const change of [a=>a.generation++,a=>{a.data.account.id=randomUUID();},
    a=>{a.data.session.id=randomUUID();},a=>{a.data.session.expiresAt=0;},
    a=>{a.data.account.brainId=randomUUID();a.data.hosts.push({id:a.data.account.brainId});}]){
    const f=await fixture();
    await f.send(null);
    change(f.accounts);
    await assert.rejects(f.send(f.input));
    assert.deepEqual(f.traffic,['GET']);
  }
});

test('a different ticket or a plaintext field never reaches the host',async()=>{
  for(const extra of [{ticket:randomUUID()},{apiKey:'fixture-plaintext'}]){
    const f=await fixture();
    await f.send(null);
    await assert.rejects(f.send({...f.input,...extra}));
    assert.deepEqual(f.traffic,['GET']);
  }
});

test('concurrent and later retries cannot duplicate an uncertain submission',async()=>{
  const f=await fixture();
  await f.send(null);
  f.state.reply=()=>{throw Error('response lost');};
  const results=await Promise.allSettled([f.send(f.input),f.send(f.input)]);
  assert.deepEqual(results.map(r=>r.status),['rejected','rejected']);
  await assert.rejects(f.send(f.input));
  assert.deepEqual(f.traffic,['GET','POST']);
});


async function managementFixture(){
  const notifications=[];
  const f=await fixture((...args)=>notifications.push(args));
  const {ticket,publicKey,box}=f.input;
  const command={ticket,publicKey,box,intent:'manage',owner:{
    publicKey:Buffer.alloc(91,1).toString('base64'),signature:Buffer.alloc(64,2).toString('base64'),
  }};
  const generation=randomUUID(),activeId=randomUUID();
  const catalog={custody:'brain',keeperDigest:'b'.repeat(64),generation,activeId,storage:'keychain',
    connections:[{id:activeId,name:'Dev',baseUrl:'https://api.deepseek.com/anthropic',model:'deepseek-flash',
      configured:true,turns:0,lastUsedAt:null}],assignments:[]};
  f.state.expectedInput=command;
  f.proof.setup={configured:true,management:{generation,offer:f.setup.offer}};
  return {...f,command,catalog,notifications};
}

test('the model manager notifies only once for a confirmed change, never for a catalog, targets or test read',async()=>{
  const {send,proof,state,command,catalog,notifications}=await managementFixture();
  const changed={...catalog,generation:randomUUID()};
  for(const managed of [
    {kind:'catalog',catalog},
    {kind:'targets',targets:{projects:[],sessions:[]}},
    {kind:'test',result:{ok:true,message:'OK'}},
    {kind:'catalog',catalog:changed,changed:true},
  ]){
    assert.deepEqual(await send(null),proof.setup);
    const response={configured:true,managed};
    state.reply=()=>Response.json(response);
    assert.deepEqual(await send(command),response);
    assert.deepEqual(notifications,managed.changed?[[]]:[]);
    await assert.rejects(send(command));
  }
});

test('management offers accept only the signed command for this ticket, intent, account and focused workbench',async()=>{
  const f=await managementFixture();
  for(const invalid of [f.input,{...f.command,intent:'edit'},{...f.command,ticket:randomUUID()}]){
    await f.send(null);
    await assert.rejects(f.send(invalid));
    await assert.rejects(f.send(f.command));
  }
  await f.send(null);
  await assert.rejects(f.send({...f.command,apiKey:'fixture-plaintext'}));
  f.state.focused=false;
  await assert.rejects(f.send(f.command));
  f.state.focused=true;
  f.accounts.data.session.id=randomUUID();
  await assert.rejects(f.send(f.command));
  assert.deepEqual(f.traffic,['GET','GET','GET','GET']);
  assert.deepEqual(f.notifications,[]);
});

test('model manager rejects an offer as receipt, an unexpected receipt, a leaked key or a lost response without retry',async()=>{
  const f=await managementFixture();
  for(const value of [{configured:true},f.proof.setup,
    {configured:true,managed:{kind:'catalog',catalog:{...f.catalog,apiKey:'fixture-plaintext'}}},null]){
    await f.send(null);
    f.state.reply=()=>{if(!value)throw Error('lost');return Response.json(value);};
    await assert.rejects(f.send(f.command));
    await assert.rejects(f.send(f.command));
  }
  f.proof.setup={configured:true,managed:{kind:'catalog',catalog:f.catalog}};
  await assert.rejects(f.send(null));
  f.proof.setup=f.setup;
  await f.send(null);
  f.state.expectedInput=f.input;
  f.state.reply=()=>Response.json({configured:true,managed:{kind:'catalog',catalog:f.catalog}});
  await assert.rejects(f.send(f.input));
  assert.deepEqual(f.notifications,[]);
  assert.equal(f.traffic.filter(method=>method==='POST').length,5);
});

test('model requests relay only the specific server status codes and never an arbitrary error body',async()=>{
  const f=await managementFixture();
  for(const [status,code] of [[409,'MODEL_BUSY'],[409,'MODEL_MANAGED'],[409,'MODEL_CHANGED'],[400,'MODEL_ENDPOINT']]){
    const failure=()=>Response.json({code},{status});
    f.state.get=failure;
    await assert.rejects(f.send(null),{message:code});
    f.state.get=undefined;
    await f.send(null);
    f.state.reply=failure;
    await assert.rejects(f.send(f.command),{message:code});
  }
  for(const [status,message] of [[409,'MODEL_MANAGE_CONFLICT'],[403,'MODEL_MANAGE_DENIED'],
    [400,'MODEL_MANAGE_INVALID'],[503,'MODEL_MANAGE_UNAVAILABLE']]){
    await f.send(null);
    f.state.reply=()=>Response.json({code:'fixture-plaintext'},{status});
    await assert.rejects(f.send(f.command),{message});
  }
  f.state.get=()=>new Response('Conflict',{status:409});
  await assert.rejects(f.send(null),{message:'MODEL_SETUP_EXISTS'});
  assert.deepEqual(f.notifications,[]);
});
