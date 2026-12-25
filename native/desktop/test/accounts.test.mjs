import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeviceCatalog} from '../devices.mjs';
import {targetPartition} from '../browser-target.mjs';
import {restoreOwnedWebsiteEntries} from '../browser-state.mjs';
const {AccountClient}=await import('../accounts.mjs').catch(()=>({}));
const accountId='11111111-1111-4111-8111-111111111111',hostId='22222222-2222-4222-8222-222222222222',clientId='33333333-3333-4333-8333-333333333333',origin='https://account.example',token='t'.repeat(43);
const state={account:{id:accountId,username:'owner',brainId:hostId},session:{id:clientId,deviceName:'C',createdAt:Date.now(),expiresAt:Date.now()+100000},csrfToken:'c'.repeat(64),hosts:[{id:hostId,name:'B',platform:'darwin',online:true,url:origin+'/computers/'+hostId+'/'}]};
const encryption={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from([...s].reverse().join('')),decryptString:b=>[...b.toString()].reverse().join('')};
async function fixture(run){const profile=await mkdtemp(join(tmpdir(),'cloustra-native-account-'));try{assert.equal(typeof AccountClient,'function');await run(profile);}finally{await rm(profile,{recursive:true,force:true});}}
const fake=async(url,init)=>{if(String(url).endsWith('/logout'))return new Response('{}');return new Response(JSON.stringify(state),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});};
test('signed-out startup does not access the system keychain without saved credentials',()=>fixture(async profile=>{
 let keychainReads=0;
 const client=new AccountClient({profile,origin,safeStorage:{...encryption,isEncryptionAvailable(){keychainReads++;return true;}}});
 await client.load();assert.equal(keychainReads,0);assert.equal(client.snapshot().profile,null);assert.equal(client.warning,undefined);
}));
test('persists an encrypted session, restores it, and excludes the bearer from renderer state',()=>fixture(async profile=>{
 const client=new AccountClient({profile,safeStorage:encryption,fetch:fake,origin});await client.login('login',{username:'owner',password:'never-save-password',deviceName:'C'});
 assert.equal(client.snapshot().profile.username,'owner');assert.doesNotMatch(JSON.stringify(client.snapshot()),new RegExp(token+'|never-save-password'));assert.doesNotMatch(await readFile(join(profile,'account.json'),'utf8'),new RegExp(token+'|never-save-password'));
 const restored=new AccountClient({profile,safeStorage:encryption,fetch:fake});await restored.load();assert.equal(restored.credential(accountId).token,token);await restored.refresh();assert.equal(restored.snapshot().hosts[0].id,hostId);
 await restored.logout();assert.equal(restored.snapshot().profile,null);await assert.rejects(readFile(join(profile,'account.json')));
}));
test('fails closed when encrypted storage is unavailable and rejects mismatched host directories',()=>fixture(async profile=>{
 const locked=new AccountClient({profile,safeStorage:{isEncryptionAvailable:()=>false},fetch:fake,origin});await assert.rejects(locked.login('login',{username:'owner',password:'p',deviceName:'C'}),/安全存储/);
 const bad=new AccountClient({profile,safeStorage:encryption,origin,fetch:async()=>new Response(JSON.stringify({...state,hosts:[{...state.hosts[0],url:'https://other.example/'}]}),{headers:{'Set-Cookie':'__Host-cloustra-account='+token}})});await assert.rejects(bad.login('login',{}));
}));
test('changing account clears the remembered connected entrance',()=>fixture(async profile=>{
 let value=state;const fetch=async()=>new Response(JSON.stringify(value),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});
 const client=new AccountClient({profile,safeStorage:encryption,fetch,origin});await client.login('login',{});await client.setConnectionDevice(state.hosts[0].url);
 value={...state,account:{...state.account,id:clientId},hosts:[]};await client.login('login',{});assert.equal(client.connectionDeviceId,null);
}));
test('a delayed refresh cannot restore an account after logout',()=>fixture(async profile=>{
 let finish;const client=new AccountClient({profile,safeStorage:encryption,fetch:fake,origin});await client.login('login',{});client.fetch=()=>new Promise(r=>finish=r);const pending=client.refresh();await client.logout({remote:false});finish(new Response(JSON.stringify(state)));await pending;assert.equal(client.snapshot().profile,null);
}));
const registered={channel:'stable',configured:true,origin},fresh={channel:'stable',configured:false};
const bundled='https://default.example';
function stableAccount(profile,options={}){
 const calls=[];
 const client=new AccountClient({profile,origin:bundled,safeStorage:encryption,developmentAllowed:false,fetch:async(url,init)=>{
  calls.push([url,init.headers.Cookie]);
  return new Response(JSON.stringify({...state,hosts:[]}),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});
 },...options});
 return {client,calls};
}
test('stable uses the enrolled gateway before login and on restart, even when the package default changes',()=>fixture(async profile=>{
 const {client,calls}=stableAccount(profile);
 await client.useStableHost(registered);
 await client.login('login',{});
 assert.deepEqual(calls,[[origin+'/api/account/login',undefined]]);
 const restart=stableAccount(profile,{origin:'https://changed.example'});
 await restart.client.useStableHost(registered);
 assert.equal(restart.client.snapshot().profile.id,accountId);
 await restart.client.refresh();
 await restart.client.logout();
 await restart.client.useStableHost(registered);
 await restart.client.login('recover',{});
 assert.deepEqual(restart.calls.map(([url])=>url),['session','logout','recover'].map(path=>origin+'/api/account/'+path));
}));
test('only a confirmed unregistered host uses the bundled gateway and changing enrollment invalidates the previous session',()=>fixture(async profile=>{
 const {client,calls}=stableAccount(profile);
 await client.useStableHost(fresh);
 await client.login('register',{});
 const saved=await readFile(client.file);
 await assert.rejects(client.useStableHost(registered),/另一个云端/);
 assert.equal(client.snapshot().profile,null);assert.equal(client.origin,origin);
 assert.throws(()=>client.credential(accountId));
 await client.refresh();
 assert.deepEqual(await readFile(client.file),saved);
 assert.deepEqual(calls,[[bundled+'/api/account/register',undefined]]);
 await client.useStableHost(registered);await client.login('login',{});
 assert.equal(client.snapshot().gatewayWarning,undefined);
 assert.deepEqual(calls.at(-1),[origin+'/api/account/login',undefined]);
}));
test('a cached session cannot override an enrolled or bundled stable gateway or send its token there',()=>fixture(async profile=>{
 const previous=new AccountClient({profile,origin,safeStorage:encryption,fetch:fake});
 await previous.login('login',{});
 const saved=await readFile(previous.file);
 for(const setup of [fresh,{...registered,origin:'https://registered.example'}]){
  const {client,calls}=stableAccount(profile);
  await client.useStableHost(setup);await client.refresh();
  assert.equal(client.origin,setup.origin??bundled);
  assert.equal(client.snapshot().profile,null);assert.match(client.snapshot().gatewayWarning,/另一个云端/);
  assert.deepEqual(calls,[]);assert.deepEqual(await readFile(previous.file),saved);
 }
 const {client,calls}=stableAccount(profile);
 await client.load();await client.logout();
 await client.login('login',{});
 assert.deepEqual(calls,[[bundled+'/api/account/login',undefined]]);
}));
test('invalid or cross-channel setup never falls back to a packaged gateway',()=>fixture(async profile=>{
 const {client,calls}=stableAccount(profile);
 for(const setup of [null,{},{...fresh,channel:'development'},{...fresh,origin},{...registered,url:bundled+'/'},{...registered,origin:undefined},{...registered,origin:'http://untrusted.example'},{...registered,origin:origin+'/path'}]){
  await assert.rejects(client.useStableHost(setup).then(()=>client.login('login',{})),/地址无效|通道不一致|未能确认/);
 }
 assert.deepEqual(calls,[]);
}));
test('a gateway change invalidates a late login response before it can persist the old token',()=>fixture(async profile=>{
 const {promise,resolve}=Promise.withResolvers();
 const {client}=stableAccount(profile,{fetch:()=>promise});
 await client.useStableHost(fresh);
 const pending=client.login('login',{});
 await client.useStableHost(registered);
 resolve(await fake(bundled+'/api/account/login',{}));await pending;
 assert.equal(client.snapshot().profile,null);assert.equal(client.origin,origin);
 await assert.rejects(readFile(client.file),{code:'ENOENT'});
}));
test('logout cannot submit an old session token to a newly selected host during cleanup',()=>fixture(async profile=>{
 const {client,calls}=stableAccount(profile,{onInvalid:()=>client.useStableHost(registered)});
 await client.useStableHost(fresh);await client.login('login',{});await client.logout();
 assert.deepEqual(calls,[[bundled+'/api/account/login',undefined]]);
 assert.equal(client.origin,origin);
}));
test('maps only verified self identity locally and never imports administrator devices into an account',async()=>{
 const c=new DeviceCatalog({profile:'/unused'});assert.equal(typeof c.useAccount,'function');c.refresh({setup:{configured:true,name:'B',url:state.hosts[0].url,mobileUrl:'https://account.example:8445/',canManage:true},computers:[]});
 c.useAccount({...state,origin}, {configured:true,name:'B',url:state.hosts[0].url,hostId});assert.equal(c.get('local').hostId,hostId);assert.equal(c.brainId,'local');c.select(state.hosts[0].url);assert.equal(c.selectedId,'local');
 const remote=new DeviceCatalog({profile:'/unused',local:false});remote.useAccount({...state,origin});const target=remote.get(state.hosts[0].url).target;assert.equal(target.accountId,accountId);assert.notEqual(targetPartition(target),targetPartition({...target,accountId:clientId}));
 remote.useAccount({...state,account:{...state.account,id:clientId},hosts:[],origin});assert.equal(remote.snapshot().devices.length,0);assert.equal(remote.selectedId,null);
});

