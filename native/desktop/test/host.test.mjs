import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as hostModule from '../host.mjs';

test('host validates configuration and development identity before starting',async()=>{
 assert.equal(typeof hostModule.createHost,'function');
 assert.throws(()=>hostModule.createHost({root:'relative',node:process.execPath}),/absolute/i);
 const root=await mkdtemp(join(tmpdir(),'cloustra-host-'));
 try{await mkdir(join(root,'dist/server'),{recursive:true});await writeFile(join(root,'dist/server/release-info.json'),JSON.stringify({channel:'stable'}));
  await assert.rejects(hostModule.createHost({root,node:process.execPath}).start(),/通道/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('host starts through existing lifecycle, shares concurrent start and only stops explicitly',async()=>{
 assert.equal(typeof hostModule.createHost,'function');
 const root=await mkdtemp(join(tmpdir(),'cloustra-host-'));
 try{await mkdir(join(root,'dist/server'),{recursive:true});await mkdir(join(root,'scripts'));
  await writeFile(join(root,'dist/server/release-info.json'),JSON.stringify({channel:'development'}));
  const script="import{appendFileSync}from'node:fs';appendFileSync('calls',JSON.stringify({argv:process.argv.slice(2),channel:process.env.BUTLER_NATIVE_CHANNEL,transport:process.env.MAC_BUTLER_CODEX_TRANSPORT})+'\\n');";
  await writeFile(join(root,'scripts/service-start.mjs'),script);await writeFile(join(root,'scripts/lifecycle.mjs'),script);
  const bin=join(root,'codex cli');
  await writeFile(bin,`#!/bin/sh
printf '%s\\n' "$*" >> daemon-calls
`,{mode:0o700});
  const environment={...process.env,MAC_BUTLER_CODEX_BIN:bin,MAC_BUTLER_CODEX_SOCKET:'',CODEX_HOME:join(root,'.codex')};
  delete environment.MAC_BUTLER_CODEX_TRANSPORT;
  let preparations=0;
  const host=hostModule.createHost({root,node:process.execPath},{environment,prepareSharedService:async()=>{preparations++;return {ready:false,reason:'missing-package'};}});await Promise.all([host.start(),host.start()]);
  assert.equal(preparations,1);
  assert.equal((await readFile(join(root,'calls'),'utf8')).trim().split('\n').length,1);
  await host.stop();const calls=(await readFile(join(root,'calls'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(preparations,1);
  if(process.platform==='darwin'){
   assert.equal(calls[0].transport,'daemon');
   await hostModule.createHost({root,node:process.execPath},{environment:{...environment,MAC_BUTLER_CODEX_TRANSPORT:'sidecar'}}).start();
   assert.equal(JSON.parse((await readFile(join(root,'calls'),'utf8')).trim().split('\n').at(-1)).transport,'daemon');
  }
  assert.equal(calls[0].channel,'development');assert.deepEqual(calls[1].argv,['stop']);
  if(process.platform==='linux'){
   const calls=async()=>(await readFile(join(root,'daemon-calls'),'utf8')).trim().split('\n');
   assert.deepEqual(await calls(),['app-server daemon start']);
   const states=[],browser={setHostState:value=>states.push(value)};
   await hostModule.refreshDesktopHost(host,browser);
   assert.deepEqual(await calls(),['app-server daemon start','app-server daemon start']);
   environment.MAC_BUTLER_CODEX_SOCKET=join(root,'other-daemon.sock');
   await hostModule.refreshDesktopHost(host,browser);
   assert.equal((await calls()).length,2);
   delete environment.MAC_BUTLER_CODEX_SOCKET;
   environment.MAC_BUTLER_CODEX_BIN=join(root,'missing-cli');
   await hostModule.refreshDesktopHost(host,browser);
   assert.match(states.at(-1),/本机后台已就绪.*未找到 Codex CLI/);
  }
  await writeFile(join(root,'scripts/service-start.mjs'),'process.exit(3)');await assert.rejects(host.start(),/启动/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('local carrier bootstraps a fresh token for every reconnect',async()=>{
 assert.equal(typeof hostModule.connectLocal,'function');let generation=0;const urls=[];
 const transport=await hostModule.connectLocal('http://127.0.0.1:4327/',new AbortController().signal,()=>{}, {
  fetch:async(url,options)=>{assert.equal(url,'http://127.0.0.1:4327/api/bootstrap');assert.equal(options.redirect,'error');return {ok:true,json:async()=>({csrfToken:'test-'+ ++generation})};},
  connect:async(options)=>{urls.push(options);return {open(){},close(){}};}
 });
 assert.equal(typeof transport.open,'function');assert.equal(new URL(urls[0].url).searchParams.get('token'),'test-1');assert.equal(urls[0].headers.Origin,'http://127.0.0.1:4327');
 await assert.rejects(hostModule.connectLocal('http://127.0.0.1:4327/',undefined,()=>{}, {fetch:async()=>({ok:false}),connect:()=>assert.fail('must not connect')}),/后台/);
});
test('deep links and ZCode pairing reject extra authority, parameters and wrong hosts',()=>{
 assert.equal(typeof hostModule.parseDeepLink,'function');
 assert.equal(hostModule.parseDeepLink('macbutler-dev://app/codex'),'codex');
 for(const bad of ['https://app/codex','macbutler-dev://app/codex?token=x','macbutler-dev://app/codex#x','macbutler-dev://user@app/codex','macbutler-dev://app:1/codex','macbutler-dev://app/nope'])assert.equal(hostModule.parseDeepLink(bad),null);
 assert.equal(hostModule.validPairingURL('https://zcode.z.ai/remote/v4?sid=a&hash=b'),true);
 for(const bad of ['https://evil.test/remote/v4?sid=a&hash=b','https://zcode.z.ai/remote/v4?sid=a&sid=b&hash=c','http://zcode.z.ai/remote/v4?sid=a&hash=b'])assert.equal(hostModule.validPairingURL(bad),false);
});
test('startup can explicitly stop an old backend and retry, while quit never stops it',async()=>{
 assert.equal(typeof hostModule.startHostWithRecovery,'function');
 let starts=0,stops=0;
 const host={start:async()=>{if(++starts===1)throw Error('后台仍是旧版本');},stop:async()=>{stops++;}};
 assert.equal(await hostModule.startHostWithRecovery(host,async error=>{assert.match(error.message,/旧版本/);return 'restart';}),true);
 assert.equal(starts,2);assert.equal(stops,1);
 assert.equal(await hostModule.startHostWithRecovery({start:async()=>{throw Error('failed');},stop:async()=>assert.fail('quit must not stop')},async()=> 'quit'),false);
});

test('browser launch completes before a slow backend and survives a failed start',async()=>{
 assert.equal(typeof hostModule.startBrowserWithHost,'function');
 const states=[];let rejectStart;
 const waiting=new Promise((_,reject)=>{rejectStart=reject;});
 const browser={setHostState:(value,ready)=>states.push([value,ready])};
 const launched=await Promise.race([hostModule.startBrowserWithHost({start:()=>waiting},async()=>browser),new Promise(resolve=>setTimeout(()=>resolve('blocked'),100))]);
 assert.equal(launched,browser);assert.deepEqual(states,[]);rejectStart(Error('fixture unavailable'));
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(states,[['fixture unavailable',false]]);
 assert.equal(await hostModule.startBrowserWithHost({start:async()=>{}},async()=>browser),browser);
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(states.at(-1),['本机后台已就绪',true]);
});

test('a rollback is reported once in the running browser without requiring an acknowledgement',async t=>{
 const {showUpdateResult}=hostModule;
 const root=await mkdtemp(join(tmpdir(),'rollback-notice-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const result=join(root,'last-result.json'),messages=[];
 await writeFile(result,JSON.stringify({status:'rolled-back'}));
 const show=message=>{messages.push(message);return new Promise(()=>{});};
 await showUpdateResult(root,show);
 assert.match(messages[0],/已恢复原版本/);
 await showUpdateResult(root,show);
 assert.equal(messages.length,1);
});

test('normal desktop lifecycle publishes private route presence without starting or stopping the backend',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-fuel-presence-'));
 const path=join(profile,'native-desktop-presence.json');
 try{
  const close=await hostModule.openNativeDesktopPresence(profile);
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{version:1,active:true,pid:process.pid});
  const {stat}=await import('node:fs/promises');if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o777,0o600);
  await close();
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{version:1,active:false});
  const next=await hostModule.openNativeDesktopPresence(profile);
  await close();assert.equal(JSON.parse(await readFile(path,'utf8')).active,true);
  await next();
 }finally{await rm(profile,{recursive:true,force:true});}
});

test('a slow shell overlaps host startup and only receives its result after creation',async()=>{
 const events=[];
 const {promise,resolve}=Promise.withResolvers();
 const opening=hostModule.startBrowserWithHost({async start(){events.push('start');return 'connected';}},()=>{
  events.push('window');return promise;
 });
 await new Promise(done=>setImmediate(done));
 assert.deepEqual(events,['window','start']);
 resolve({setHostState:(text,ready)=>events.push([text,ready])});
 await opening;
 assert.deepEqual(events,['window','start',['connected',true]]);
});

test('ZCode keeps opt-in encrypted pairings bound to the desktop account and rejects plaintext storage',async()=>{
 const {zcodePairing}=await import('../zcode-pairing.mjs');
 const profile=await mkdtemp(join(tmpdir(),'cloustra-zcode-test-'));
 try{
  const url='https://zcode.z.ai/remote/v4?sid=example&hash=example';
  const storage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
    encryptString:value=>Buffer.from(value,'utf16le'),decryptString:bytes=>bytes.toString('utf16le')};
  const options={profile,origin:'https://example.test',platform:'linux',account:'A',storage};
  const a=zcodePairing(options);
  await assert.rejects(a.remember(url.replace('zcode.z.ai','example.com')));
  await a.remember(url);
  assert.equal(await a.load(),url);
  assert.equal(await zcodePairing({...options,account:'B'}).load(),undefined);
  assert.equal(await zcodePairing({...options,origin:'https://other.test'}).load(),undefined);
  await assert.rejects(zcodePairing({...options,account:undefined}).remember(url));
  storage.getSelectedStorageBackend=()=>'basic_text';
  assert.equal(await a.load(),undefined);
  await assert.rejects(a.remember(url));
  storage.getSelectedStorageBackend=()=>'gnome_libsecret';
  await a.forget();
  assert.equal(await a.load(),undefined);
 }finally{await rm(profile,{recursive:true,force:true});}
});
