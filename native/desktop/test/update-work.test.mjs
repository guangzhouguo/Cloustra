import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,statSync,rmSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createUpdateWork,localPages,localRoute,sealWork} from '../update-work.mjs';

const home='http://127.0.0.1:4327/';
const route=home+'?app=codex&workspaceSession=11111111-1111-4111-8111-111111111111';
const row={deviceId:'local',context:{mode:'local',outdated:false},url:'https://example.test/article',loading:false};
const first={...row,id:'home',home:true,workspace:true,url:route};
const pages=[{...row,id:'one'},{...row,id:'two',active:true}];
const work={scope:'fixture',texts:[['thread','unsent text']],documents:[]};
const storage={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'fixture',
 encryptString:value=>Buffer.from(value.split('').reverse().join('')),decryptString:value=>value.toString().split('').reverse().join('')};
test('only a current, ordinary local tab set and a known local route are eligible',()=>{
 assert.deepEqual(localPages([first,...pages]).map(a=>a[0]),['one','two']);
 for(const change of [{sensitive:true},{deviceId:'remote'},{loginPending:true},{taskId:'job'},{management:true},
  {hostBrowser:true},{handoffRecovery:true},{loading:true},{closing:true},{context:{mode:'connected'}},{context:{mode:'local',outdated:true}},
  {url:'file:///test'},{url:'https://user:password@example.test/'},{url:'javascript:void(0)'},{active:true},{id:'two'}]){
  assert.throws(()=>localPages([first,{...pages[0],...change},pages[1]]));
 }
 assert.ok(localRoute(route,home));
 for(const url of [route+'&action=send',home+'?token=one',home+'api/do',home+'#action','https://example.test/'])assert.ok(!localRoute(url,home));
});
test('drafts require working OS encryption and verified decryption',()=>{
 assert.equal(sealWork({texts:[],documents:[]},{}),null);
 for(const failure of [{getSelectedStorageBackend:()=>'basic_text'},{isEncryptionAvailable:()=>false},{decryptString:()=>''}]){
  assert.throws(()=>sealWork(work,{...storage,...failure}));
 }
});
function setup(t){
 const profile=mkdtempSync(join(tmpdir(),'cloustra-update-'));
 t.after(()=>rmSync(profile,{recursive:true,force:true}));
 const file=join(profile,'update-work.json'),request=join(profile,'update-request.json');
 function start(account='one'){
  const ipcMain=new EventEmitter(),wc={mainFrame:{url:route},getURL:()=>route,isLoading:()=>false,isDestroyed:()=>false};
  const event={sender:wc,senderFrame:wc.mainFrame},homeTab={...first,url:home,view:{webContents:wc}};
  const current={work,restores:[],account};
  wc.send=(_name,id,request)=>{
   if(request.action==='restore')current.restores.push(request.work);
   ipcMain.emit('update-work:result',event,id,request.action==='restore'?true:current.work);
  };
  const rows=[homeTab,...pages.map(p=>({...p}))];
  const tabs={items:rows,active:'home',snapshot:()=>rows.map(({view,...r})=>r),select:id=>{tabs.active=id;}};
  const window={setEnabled:value=>{current.enabled=value;},isDestroyed:()=>false,close:()=>{current.closed=true;}};
  const persist=()=>writeFileSync(join(profile,'tabs.json'),JSON.stringify({version:2,tabs:tabs.snapshot()}),{mode:0o600});
  const controller=createUpdateWork({profile,tabs,homeTab,home,window,ipcMain,storage,owner:()=>current.account,persist,blocked:()=>false});
  controller.prepare();
  if(!existsSync(file))homeTab.url=route;
  ipcMain.emit('update-work:ready',event);
  return {controller,current,tabs,homeTab};
 }
 return {start,file,request,close:async(controller,stamp)=>{
  writeFileSync(request,JSON.stringify({pid:process.pid,time:Date.now(),stamp}),{mode:0o600});
  let prevented=false;
  assert.equal(controller.beforeClose({preventDefault(){prevented=true;}}),false);
  assert.ok(prevented);
  await new Promise(resolve=>setImmediate(resolve));
  unlinkSync(request);
 }};
}
test('two-phase restart preserves order, selected duplicate URL and drafts exactly once',async t=>{
 const {start,file,close}=setup(t),old=start();
 const proof=await old.controller.status('update-work-v1');
 assert.match(proof.stamp,/^[0-9a-f]{64}$/);
 assert.ok(!JSON.stringify(proof).includes('unsent'));
 await close(old.controller,proof.stamp);
 assert.ok(old.current.closed);
 assert.equal(statSync(file).mode&0o777,0o600);
 assert.doesNotMatch(readFileSync(file,'utf8'),/unsent|example\.test|thread/);
 const wrong=start('different');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(wrong.current.restores.length,0);assert.ok(existsSync(file));
 const next=start();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(next.homeTab.url,route);
 assert.equal(next.tabs.active,'two');
 assert.deepEqual(next.current.restores,[work]);
 assert.equal((await next.controller.status()).restored,proof.stamp);
 assert.equal(existsSync(file),false);
 assert.equal(start().current.restores.length,0);
});
test('changed content and unavailable renderers never authorize a close',async t=>{
 const {start,file,close}=setup(t),old=start();
 const {stamp}=await old.controller.status('update-work-v1');
 old.current.work={...work,texts:[['thread','changed']]};
 await close(old.controller,stamp);
 assert.ok(old.current.enabled&&!old.current.closed&&!existsSync(file));
 old.current.work=null;
 const blocked=await old.controller.status('update-work-v1');
 assert.equal(blocked.stamp,undefined);
 assert.equal(blocked.reason,'workspace');
 old.current.work=work;
 old.tabs.items.reverse();
 await close(old.controller,stamp);
 assert.ok(old.current.enabled&&!old.current.closed&&!existsSync(file));
});

