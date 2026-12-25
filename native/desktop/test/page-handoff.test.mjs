import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';
import {PageEndpoint,closeNativePage} from '../page-handoff/endpoint.mjs';
class Contents extends EventEmitter {constructor(){super();this.url='https://example.test/a';this.destroyed=false;this.dirty=false;this.navigationHistory={getAllEntries:()=>[{url:this.url,title:'A'}],getActiveIndex:()=>0};}getBackgroundThrottling(){return true;}setBackgroundThrottling(){}getURL(){return this.url;}getTitle(){return'A';}isDestroyed(){return this.destroyed;}executeJavaScriptInIsolatedWorld(){return Promise.resolve(this.dirty);}close(){if(this.prevent)this.emit('will-prevent-unload',{});else{this.destroyed=true;this.emit('destroyed');}}}
function inspectable(wc){const frame={url:wc.url,frameToken:'fixture',processId:1,send:(_channel,id)=>queueMicrotask(()=>wc.emit('ipc-message',{senderFrame:frame},'cloustra:edit-state',id,[{token:frame.frameToken,dirty:wc.dirty}]))};frame.framesInSubtree=[frame];wc.mainFrame=frame;return wc;}
function fixture(){const context={},wc=inspectable(new Contents()),tab={id:'a',context,view:{webContents:wc}},tabs={items:[tab],onChange(){},layout(){},select(){},close(){}};return{wc,tab,tabs,context,endpoint:new PageEndpoint({tabs,context,method:()=> 'GET'})};}
test('directory metadata stays small and excludes query secrets',()=>{const f=fixture();f.wc.url+='?token=hidden';const result=f.endpoint.snapshot();assert.equal(result[0].url,'https://example.test/a');assert(!JSON.stringify(result).includes('hidden'));});
test('a task login stays on the original device and exposes only its origin in the page directory',async()=>{
 const f=fixture();
 f.wc.url='https://example.test/private-fixture';f.wc.getTitle=()=> 'private-fixture';
 f.tab.loginPending=true;f.tab.taskLogin=true;
 const [page]=f.endpoint.snapshot();
 assert.equal(page.url,'https://example.test');assert.doesNotMatch(JSON.stringify(page),/private-fixture/);
 await assert.rejects(f.endpoint.handle({kind:'export',id:'a',revision:page.revision,transferId:'login'}),/原设备/);
});
test('export rejects a page which navigated after the displayed directory',async()=>{const f=fixture(),page=f.endpoint.snapshot()[0];f.wc.url='https://example.test/b';await assert.rejects(f.endpoint.handle({kind:'export',id:'a',revision:page.revision,transferId:'one'}),/变化/);});
test('POST results stay on their original device',async()=>{
 const f=fixture();f.endpoint.method=()=> 'POST';
 const page=f.endpoint.snapshot()[0];
 await assert.rejects(f.endpoint.handle({kind:'export',id:'a',revision:page.revision,transferId:'one'}),/原设备/);
 assert.equal(f.wc.destroyed,false);
});
test('edits never block export and late input remains in a separate source tab',async()=>{
 const f=fixture(),frame=f.wc.mainFrame,send=frame.send,events=[];
 frame.send=(...args)=>{events.push('inspect');send(...args);};
 f.context.flushWebsiteSession=async()=>{events.push('sync');};
 const {revision}=f.endpoint.snapshot()[0];
 const request={id:'a',revision,transferId:'one',allowRetention:true};
 await f.endpoint.handle({kind:'export',...request});
 assert.deepEqual(events,['sync']);
 f.wc.dirty=true;
 const release=()=>f.endpoint.handle({kind:'release',...request});
 const receipt={closed:false,retained:true};
 assert.deepEqual(await Promise.all([release(),release()]),[receipt,receipt]);
 assert.deepEqual(await release(),receipt);
 assert.deepEqual(events,['sync','inspect']);
 assert.equal(f.wc.destroyed,false);
 assert.equal(f.tab.exported,true);
});
test('unsaved forms open directly and do not include form state in the transfer',async()=>{
 const f=fixture();f.wc.dirty=true;
 const args={id:'a',revision:1,transferId:'direct',allowRetention:true};
 const doc=await f.endpoint.handle({kind:'export',...args});
 assert.deepEqual(doc,{url:f.wc.url,revision:1,index:0,entries:[{url:f.wc.url,title:'A'}]});
 assert.deepEqual(await f.endpoint.handle({...args,kind:'release'}),{closed:false,retained:true});
 assert.equal(f.wc.destroyed,false);
});
test('export refuses a source that changes while its website login syncs',async()=>{
 const f=fixture();
 f.context.flushWebsiteSession=async()=>{f.wc.url='https://example.test/b';};
 const {revision}=f.endpoint.snapshot()[0];
 await assert.rejects(f.endpoint.handle({kind:'export',id:'a',revision,transferId:'one'}),/变化/);
 assert.equal(f.wc.destroyed,false);
});
test('release is idempotent and does not bypass beforeunload',async()=>{const f=fixture();f.wc.prevent=true;const page=f.endpoint.snapshot()[0];await f.endpoint.handle({kind:'export',id:'a',revision:page.revision,transferId:'one'});assert.deepEqual(await f.endpoint.handle({kind:'release',id:'a',revision:page.revision,transferId:'one'}),{closed:false});assert.equal(f.wc.destroyed,false);});
test('a confirmed release can be queried again after the original disappears',async()=>{const f=fixture(),page=f.endpoint.snapshot()[0];await f.endpoint.handle({kind:'export',id:'a',revision:page.revision,transferId:'one'});assert.deepEqual(await f.endpoint.handle({kind:'release',id:'a',revision:page.revision,transferId:'one'}),{closed:true});f.tabs.items=[];assert.deepEqual(await f.endpoint.handle({kind:'release',id:'a',revision:page.revision,transferId:'one'}),{closed:true});});
test('native safe close removes force-close handler temporarily and restores it on refusal',async()=>{const wc=new Contents();wc.prevent=true;const handler=()=>assert.fail('forced close');wc.on('close',handler);const tab={closeHandler:handler};assert.deepEqual(await closeNativePage(wc,tab),{closed:false});assert.equal(wc.listenerCount('close'),1);});
test('prepared targets cannot be used as proof after they navigate away',async()=>{const f=fixture(),wc=new Contents(),tab={id:'target',view:{webContents:wc},handoffPrepared:true};f.tabs.items.push(tab);f.endpoint.incoming.set('tx',{tab,preparedURL:'https://example.test/original',preparedRevision:1});assert.deepEqual(await f.endpoint.handle({kind:'prepared',id:'target',transferId:'tx'}),{ready:false});});
test('completed releases do not exhaust a lifetime quota after 128 pages',async()=>{const f=fixture();for(let i=0;i<140;i++){const wc=inspectable(new Contents()),tab={id:'p'+i,context:f.context,view:{webContents:wc}};f.tabs.items=[tab];const page=f.endpoint.snapshot()[0],transferId='tx'+i;await f.endpoint.handle({kind:'export',id:tab.id,revision:page.revision,transferId});await f.endpoint.handle({kind:'release',id:tab.id,revision:page.revision,transferId});}assert(f.endpoint.exports.size<128);});
test('lost connection reveals prepared pages without discarding or creating another page',()=>{const f=fixture(),wc=new Contents(),tab={id:'copy',context:f.context,view:{webContents:wc},handoffPrepared:true};f.tabs.items.push(tab);f.endpoint.incoming.set('tx',{tab});f.endpoint.recoverPending();assert.equal(tab.handoffPrepared,false);assert(tab.handoffRecovery);assert.equal(f.tabs.items.length,2);});
test('an inaccessible nested frame preserves its draft without blocking the destination',async()=>{
 const f=fixture();f.wc.mainFrame={framesInSubtree:[{send(){throw Error('detached');}}]};
 const args={id:'a',revision:1,transferId:'frame',allowRetention:true};
 await f.endpoint.handle({kind:'export',...args});
 assert.deepEqual(await f.endpoint.handle({...args,kind:'release'}),{closed:false,retained:true});
 assert.equal(f.wc.destroyed,false);
});
test('history restore failure returns immediately and keeps the original for the registry to cancel safely',async()=>{
 const f=fixture(),wc=new Contents();wc.navigationHistory.restore=async()=>{throw Error('not a pristine page');};f.tabs.add=()=>{const tab={id:'target',context:f.context,view:{webContents:wc}};f.tabs.items.push(tab);return tab;};f.tabs.materialize=()=>{};
 await assert.rejects(f.endpoint.handle({kind:'prepare',transferId:'restore-failure',document:{url:wc.url,entries:[{url:wc.url,title:'A'}],index:0}}),/历史恢复失败/);
 assert.equal(f.wc.destroyed,false);assert.equal(wc.listenerCount('dom-ready'),0);
});

