import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {zipSync,strToU8} from 'fflate';
import {verifyCRX,unpackExtension,downloadCRX} from '../extensions/archive.mjs';
import {storeExtensionId,storeSearchURL,permittedStoreURL} from '../extensions/store.mjs';
import {BrowserExtensionManager} from '../extensions/manager.mjs';
import {registerBrowserExtensions} from '../extensions/controller.mjs';
import {extensionFixture} from './extensions-fixture.mjs';
test('accepts only official extension detail URLs and encodes store searches',()=>{
 const id='a'.repeat(32);assert.equal(storeExtensionId(id),id);assert.equal(storeExtensionId(`https://chromewebstore.google.com/detail/name/${id}?hl=zh-CN`),id);
 for(const value of [`https://evil.example/detail/${id}`,`https://chromewebstore.google.com.evil.test/detail/${id}`,`https://user@chromewebstore.google.com/detail/${id}`,'../x','z'.repeat(32),`https://chromewebstore.google.com/search/${id}`])assert.throws(()=>storeExtensionId(value));
 assert.equal(storeSearchURL('a/b ?'), 'https://chromewebstore.google.com/search/a%2Fb%20%3F');assert.equal(permittedStoreURL('javascript:alert(1)'),false);
});
test('verifies CRX3 identity and signed archive before extracting; rejects traversal and legacy manifests',()=>{
 const fixture=extensionFixture();const verified=verifyCRX(fixture.bytes,fixture.id);assert.equal(unpackExtension(verified.archive).manifest.name,fixture.manifest.name);
 assert.throws(()=>verifyCRX(fixture.bytes,'a'.repeat(32)));const corrupt=Buffer.from(fixture.bytes);corrupt[corrupt.length-2]^=1;assert.throws(()=>verifyCRX(corrupt,fixture.id));
 assert.throws(()=>unpackExtension(zipSync({'../outside.js':strToU8('bad')})),/不安全/);
 assert.throws(()=>unpackExtension(zipSync({'manifest.json':strToU8(JSON.stringify({...fixture.manifest,manifest_version:2}))})),/Manifest V3/);
});
test('store download refuses arbitrary redirects and oversized responses',async()=>{
 const id='a'.repeat(32);let calls=0;
 await assert.rejects(downloadCRX(id,{fetcher:async()=>{calls++;return new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}});}}),/不受支持/);assert.equal(calls,1);
 await assert.rejects(downloadCRX(id,{fetcher:async()=>new Response('x',{headers:{'content-length':String(41*1024*1024)}})}),/40 MiB/);
});
function session(path){const loaded=new Map();return {getStoragePath:()=>path,extensions:{getExtension:id=>loaded.get(id),loadExtension:async path=>{const manifest=JSON.parse(await readFile(join(path,'manifest.json'),'utf8'));const id=basename(path);const extension={id,manifest,name:manifest.name,version:manifest.version};loaded.set(id,extension);return extension;},removeExtension:id=>loaded.delete(id)}};}
test('installation confirms actual permissions, persists disable state, isolates sessions, and uninstalls',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'extensions-')),fixture=extensionFixture();let confirm=true,seen;
 try{
  const ses=session(profile+'/websites'),other=session(profile+'/other');const manager=new BrowserExtensionManager({profile,download:async()=>fixture.bytes,confirm:async(kind,item)=>{seen={kind,item};return confirm;}});
  confirm=false;assert.equal((await manager.run(ses,{action:'install',id:fixture.id})).cancelled,true);assert.equal(ses.extensions.getExtension(fixture.id),undefined);assert.ok(seen.item.permissions.includes('storage'));assert.ok(seen.item.optionalPermissions.includes('notifications'));
  confirm=true;const installed=await manager.run(ses,{action:'install',id:fixture.id});assert.equal(installed.items[0].active,true);assert.equal((await manager.run(other,{action:'list'})).items.length,0);
  assert.match(await manager.page(ses,fixture.id,'popup'),/^chrome-extension:/);
  await manager.run(ses,{action:'enable',id:fixture.id,enabled:false});assert.equal(ses.extensions.getExtension(fixture.id),undefined);
  const restored=new BrowserExtensionManager({profile,confirm:async()=>true}),restart=session(profile+'/websites');assert.equal((await restored.run(restart,{action:'list'})).items[0].enabled,false);
  await restored.run(restart,{action:'enable',id:fixture.id,enabled:true});const secondRestart=session(profile+'/websites');const secondManager=new BrowserExtensionManager({profile,confirm:async()=>true});assert.equal((await secondManager.run(secondRestart,{action:'list'})).items[0].active,true);
  await secondManager.run(secondRestart,{action:'uninstall',id:fixture.id});assert.equal((await secondManager.run(secondRestart,{action:'list'})).items.length,0);
 }finally{await rm(profile,{recursive:true,force:true});}
});
test('a changed caller cannot load an extension after an asynchronous download',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'extensions-'));let current=true,confirmed=false;const fixture=extensionFixture(),ses=session(profile+'/session');
 try{const manager=new BrowserExtensionManager({profile,download:async()=>{current=false;return fixture.bytes;},confirm:async()=>{confirmed=true;return true;}});
 await assert.rejects(manager.run(ses,{action:'install',id:fixture.id},{assertCurrent:()=>{if(!current)throw Error('stale');}}),/stale/);assert.equal(confirmed,false);assert.equal(ses.extensions.getExtension(fixture.id),undefined);
 }finally{await rm(profile,{recursive:true,force:true});}
});
test('extension IPC rejects websites, subframes, stale accounts and non-store navigation',async()=>{
 const handlers=new Map(),ipc={handle:(key,fn)=>handlers.set(key,fn),removeHandler:key=>handlers.delete(key)},sender={mainFrame:{url:'https://host.example/computers/device/'}};
 const context={target:{url:sender.mainFrame.url},session:session('/fixture')},tab={gateway:true,context,view:{webContents:sender}},tabs={items:[tab]},event={sender,senderFrame:sender.mainFrame};
 let openedURL;
 const registered=registerBrowserExtensions({ipc,tabs,home:()=>undefined,profile:'/fixture',openWebsite:url=>{openedURL=url;}});const request=handlers.get('browser-extensions:action');
 await assert.rejects(request({...event,senderFrame:{url:sender.mainFrame.url}},{action:'list'}));tab.gateway=false;await assert.rejects(request(event,{action:'list'}));tab.gateway=true;
 await assert.rejects(request(event,{action:'store',url:'file:///etc/passwd'}),/仅允许/);
 const store='https://chromewebstore.google.com/';await request(event,{action:'store',url:store});assert.equal(openedURL,store);
 context.outdated=true;await assert.rejects(request(event,{action:'list'}));registered.close();assert.equal(handlers.size,0);
});