test('two successive restarts retain the reading position of an unopened background tab',async t=>{
 const {start,close}=setup(t);
 let old=start();
 const saved={url:row.url,position:[12,734]};
 old.tabs.items[1].updatePosition=saved;
 for(let i=0;i<2;i++){
  const {stamp}=await old.controller.status('update-work-v1');
  assert.match(stamp,/^[a-f0-9]{64}$/);
  await close(old.controller,stamp);
  assert.ok(old.current.closed);
  old=start();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await old.controller.status()).restored,stamp);
  assert.equal(old.tabs.active,'two');
  assert.equal(old.tabs.items[1].view,undefined);
  assert.deepEqual(old.tabs.items[1].updatePosition,saved);
  assert.equal(old.tabs.items[2].updatePosition,undefined);
 }
});

test('pending positions cannot move to a different page or change after the update check',async t=>{
 const {start,close,file}=setup(t),old=start(),tab=old.tabs.items[1];
 const status=()=>old.controller.status('update-work-v1');
 const empty=await status();
 tab.updatePosition={url:row.url+'-other',position:[1,2]};
 assert.deepEqual(await status(),empty);
 tab.updatePosition={url:row.url,position:[1,Infinity]};
 assert.deepEqual(JSON.parse(JSON.stringify(await status())),{version:1,reason:'web-check',tabIndex:2});
 tab.updatePosition.position=[1,2];
 const {stamp}=await status();
 assert.notEqual(stamp,empty.stamp);
 tab.updatePosition.position[1]=8;
 await close(old.controller,stamp);
 assert.ok(old.current.enabled&&!old.current.closed&&!existsSync(file));
});

test('live page edits invalidate an earlier proof, and failed probes disclose only a category',async t=>{
 const {start,close,file}=setup(t),old=start();
 const wc=new EventEmitter();
 let dirty=false,position=[0,370];
 const frame={frameToken:'document',url:row.url,processId:42};
 frame.framesInSubtree=[frame];
 frame.send=(_channel,id)=>queueMicrotask(()=>wc.emit('ipc-message',{senderFrame:frame},'cloustra:edit-state',id,[{token:frame.frameToken,dirty}]));
 Object.assign(wc,{isDestroyed:()=>false,isLoading:()=>false,isCurrentlyAudible:()=>false,getURL:()=>frame.url,
  mainFrame:frame,executeJavaScriptInIsolatedWorld:async()=>position});
 old.tabs.items[1].view={webContents:wc};
 const status=()=>old.controller.status('update-work-v1');
 const {stamp}=await status();
 assert.match(stamp,/^[a-f0-9]{64}$/);
 dirty=true;
 assert.deepEqual(JSON.parse(JSON.stringify(await status())),{version:1,reason:'web-input',tabIndex:2});
 await close(old.controller,stamp);
 assert.ok(!old.current.closed&&old.current.enabled&&!existsSync(file));
 dirty=false;
 position='web-input';
 assert.equal((await status()).reason,'web-input');
 position=null;
 assert.deepEqual(JSON.parse(JSON.stringify(await status())),{version:1,reason:'web-page',tabIndex:2});
 position=[0,370];
 old.tabs.items.push(old.tabs.items.splice(1,1)[0]);
 frame.send=()=>{throw Error('private diagnostic');};
 assert.deepEqual(JSON.parse(JSON.stringify(await status())),{version:1,reason:'web-check',tabIndex:3});
 assert.equal(wc.listenerCount('ipc-message'),0);
 assert.equal((await old.controller.status()).reason,undefined);
 assert.equal((await old.controller.status()).tabIndex,undefined);
});

test('first upgrade resumes only the same profile route with a matching legacy receipt',async t=>{
 const {createHash}=await import('node:crypto');
 const {start,request}=setup(t);
 const path=join(request,'..','update-route.json');
 const layout=createHash('sha256').update(JSON.stringify([route,pages.map(t=>[t.id,t.url])])).digest('hex');
 writeFileSync(join(request,'..','tabs.json'),JSON.stringify({version:2,tabs:[first,...pages]}),{mode:0o600});
 writeFileSync(path,JSON.stringify({version:1,time:Date.now(),layout}),{mode:0o600});
 const next=start();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(next.current.restores.length,0);
 assert.equal((await next.controller.status()).restored,'legacy-'+layout);
 assert.equal(existsSync(path),false);
});