test('removed selected host stays explicitly unavailable instead of silently choosing a different backend',()=>{
 const c=new DeviceCatalog({profile:'/unused',local:false});c.useAccount({...state,origin});c.select(state.hosts[0].url);c.useAccount({...state,hosts:[],origin});assert.equal(c.selectedId,state.hosts[0].url);assert.equal(c.get(c.selectedId).available,false);
});

test('account-only catalog does not discover or accept administrator devices before login',()=>{
 const c=new DeviceCatalog({profile:'/unused',accountOnly:true});
 c.refresh({setup:{configured:true,name:'This Mac',url:origin+'/computers/'+clientId+'/',canManage:true},computers:[{id:hostId,name:'Someone else',enrolled:true,online:true}]});
 assert.deepEqual(c.snapshot().devices.map(d=>d.id),['local']);
 assert.throws(()=>c.add({url:state.hosts[0].url,name:'Someone else'}),/帐号/);
});

test('account-only restart and logout never resurrect legacy device lists',()=>fixture(async profile=>{
 const legacy=new DeviceCatalog({profile});legacy.add({url:state.hosts[0].url,name:'Old manual device'});legacy.select(state.hosts[0].url);legacy.setBrain(state.hosts[0].url);await legacy.save();
 const saved=JSON.parse(await readFile(join(profile,'devices.json'),'utf8'));saved.devices.push({id:origin+'/computers/'+clientId+'/',name:'Old administrator device',source:'managed',target:{id:origin+'/computers/'+clientId+'/',url:origin+'/computers/'+clientId+'/'}});await writeFile(join(profile,'devices.json'),JSON.stringify(saved));
 const c=new DeviceCatalog({profile,accountOnly:true});await c.load();
 assert.deepEqual(c.snapshot().devices.map(d=>d.id),['local']);assert.equal(c.selectedId,'local');assert.equal(c.brainId,null);
 c.useAccount({...state,origin});assert.deepEqual(c.snapshot().devices.map(d=>d.id),['local',state.hosts[0].url]);c.select(state.hosts[0].url);
 c.clearAccount();assert.deepEqual(c.snapshot().devices.map(d=>d.id),['local']);assert.equal(c.selectedId,'local');
}));