test('updates a signed extension, restores versions after restart, and rolls back without changing another session',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'extensions-update-')),first=extensionFixture(),next=extensionFixture({keyPair:first.keyPair,version:'1.1.0'});let bytes=first.bytes;
 try{
  const ses=session(profile+'/websites'),manager=new BrowserExtensionManager({profile,download:async()=>bytes,confirm:async()=>true});
  await manager.run(ses,{action:'install',id:first.id});bytes=next.bytes;
  const updated=await manager.run(ses,{action:'update',id:first.id});assert.equal(updated.items[0].version,'1.1.0');assert.equal(updated.items[0].previousVersion,'1.0.0');assert.equal(updated.items[0].active,true);
  const restarted=new BrowserExtensionManager({profile,download:async()=>bytes,confirm:async()=>true}),fresh=session(profile+'/websites');assert.equal((await restarted.run(fresh,{action:'list'})).items[0].version,'1.1.0');
  const rolled=await restarted.run(fresh,{action:'rollback',id:first.id});assert.equal(rolled.items[0].version,'1.0.0');assert.equal(rolled.items[0].previousVersion,'1.1.0');assert.equal(rolled.items[0].active,true);
  assert.equal((await restarted.run(session(profile+'/other'),{action:'list'})).items.length,0);
  bytes=first.bytes;assert.equal((await restarted.run(fresh,{action:'update',id:first.id})).items[0].version,'1.0.0');
  await restarted.run(fresh,{action:'rollback',id:first.id});await assert.rejects(restarted.run(fresh,{action:'update',id:first.id}),/版本|降级/);
 }finally{await rm(profile,{recursive:true,force:true});}
});
test('a failed update restores the loaded extension and its inventory',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'extensions-update-failure-')),first=extensionFixture(),next=extensionFixture({keyPair:first.keyPair,version:'2.0.0'});let bytes=first.bytes;
 try{
  const ses=session(profile+'/websites'),load=ses.extensions.loadExtension;ses.extensions.loadExtension=async path=>{const manifest=JSON.parse(await readFile(join(path,'manifest.json'),'utf8'));if(manifest.version==='2.0.0')throw Error('fixture load failure');return load(path);};
  const manager=new BrowserExtensionManager({profile,download:async()=>bytes,confirm:async()=>true});await manager.run(ses,{action:'install',id:first.id});bytes=next.bytes;
  await assert.rejects(manager.run(ses,{action:'update',id:first.id}),/fixture load failure/);
  assert.equal(ses.extensions.getExtension(first.id).version,'1.0.0');assert.equal((await manager.run(ses,{action:'list'})).items[0].version,'1.0.0');
  const restart=new BrowserExtensionManager({profile,confirm:async()=>true});assert.equal((await restart.run(session(profile+'/websites'),{action:'list'})).items[0].version,'1.0.0');
 }finally{await rm(profile,{recursive:true,force:true});}
});
