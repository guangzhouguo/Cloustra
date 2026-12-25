import test from 'node:test';
import assert from 'node:assert/strict';
import {AccountHostConnection} from '../account-host-connection.mjs';
import {requestLocalJSON} from '../local-request.mjs';
function fixture(){
 const calls=[],states=[],accounts={generation:1,origin:'https://account.example',status:'online',data:{account:{id:'owner'},session:{id:'session'},hosts:[]},async mutate(path,body){calls.push([path,body]);return {ticket:'fixture'};}};
 let setup={configured:false};
 const local=async(path,body)=>{calls.push([path,body]);if(path==='api/computers/setup')return setup;if(path==='api/computers/account/link'){setup={configured:true,hostId:'host',origin:accounts.origin};accounts.data.hosts=[{id:'host'}];return {hostId:'host',restartRequired:true};}if(path==='api/bootstrap')return {tasks:[]};if(path==='api/codex-server')return {sessions:[]};return {};};
 const options={accounts,local,onState:state=>states.push(state),onUpdated:async()=>{}};
 return {accounts,calls,states,options,setSetup:value=>setup=value,make:()=>new AccountHostConnection(options)};
}
test('one successful account login enrolls and activates the local host without another invite',async()=>{
 const f=fixture(),connection=f.make();await Promise.all([connection.connect(),connection.connect()]);
 assert.equal(f.calls.filter(([path])=>path==='api/computers/account/link').length,1);
 assert.equal(f.calls.filter(([path])=>path==='api/computers/restart').length,1);assert.equal(f.states.at(-1).status,'activating');
});
test('signing back in on a removed computer reclaims its existing registration once without creating a duplicate',async()=>{
 const f=fixture();f.setSetup({configured:true,hostId:'host',origin:f.accounts.origin,restartRequired:false});
 const connection=f.make();await connection.connect();
 assert.deepEqual(f.calls.filter(([path])=>path==='link-ticket'),[['link-ticket',{action:'claim'}]]);
 assert.deepEqual(f.accounts.data.hosts,[{id:'host'}]);
 connection.close();
 await f.make().connect();
 assert.equal(f.calls.filter(([path])=>path==='api/computers/account/link').length,1);
});
test('an already owned host keeps its identity and does not enroll again',async()=>{
 const f=fixture();f.setSetup({configured:true,hostId:'host',origin:f.accounts.origin,restartRequired:false});f.accounts.data.hosts=[{id:'host'}];
 await f.make().connect();assert.equal(f.calls.some(([path])=>path==='link-ticket'||path==='api/computers/restart'),false);assert.equal(f.states.at(-1).status,'ready');
});
test('a restored account waits for a cold host and checks the existing registration once in either startup order',async()=>{
 for(const hostFirst of [false,true]){
  const f=fixture();f.options.waitForHost=true;
  f.setSetup({configured:true,hostId:'host',origin:f.accounts.origin,restartRequired:false});f.accounts.data.hosts=[{id:'host'}];
  const connection=f.make();
  if(hostFirst)await connection.setHostReady(true);
  else{
   await Promise.all([connection.connect(),connection.connect()]);
   assert.equal(f.calls.length,0);assert.equal(f.states.at(-1).status,'connecting');
  }
  await (hostFirst?connection.connect():connection.setHostReady(true));
  await connection.setHostReady(true);
  assert.deepEqual(f.calls.map(([path])=>path),['api/computers/setup']);
  assert.equal(f.states.at(-1).status,'ready');connection.close();
 }
});
test('a failed startup can recover once without replaying a failed registration',async()=>{
 const f=fixture();f.options.waitForHost=true;
 const original=f.options.local;f.options.local=async(path,...args)=>{
  if(path==='api/computers/account/link'){f.calls.push([path]);throw Error('fixture interrupted');}
  return original(path,...args);
 };
 const connection=f.make();await connection.connect();await connection.setHostReady(false);
 assert.equal(f.states.at(-1).status,'failed');assert.equal(f.calls.length,0);
 await connection.setHostReady(true);await connection.setHostReady(true);
 assert.equal(f.states.at(-1).status,'failed');assert.match(f.states.at(-1).message,/fixture interrupted/);
 assert.deepEqual(f.calls.map(([path])=>path),['api/computers/setup','link-ticket','api/computers/account/link']);
 connection.close();
});
test('delayed host readiness cannot connect a stale, signed-out or closed session',async()=>{
 for(const change of ['switched','signed-out','closed','offline']){
  const f=fixture();f.options.waitForHost=true;const connection=f.make();await connection.connect();
  if(change==='closed')connection.close();
  if(change==='switched'){f.accounts.generation++;f.accounts.data.account.id='another';}
  if(change==='signed-out')f.accounts.data=null;
  if(change==='offline')f.accounts.status='offline';
  await connection.setHostReady(true);assert.equal(f.calls.length,0);
  if(change==='offline')assert.equal(f.states.at(-1).status,'failed');
  connection.close();
 }
});
test('active work postpones activation and a logout during enrollment cannot restart the host',async()=>{
 const f=fixture(),original=f.options.local;f.options.local=(path,body)=>path==='api/computers/restart'?Promise.reject(Error('任务仍在进行')):original(path,body);
 await f.make().connect();assert.equal(f.calls.some(([path])=>path==='api/computers/restart'),false);assert.equal(f.states.at(-1).status,'failed');
 const g=fixture(),read=g.options.local;g.options.local=async(path,body)=>{const value=await read(path,body);if(path==='api/computers/account/link'){g.accounts.generation++;g.accounts.data=null;}return value;};
 await g.make().connect();assert.equal(g.calls.some(([path])=>path==='api/computers/restart'),false);assert.equal(g.states.some(state=>state.status==='ready'||state.status==='activating'),false);
});
test('the actual local request boundary checks identity again after acquiring the local token',async()=>{
 let finish,valid=true;const calls=[],session={fetch:async url=>{calls.push(url);return new Promise(resolve=>finish=()=>resolve({ok:true,json:async()=>({csrfToken:'fixture'})}));}};
 const result=requestLocalJSON(session,new URL('http://127.0.0.1/'),'api/computers/restart',{whenIdle:true},{assertCurrent:()=>{if(!valid)throw Error('帐号已切换');}});
 valid=false;finish();await assert.rejects(result,/帐号已切换/);assert.deepEqual(calls,['http://127.0.0.1/api/bootstrap']);
});
test('joining a different server is refused without overwriting the saved host',async()=>{
 const f=fixture();f.setSetup({configured:true,origin:'https://other.example'});await f.make().connect();
 assert.equal(f.calls.some(([path])=>path==='link-ticket'),false);assert.equal(f.states.at(-1).status,'failed');
});

