import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMacOwnerConfirmation} from '../mac-owner-confirmation.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const request=(operation='safe-storage')=>({type:'mac-auth-request',requestId:randomUUID(),sessionId:randomUUID(),operation});
const status=({requestId,sessionId})=>({type:'mac-auth-status',requestId,sessionId});
const result=({requestId,operation},state)=>({requestId,operation,state});
const file='/fixture/owner-selected.pkg';
function fixture(overrides={}){
 const owner={deviceId:'device',deviceName:'Test Mac',accountId:'owner',generation:1};
 const log=[],clock={now:0};
 const call=createMacOwnerConfirmation({identity:()=>owner,now:()=>clock.now,stillRequested:async()=>true,
  confirm:async value=>{log.push(value);return true;},choosePackage:async()=>file,
  openInstaller:async path=>{log.push(path);},checkStorage:()=>{log.push('checked');},...overrides});
 return {owner,log,call,clock};
}

test('strict request and status schemas accept no paths, credentials, commands or model approvals',async()=>{
 const q=request(),{call,log}=fixture();
 for(const input of [null,[],{},status(q),{...q,requestId:'bad'},{...q,sessionId:1},{...q,operation:'unlock'},
  {...q,type:'approve'},{...q,path:file},{...q,command:'run'},{...q,password:'fixture'},{...q,approved:true},
  {...status(q),operation:q.operation}])await assert.rejects(call(input),/无效/);
 await assert.rejects(fixture({identity:()=>null}).call(q),/无效/);
 assert.deepEqual(log,[]);
});

test('only one confirmation for retries, bound to the operation, session and local identity',async()=>{
 const q=request(),{call,owner,log}=fixture();
 const replies=await Promise.all([call(q),call({...q})]);
 assert.deepEqual(replies,[result(q,'pending'),result(q,'pending')]);
 await tick();
 assert.deepEqual(await call(status(q)),result(q,'storage-ready'));
 const same={...q,requestId:q.requestId.toUpperCase()};
 assert.deepEqual(await call(same),result(same,'storage-ready'));
 assert.deepEqual(log,[{deviceName:'Test Mac',sessionId:q.sessionId,operation:q.operation,signal:log[0].signal},'checked']);
 await assert.rejects(call({...q,operation:'install-package'}),/无效/);
 await assert.rejects(call({...status(q),sessionId:randomUUID()}),/无效/);
 owner.generation++;
 await assert.rejects(call(status(q)),/无效/);
 assert.equal(log.length,2);
});

test('only an explicit yes permits the owner to select a package, with no path in the reply',async()=>{
 for(const approval of [undefined,async()=>false,async()=>1,async()=>true]){
  const q=request('install-package'),{call,log}=fixture({confirm:approval});
  assert.deepEqual(await call(q),result(q,'pending'));
  await tick();
  const approved=await approval?.()===true;
  assert.deepEqual(await call(status(q)),result(q,approved?'installer-opened':'denied'));
  assert.deepEqual(log,approved?[file]:[]);
 }
 const q=request('install-package'),{call,log}=fixture({choosePackage:async()=>undefined});
 await call(q);await tick();
 assert.deepEqual(await call(status(q)),result(q,'denied'));
 assert.equal(log.length,1);
});

test('refuses a second prompt, aborts on timeout and ignores a late approval',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const wait=Promise.withResolvers();
 let signal;
 const {call,log,clock}=fixture({confirm:input=>{signal=input.signal;return wait.promise;}});
 const q=request(),other=request();
 await call(q);clock.now=6000;
 assert.deepEqual(await call(other),result(other,'unavailable'));
 t.mock.timers.tick(120000);
 assert.equal(signal.aborted,true);
 wait.resolve(true);await tick();
 assert.deepEqual(await call(q),result(q,'expired'));
 assert.deepEqual(await call(other),result(other,'unavailable'));
 assert.deepEqual(log,[]);
});

test('rechecks identity and deadline before confirmation, after approval and after package selection',async()=>{
 for(const phase of ['before','approve','choose','late']){
  const q=request('install-package');
  let confirmed=0,selected=0;
  const {call,owner,clock,log}=fixture({
   confirm:async()=>{confirmed++;if(phase==='approve')owner.accountId='other';return true;},
   choosePackage:async()=>{selected++;if(phase==='choose')owner.deviceId='other';if(phase==='late')clock.now=120000;return file;},
  });
  const pending=call(q);
  if(phase==='before')owner.generation++;
  await pending;await tick();
  if(phase==='late')assert.deepEqual(await call(status(q)),result(q,'expired'));
  else await assert.rejects(call(status(q)),/无效/);
  assert.equal(confirmed,phase==='before'?0:1);
  assert.equal(selected,['before','approve'].includes(phase)?0:1);
  assert.deepEqual(log,[]);
 }
});

test('keeps an expired chooser exclusive until it closes and drops the late selection',async()=>{
 const selection=Promise.withResolvers(),q=request('install-package');
 const {call,clock,log}=fixture({choosePackage:()=>selection.promise});
 await call(q);await tick();
 clock.now=120000;
 assert.deepEqual(await call(status(q)),result(q,'expired'));
 const next=request();
 assert.deepEqual(await call(next),result(next,'unavailable'));
 selection.resolve(file);await tick();
 assert.equal(log.includes(file),false);
 const fresh=request();
 assert.deepEqual(await call(fresh),result(fresh,'pending'));
 await tick();
 assert.deepEqual(await call(status(fresh)),result(fresh,'storage-ready'));
});

test('suppresses native errors, preserves uncertain results and never retries automatically',async()=>{
 for(const key of ['checkStorage','openInstaller','confirm','choosePackage']){
  let calls=0;
  const {call}=fixture({[key]:()=>{calls++;throw Error(file);}});
  const q=request(key==='checkStorage'?'safe-storage':'install-package');
  await call(q);await tick();
  assert.deepEqual(await call(q),result(q,key==='openInstaller'?'unconfirmed':'unavailable'));
  assert.equal(calls,1);
 }
 const q=request('install-package'),wait=Promise.withResolvers();
 const {call,clock}=fixture({openInstaller:()=>wait.promise});
 await call(q);await tick();
 clock.now=120000;
 assert.deepEqual(await call(status(q)),result(q,'unconfirmed'));
 wait.resolve();await tick();
 assert.deepEqual(await call(q),result(q,'unconfirmed'));
});

test('rate limits new request IDs even across sessions and keeps status checks available',async()=>{
 const {call,clock,log}=fixture();
 for(const [at,state] of [[0,'pending'],[1000,'unavailable'],[5000,'pending'],[10000,'pending'],[16000,'unavailable'],[60000,'pending']]){
  clock.now=at;
  const q=request();
  assert.deepEqual(await call(q),result(q,state));
  await tick();
  assert.deepEqual(await call(status(q)),result(q,state==='pending'?'storage-ready':state));
 }
 assert.equal(log.filter(v=>v==='checked').length,4);
});

test('refuses paused or archived requests after approval and again after package selection',async()=>{
 for(const operation of ['safe-storage','install-package']){
  const q=request(operation);
  let reads=0;
  const {call,log}=fixture({stillRequested:async()=>++reads===1&&operation==='install-package'});
  await call(q);await tick();
  assert.equal((await call(status(q))).state,'unavailable');
  assert.equal(log.length,1);
 }
});
