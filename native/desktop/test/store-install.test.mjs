import test from 'node:test';
import assert from 'node:assert/strict';
import {StoreExtensionInstaller,storeInstallTarget} from '../extensions/store-install.mjs';

function fixture(){
 const id='a'.repeat(32),url='https://chromewebstore.google.com/detail/example/'+id,ses={extensions:{getExtension:()=>null}},context={session:ses};
 const wc={session:ses,getURL:()=>url,isDestroyed:()=>false,isLoadingMainFrame:()=>false};
 const tab={id:'store',context,view:{webContents:wc}},tabs={items:[tab],current:()=>tab};
 return {id,url,ses,context,wc,tab,tabs};
}
test('only a live ordinary website at an official detail URL offers installation',()=>{
 const f=fixture();assert.equal(storeInstallTarget(f.tab).id,f.id);
 for(const flag of ['home','gateway','workspace','management','taskId','hostBrowser','loginPending','handoffPrepared'])assert.equal(storeInstallTarget({...f.tab,[flag]:true}),null);
 for(const url of ['https://chromewebstore.google.com/category/extensions','https://chromewebstore.google.com.evil.test/detail/'+f.id,'https://other.example/detail/'+f.id,'chrome-extension://'+f.id+'/popup.html']){
  f.wc.getURL=()=>url;assert.equal(storeInstallTarget(f.tab),null);
 }
 f.wc.getURL=()=>f.url;f.wc.isLoadingMainFrame=()=>true;assert.equal(storeInstallTarget(f.tab),null);f.wc.isLoadingMainFrame=()=>false;
 f.wc.session={};assert.equal(storeInstallTarget(f.tab),null);f.wc.session=f.ses;f.context.outdated=true;assert.equal(storeInstallTarget(f.tab),null);
});
test('the shell binds installation to the displayed tab and URL and deduplicates rapid clicks',async()=>{
 const f=fixture(),calls=[];let release,updates=0;
 const manager={states:new WeakMap(),run:async(_ses,request,{assertCurrent})=>{assertCurrent();calls.push(request);if(request.action==='list')return {items:[]};await new Promise(done=>release=done);assertCurrent();return {items:[]};}};
 const installer=new StoreExtensionInstaller({manager,tabs:f.tabs,onChange:()=>updates++});
 await assert.rejects(installer.installCurrent({tabId:'other',url:f.url}),/已变化/);await assert.rejects(installer.installCurrent({tabId:f.tab.id,url:f.url+'?changed=1'}),/已变化/);assert.equal(calls.length,0);
 const expected={tabId:f.tab.id,url:f.url},operation=installer.installCurrent(expected);await new Promise(done=>setImmediate(done));
 assert.equal(installer.status().busy,true);assert.equal(await installer.installCurrent(expected),false);release();assert.equal(await operation,true);
 assert.deepEqual(calls.map(c=>c.action),['list','install']);assert.equal(installer.status().busy,false);assert.match(installer.status().message,/已加载/);assert.ok(updates>=2);
});
test('a tab switch or navigation cannot finish installing against a stale store page',async()=>{
 for(const change of ['switch','navigate','close','account','dispose']){
  const f=fixture();let release,valid=true;
  const manager={states:new WeakMap(),run:async(_ses,request,{assertCurrent})=>{assertCurrent();if(request.action==='list')return {items:[]};await new Promise(done=>release=done);assertCurrent();return {items:[]};}};
  const installer=new StoreExtensionInstaller({manager,tabs:f.tabs,assertAccount:()=>{if(!valid)throw Error('account changed');}});
  const operation=installer.installCurrent({tabId:f.tab.id,url:f.url});await new Promise(done=>setImmediate(done));
  if(change==='switch')f.tabs.current=()=>({id:'other'});if(change==='navigate')f.wc.getURL=()=>f.url.replace('a'.repeat(32),'b'.repeat(32));if(change==='close')f.tabs.items=[];if(change==='account')valid=false;if(change==='dispose')installer.close();
  release();await assert.rejects(operation);assert.equal(installer.pending.get(f.ses).size,0);
 }
});
test('installed, disabled, cancelled and failed extensions have accurate action states',async()=>{
 const f=fixture(),calls=[],state={items:[{id:f.id,enabled:false,active:false}]};let cancelled=false,failure=false;
 const manager={states:new WeakMap([[f.ses,state]]),run:async(_ses,request)=>{calls.push(request);if(request.action==='list')return state;if(failure)throw Error('download failed');return {...state,cancelled};}};
 const installer=new StoreExtensionInstaller({manager,tabs:f.tabs}),expected={tabId:f.tab.id,url:f.url};
 assert.equal(installer.status().mode,'enable');await installer.installCurrent(expected);assert.equal(calls.at(-1).action,'enable');
 f.ses.extensions.getExtension=()=>({id:f.id});state.items[0].active=true;assert.equal(installer.status().mode,'installed');await installer.installCurrent(expected);assert.equal(calls.at(-1).action,'list');
 f.ses.extensions.getExtension=()=>null;state.items=[];cancelled=true;assert.equal(await installer.installCurrent(expected),false);assert.match(installer.status().message,/已取消/);
 cancelled=false;failure=true;await assert.rejects(installer.installCurrent(expected),/download failed/);assert.equal(installer.status().busy,false);assert.match(installer.status().message,/download failed/);
});