test('a stable device directory uses the fixed computer URL even with a saved mobile preview alias',()=>fixture(async profile=>{
 const setup={configured:true,url:state.hosts[0].url,mobileUrl:origin+':8445/',name:'B'};
 const previous=new DeviceCatalog({profile,accountOnly:true});
 previous.refresh({setup});await previous.save();
 assert.equal(previous.get('local').target.url,setup.mobileUrl);
 const stable=new DeviceCatalog({profile,accountOnly:true,developmentAllowed:false});
 await stable.load();
 assert.equal(stable.get('local').target.url,setup.url);
 stable.refresh({setup});
 assert.equal(stable.get('local').target.url,setup.url);
}));

test('account hosts each retain a trusted development entrance without changing host identity',()=>{
 const c=new DeviceCatalog({profile:'/unused'}),hosts=[{...state.hosts[0],developmentUrl:origin+':8445/'}];
 c.useAccount({...state,hosts,origin},{configured:true,name:'B',url:hosts[0].url,hostId});
 const device=c.get('local');assert.equal(device.developmentTarget.url,origin+':8445/');assert.equal(device.developmentTarget.id,device.target.id);
 assert.notEqual(targetPartition(device.developmentTarget),targetPartition(device.target));
 for(const developmentUrl of ['https://evil.example:8445/',origin+'/computers/'+hostId+'/',origin+':8445/?token=x']){
  assert.throws(()=>c.useAccount({...state,origin,hosts:[{...hosts[0],developmentUrl}]}));
 }
});
test('persists development metadata and this client mode without changing the ordinary target',()=>fixture(async profile=>{
 const fetch=async()=>new Response(JSON.stringify({...state,hosts:[{...state.hosts[0],developmentUrl:origin+':8445/'}]}),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});
 const client=new AccountClient({profile,safeStorage:encryption,fetch,origin});await client.login('login',{});
 assert.equal(client.data.hosts[0].developmentUrl,origin+':8445/');await client.setDevelopmentMode(true,['local']);await client.setConnectionDevice(state.hosts[0].url);
 const restored=new AccountClient({profile,safeStorage:encryption,fetch,origin});await restored.load();await restored.refresh();
 assert.equal(restored.developmentMode,true);assert.deepEqual(restored.developmentDevices,['local']);assert.equal(restored.data.hosts[0].url,state.hosts[0].url);assert.equal(restored.connectionDeviceId,state.hosts[0].url);
 await restored.logout();assert.equal(restored.developmentMode,false);assert.deepEqual(restored.developmentDevices,[]);assert.equal(restored.connectionDeviceId,null);
}));