test('a popup relationship is rechecked at transfer time instead of trusting directory metadata',async()=>{
 const f=fixture();f.tab.popup=true;f.tab.popupLinked=false;f.wc.executeJavaScriptInIsolatedWorld=async()=>true;
 const page=f.endpoint.snapshot()[0];assert.equal(page.blocked,undefined);await assert.rejects(f.endpoint.handle({kind:'export',id:'a',revision:page.revision,transferId:'relationship'}),/关联原页面/);assert.equal(f.wc.destroyed,false);
});
test('a sign-in callback stays on its original device and cannot leak through later navigation history',async()=>{
 const f=fixture(),ordinary=f.wc.url;
 f.wc.url+='?code=private&state=one';
 const p=f.endpoint.snapshot()[0];
 await assert.rejects(f.endpoint.handle({kind:'export',id:'a',revision:p.revision,transferId:'secret'}),/登录/);
 const callback=f.wc.url;f.wc.url=ordinary;
 f.wc.navigationHistory={getActiveIndex:()=>1,getAllEntries:()=>[{url:callback,title:'Login'},{url:ordinary,title:'Daily'}]};
 const doc=await f.endpoint.handle({kind:'export',id:'a',revision:f.endpoint.snapshot()[0].revision,transferId:'clean'});
 assert.equal(doc.entries.length,1);assert.equal(doc.entries[0].url,ordinary);
});

