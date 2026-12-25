import {test} from 'node:test';import assert from 'node:assert/strict';
import {CollaborationAccess,trustedCollaborationCaller} from '../collaboration.mjs';
test('only current same-account online devices can enter after a capability probe',async()=>{let state={accountId:'owner',brainId:'mini',currentHostId:'mini',localHostId:'mini',devices:[{id:'mini',name:'Mini',online:true},{id:'air',name:'Air',online:true},{id:'off',name:'Offline',online:false}]},opens=[];const access=new CollaborationAccess({refresh:async()=>{},directory:()=>state,probe:async()=>({capabilities:{collaboration:1,history:true}}),open:async id=>opens.push(id)});assert.deepEqual((await access.devices()).devices.map(x=>x.id),['mini','air','off']);await access.open('air');assert.deepEqual(opens,['air']);await assert.rejects(access.open('other'));await assert.rejects(access.open('off'));state=null;await assert.rejects(access.devices());});
test('revocation during a probe and unsupported hosts cannot enter',async()=>{let state={accountId:'owner',devices:[{id:'air',online:true}]};let opened=false;const access=new CollaborationAccess({refresh:async()=>{},directory:()=>state,probe:async()=>{state=null;return {capabilities:{collaboration:1,history:true}};},open:async()=>{opened=true;}});await assert.rejects(access.open('air'));assert.equal(opened,false);state={accountId:'owner',devices:[{id:'air',online:true}]};const old=new CollaborationAccess({refresh:async()=>{},directory:()=>state,probe:async()=>({}),open:async()=>{opened=true;}});await assert.rejects(old.open('air'),/更新/);assert.equal(opened,false);});
test('untrusted website, subframe, and stale context cannot use the bridge',()=>{const frame={url:'https://cloud.test/computers/air/?town=1'},wc={mainFrame:frame},tab={gateway:true,view:{webContents:wc},context:{target:{url:'https://cloud.test/computers/air/'}}};assert.equal(trustedCollaborationCaller({sender:wc,senderFrame:frame},[tab]),true);assert.equal(trustedCollaborationCaller({sender:wc,senderFrame:{...frame}},[tab]),false);frame.url='https://website.test/';assert.equal(trustedCollaborationCaller({sender:wc,senderFrame:frame},[tab]),false);frame.url=tab.context.target.url;tab.context.outdated=true;assert.equal(trustedCollaborationCaller({sender:wc,senderFrame:frame},[tab]),false);});
test('a caller navigated away while probing cannot change the selected device',async()=>{let trusted=true,opened=false;const a=new CollaborationAccess({refresh:async()=>{},directory:()=>({accountId:'owner',devices:[{id:'air',online:true}]}),probe:async()=>{trusted=false;return {capabilities:{collaboration:1,history:true}};},open:async()=>{opened=true;}});await assert.rejects(a.open('air',()=>{if(!trusted)throw Error('Untrusted caller');}));assert.equal(opened,false);});

test('local collaboration uses the regular document even with preview disabled',async()=>{
 const {nativeCollaborationURL}=await import('../collaboration.mjs');
 assert.equal(nativeCollaborationURL('http://127.0.0.1:4327/','mini',false),'http://127.0.0.1:4327/office.html?collaborationFrame=1&collaboration=mini');
 assert.equal(nativeCollaborationURL('https://hub.test:8446/','air',true),'https://hub.test:8446/_developer-preview/office.html?collaborationFrame=1&collaboration=air');
});

const localId='11111111-1111-4111-8111-111111111111';
const remoteId='22222222-2222-4222-8222-222222222222';
const capable={capabilities:{collaboration:1,history:true}};
const soon=promise=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('blocked on cloud')),100))]);
test('local directory and open do not wait for a hanging cloud refresh',async()=>{
 let refreshes=0,opened;const a=new CollaborationAccess({localId:()=>localId,refreshLocal:async()=>{},
  refresh:()=>{refreshes++;return new Promise(()=>{});},directory:()=>({accountId:'local:'+localId,localHostId:localId,devices:[{id:localId,online:true}]}),
  probe:async id=>{assert.equal(id,localId);return capable;},open:async(id,account)=>{opened={id,account};}});
 assert.equal((await soon(a.devices())).localHostId,localId);
 await soon(a.open(localId));assert.deepEqual(opened,{id:localId,account:null});assert.equal(refreshes,1);
});
test('local backend failure is surfaced instead of using stale local identity',async()=>{
 let opened=false;const a=new CollaborationAccess({localId:()=>localId,refreshLocal:async()=>{throw Error('本机后台未连接');},refresh:async()=>{},directory:()=>({accountId:'owner',devices:[{id:localId,online:true}]}),probe:async()=>capable,open:async()=>{opened=true;}});
 await assert.rejects(a.open(localId),/本机后台/);assert.equal(opened,false);
});
test('local identity changes while probing invalidate the open',async()=>{
 let identity=localId,opened=false;const a=new CollaborationAccess({localId:()=>identity,refreshLocal:async()=>{},refresh:async()=>{},directory:()=>({accountId:'owner',devices:[{id:localId,online:true}]}),probe:async()=>{identity=remoteId;return capable;},open:async()=>{opened=true;}});
 await assert.rejects(a.open(localId));assert.equal(opened,false);
});
test('cached remote directory never bypasses a failed remote authorization refresh',async()=>{
 let opened=false;const a=new CollaborationAccess({localId:()=>localId,refreshLocal:async()=>{},refresh:async()=>{throw Error('帐号服务暂时离线');},directory:()=>({accountId:'owner',devices:[{id:remoteId,online:true}]}),probe:async()=>capable,open:async()=>{opened=true;}});
 await assert.rejects(a.open(remoteId),/暂时离线/);assert.equal(opened,false);
});
test('offline account preserves local entry and disables cached remote entries',async()=>{
 const {collaborationDirectory}=await import('../collaboration.mjs');
 const input={localSetup:{hostId:localId,name:'Local',platform:'darwin'},account:{account:{id:'owner',brainId:remoteId},hosts:[{id:localId,name:'old name',online:false},{id:remoteId,name:'Remote',online:true}]},status:'offline'};
 const d=collaborationDirectory(input);assert.equal(d.accountId,'owner');assert.deepEqual(d.devices,[{id:localId,name:'Local',online:true,platform:'darwin'},{id:remoteId,name:'Remote',online:false,connectionState:'unknown'}]);
 assert.equal(collaborationDirectory({...input,status:'online'}).devices[1].online,true);
 assert.deepEqual(collaborationDirectory({...input,account:null}).devices,[d.devices[0]]);
 assert.equal(collaborationDirectory({account:null}),null);
});