test('stable login, cache and refresh keep ordinary account tabs without exposing or restoring a development entrance',()=>fixture(async profile=>{
 const host={...state.hosts[0],developmentUrl:origin+':8445/'};
 const fetch=async()=>new Response(JSON.stringify({...state,hosts:[host]}),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});
 const options={profile,safeStorage:encryption,fetch,origin};
 const previous=new AccountClient({...options,developmentAllowed:true});
 await previous.login('login',{});await previous.setConnectionDevice(host.url);await previous.setDevelopmentMode(true,[host.url]);
 const client=new AccountClient({...options,developmentAllowed:false});
 await client.load();
 assert.equal(client.connectionDeviceId,host.url);
 assert.equal(client.developmentMode,false);
 assert.deepEqual(client.developmentDevices??[],[]);
 const catalog=new DeviceCatalog({profile,accountOnly:true});
 const normalOnly=()=>{
  assert.equal(client.snapshot().hosts[0].url,host.url);
  assert.equal(client.snapshot().hosts[0].developmentUrl,undefined);
  catalog.useAccount({...client.data,origin});
  assert.equal(catalog.get(host.url).developmentTarget,undefined);
 };
 normalOnly();await client.refresh();normalOnly();
 const tab=url=>({url:'https://site.example/',context:{target:{id:host.url,url,accountId}}});
 const opened=[];
 await restoreOwnedWebsiteEntries([tab(host.url),tab(host.developmentUrl)],{catalog,accountId,directoryReady:true,
  getContext:async target=>{opened.push(target.url);return {target};},add(){}});
 assert.deepEqual(opened,[host.url]);
 host.developmentUrl='https://unrelated.example/';
 await client.login('login',{});normalOnly();
 await assert.rejects(previous.login('login',{}),/开发入口不匹配/);
}));

test('retains pending activation and unverified email across encrypted reload and rejects unknown activation states',()=>fixture(async profile=>{
 let account={...state.account,email:'owner@example.com',emailVerified:false,activation:'pending'};
 const fetch=async()=>new Response(JSON.stringify({...state,account,hosts:[]}),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});
 const client=new AccountClient({profile,safeStorage:encryption,fetch,origin});await client.login('register',{});
 assert.equal(client.snapshot().profile.activation,'pending');assert.equal(client.snapshot().profile.email,'owner@example.com');
 const restored=new AccountClient({profile,safeStorage:encryption,fetch});await restored.load();assert.equal(restored.data.account.activation,'pending');
 account={...account,activation:'active'};await restored.refresh();assert.equal(restored.data.account.activation,'active');
 account={...account,activation:'unknown'};await assert.rejects(client.login('login',{}),/激活/);
}));
test('coalesces account refreshes and retries after a network failure without marking devices offline',()=>fixture(async profile=>{
 const client=new AccountClient({profile,safeStorage:encryption,fetch:fake,origin});await client.login('login',{});
 let calls=0,fail;client.fetch=()=>{calls++;return new Promise((_,reject)=>{fail=reject;});};
 const first=client.refresh(),second=client.refresh();const results=Promise.allSettled([first,second]);
 try{assert.equal(calls,1);}finally{fail(Error('network interrupted'));}await results;
 assert.equal(client.status,'offline');assert.equal(client.snapshot().hosts[0].online,true);
 client.fetch=fake;await client.refresh();assert.equal(client.status,'online');
}));
for(const emailActivation of ['failed','ready'])test('a pending desktop registration keeps '+emailActivation+' through encrypted restart',()=>fixture(async profile=>{
 const fetch=async()=>new Response(JSON.stringify({...state,account:{...state.account,activation:'pending',emailActivation,email:'new@example.test'}}),{headers:{'Set-Cookie':'__Host-cloustra-account='+token+'; Secure; HttpOnly'}});
 const client=new AccountClient({profile,safeStorage:encryption,fetch,origin});
 await client.login('register',{username:'new@example.test'});
 const restored=new AccountClient({profile,safeStorage:encryption,fetch,origin});
 await restored.load();
 assert.equal(restored.snapshot().profile.emailActivation,emailActivation);
}));