test('a local delivery cannot fall back to the connected session or confirm after losing the local receiver',async()=>{
 const f=fixture();
 const command={kind:'prepare-local',transferId:'delivery',document:{url:f.wc.url,entries:[{url:f.wc.url,title:'A'}],index:0}};
 await assert.rejects(f.endpoint.handle(command),/本机/);
 assert.equal(f.tabs.items.length,1);
 const air={mode:'local'},wc=new Contents();
 let current=air;
 f.endpoint.localContext=()=>current;
 f.tabs.add=(_url,opts)=>{
  const tab={id:'local-tab',...opts,view:{webContents:wc}};f.tabs.items.push(tab);return tab;
 };
 f.tabs.materialize=()=>{};
 wc.navigationHistory.restore=async()=>{wc.emit('dom-ready');};
 const result=await f.endpoint.handle(command);
 assert.equal(result.local,true);
 assert.equal(f.tabs.items.at(-1).context,air);
 const check={kind:'prepared',transferId:'delivery'};
 assert.deepEqual(await f.endpoint.handle(check),{local:true,ready:true});
 current=undefined;
 assert.equal((await f.endpoint.handle(check)).ready,false);
 assert.equal(f.wc.destroyed,false);
});

async function pendingCopy(){
 const f=fixture(),wc=inspectable(new Contents());
 const tab={id:'target',context:f.context,view:{webContents:wc},handoffPrepared:true};
 f.tabs.add=()=>{f.tabs.items.push(tab);return tab;};
 f.tabs.materialize=()=>{};
 wc.navigationHistory.restore=async()=>wc.emit('dom-ready');
 await f.endpoint.handle({kind:'prepare',transferId:'pending',document:{url:wc.url,entries:[{url:wc.url,title:'A'}],index:0}});
 f.endpoint.reveal(tab.id);
 return {...f,copy:tab,target:wc,expire:sourcePresent=>f.endpoint.handle({kind:'expire',id:tab.id,transferId:'pending',sourcePresent})};
}
test('expiry can only clean up the exact pending copy with a live original',async()=>{
 const f=await pendingCopy();
 await f.endpoint.handle({kind:'expire',id:'different',transferId:'pending',sourcePresent:true});
 assert.equal(f.target.destroyed,false);
 await f.expire(true);
 assert.equal(f.target.destroyed,true);assert.equal(f.wc.destroyed,false);
 assert.equal(f.endpoint.incoming.size,0);
});
for(const scenario of ['edited','active','navigated','unreachable source','beforeunload']){
 test('expiry preserves the '+scenario+' copy and removes the recovery lock',async()=>{
  const f=await pendingCopy();
  if(scenario==='edited')f.target.dirty=true;
  if(scenario==='active')f.tabs.current=()=>f.copy;
  if(scenario==='navigated')f.target.url='https://example.test/other';
  if(scenario==='beforeunload')f.target.prevent=true;
  await f.expire(scenario!=='unreachable source');
  assert.equal(f.target.destroyed,false);assert.equal(f.copy.handoffRecovery,false);
  assert.equal(f.endpoint.incoming.size,0);
  assert.equal(f.endpoint.snapshot().find(p=>p.id==='target').blocked,undefined);
 });
}
test('a changed source that rejected release can return to the directory and transfer again',async()=>{
 const f=fixture(),request={id:'a',transferId:'expired',revision:1};
 await f.endpoint.handle({...request,kind:'export'});
 f.wc.url='https://example.test/next';
 await assert.rejects(f.endpoint.handle({...request,kind:'release'}),/变化/);
 assert.deepEqual(await f.endpoint.handle({...request,kind:'cancel-export',expired:true}),{present:true});
 assert.equal(f.endpoint.exports.size,0);
 const retry={id:'a',transferId:'retry',revision:f.endpoint.snapshot()[0].revision};
 await f.endpoint.handle({...retry,kind:'export'});
 assert.equal(f.wc.destroyed,false);
});
test('a retained source is reattached to its original shortcut if the receipt was lost',async()=>{
 const f=fixture(),command={id:'a',transferId:'lost',revision:1};
 f.tab.homePageId='home';f.wc.dirty=true;
 await f.endpoint.handle({...command,kind:'export'});
 await f.endpoint.handle({...command,kind:'release',allowRetention:true});
 assert.equal(f.tab.exported,true);
 await f.endpoint.handle({...command,kind:'cancel-export',expired:true,transferId:'different'});
 assert.equal(f.tab.exported,true);
 assert.deepEqual(await f.endpoint.handle({...command,kind:'cancel-export',expired:true}),{present:true});
 assert.equal(f.tab.homePageId,'home');assert.equal(f.tab.exported,false);
 assert.equal(f.wc.destroyed,false);
});
test('a disconnected receiver clears the pending flag locally after ten minutes without losing its only copy',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=await pendingCopy();
 f.endpoint.recoverPending();
 t.mock.timers.tick(599999);assert.equal(f.copy.handoffRecovery,true);
 t.mock.timers.tick(1);assert.equal(f.copy.handoffRecovery,false);
 assert.equal(f.target.destroyed,false);assert.equal(f.endpoint.incoming.size,0);
});
test('late display replies cannot re-lock a committed or expired target',async()=>{
 for(const kind of ['activate','expire']){
  const f=await pendingCopy();
  await f.endpoint.handle({kind,id:f.copy.id,transferId:'pending'});
  f.endpoint.reveal(f.copy.id);
  assert.equal(f.copy.handoffRecovery,false);
 }
});
test('a source that missed cancellation reclaims all export slots after ten minutes',async t=>{
 t.mock.timers.enable({apis:['Date']});
 const f=fixture(),command={kind:'export',id:'a',revision:1};
 for(let i=0;i<128;i++)await f.endpoint.handle({...command,transferId:'old'+i});
 await assert.rejects(f.endpoint.handle({...command,transferId:'retry'}),/接管/);
 t.mock.timers.tick(600000);
 await f.endpoint.handle({...command,transferId:'retry'});
 assert.equal(f.endpoint.exports.size,1);
 assert.equal(f.wc.destroyed,false);
});