test('waits for account activation without touching local enrollment and connects normally after activation',async()=>{
 const f=fixture(),connection=f.make();f.accounts.data.account.activation='pending';await connection.connect();
 assert.deepEqual(f.calls,[]);assert.equal(f.states.at(-1).status,'awaiting-activation');
 f.accounts.data.account.activation='active';await connection.connect();assert.equal(f.calls.filter(([path])=>path==='api/computers/account/link').length,1);connection.close();
});

test('an activated development login prepares a preview for both new and already owned computers',async()=>{
 for(const configured of [false,true]){
  const f=fixture();f.setSetup({channel:'development',configured,hostId:configured?'host':undefined,origin:f.accounts.origin,restartRequired:false});
  if(configured)f.accounts.data.hosts=[{id:'host'}];
  const original=f.options.local;let preview=false;
  f.options.local=async(path,body,options)=>{
   if(path==='api/developer/latest'){options.assertCurrent();preview=true;return {enabled:true,selected:'verified-build'};}
   if(path==='api/computers/restart')assert.equal(preview,true,'preview must exist before activation');
   return original(path,body);
  };
  const connection=f.make();await connection.connect();connection.close();
  assert.equal(preview,true);assert.equal(f.calls.filter(([path])=>path==='api/computers/account/link').length,configured?0:1);
  assert.equal(f.states.at(-1).status,configured?'ready':'activating');
 }
});

test('preview preparation is gated by activation and never runs for stable installations',async()=>{
 for(const [channel,activation] of [['development','pending'],['stable','active']]){
  const f=fixture();f.setSetup({channel,configured:true,hostId:'host',origin:f.accounts.origin});f.accounts.data.hosts=[{id:'host'}];f.accounts.data.account.activation=activation;
  await f.make().connect();assert.equal(f.calls.some(([path])=>path==='api/developer/latest'),false);
 }
});

test('a stable desktop cannot enroll or prepare a preview through a development backend',async()=>{
 const f=fixture();f.options.channel='stable';f.setSetup({channel:'development',configured:false});
 const connection=f.make();await connection.connect();connection.close();
 assert.deepEqual(f.calls.map(([path])=>path),['api/computers/setup']);
 assert.equal(f.states.at(-1).status,'failed');
});

test('a failed preview does not discard a successful connection or enroll a second host',async()=>{
 const f=fixture();f.setSetup({channel:'development',configured:true,hostId:'host',origin:f.accounts.origin});f.accounts.data.hosts=[{id:'host'}];
 const original=f.options.local;f.options.local=async(path,body)=>{if(path==='api/developer/latest')throw Error('构建不完整');return original(path,body);};
 await f.make().connect();assert.equal(f.states.at(-1).status,'ready');assert.equal(f.states.at(-1).previewReady,false);assert.match(f.states.at(-1).message,/开发预览.*构建不完整/);
 assert.equal(f.calls.some(([path])=>path==='link-ticket'||path==='api/computers/restart'),false);
});

test('logout while preparing a preview cannot publish a stale ready state or restart',async()=>{
 const f=fixture();f.setSetup({channel:'development',configured:true,hostId:'host',origin:f.accounts.origin,restartRequired:true});f.accounts.data.hosts=[{id:'host'}];
 const original=f.options.local;let guarded=false;
 f.options.local=async(path,body,options)=>{if(path==='api/developer/latest'){f.accounts.generation++;f.accounts.data=null;assert.throws(options.assertCurrent,/帐号已切换/);guarded=true;return {};}return original(path,body);};
 const connection=f.make();await connection.connect();connection.close();assert.equal(guarded,true);
 assert.equal(f.calls.some(([path])=>path==='api/computers/restart'),false);assert.equal(f.states.some(s=>['ready','activating'].includes(s.status)),false);
});
