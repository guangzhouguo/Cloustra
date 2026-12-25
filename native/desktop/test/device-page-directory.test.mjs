import test from 'node:test';
import assert from 'node:assert/strict';
import {DevicePageDirectory,refreshPageReceivers} from '../device-page-directory.mjs';
function fixture(){
 const events=[];let active='air',stale=false;
 const scopes=['air','mini','mini2'].map(id=>{
  const context={mode:id==='air'?'local':'connected',pageChannel:{
   list:async()=>({version:1,epoch:id,viewerId:'viewer',devices:[{id:'viewer',ref:'air',name:'Air',online:true},{id:'host',ref:id,name:id,online:true,host:true}],
    pages:[{id:'same',title:id,url:'https://test.example/'+id+'?token=secret#fragment',profile:'daily',group:'host',deviceId:'host',originId:'host',deviceName:id,online:true,openable:true}]}),
   take:async page=>{events.push([id,'take',page]);return {state:'committed'};},
   sendPage:async(...a)=>{events.push([id,'send',...a]);return {state:'committed'};}
  }};
  return {deviceId:id,name:id,context,valid:()=>!stale};
 });
 const menu=new DevicePageDirectory({tabs:{snapshot:()=>[],items:[]},getScope:()=>scopes.find(s=>s.deviceId===active),scopes:()=>scopes.map(s=>({...s,resolve:async()=>s.context})),activate:async s=>{active=s.deviceId;},load:async()=>({requests:[]}),onChange(){}});
 return {menu,scopes,events,invalidate:()=>{stale=true;},active:()=>active};
}
test('all authorized host contexts stay visible, distinct and actionable from a local directory',async()=>{
 const f=fixture();await f.menu.show();
 const list=f.menu.snapshot(),entries=list.entries;
 assert.equal(entries.length,3);assert.equal(new Set(entries.map(e=>e.id)).size,3);
 assert.equal(JSON.stringify(list).includes('secret'),false);
 assert.equal(f.active(),'air');
 const mini=entries.find(e=>e.title==='mini');
 await f.menu.open(mini.id);
 assert.equal(f.active(),'mini');assert.deepEqual(f.events,[['mini','take','same']]);
});
test('routes a send through the right host without switching, and drops revoked and stale rows',async()=>{
 const f=fixture();await f.menu.show();const row=f.menu.snapshot().entries.find(e=>e.title==='mini2');
 await f.menu.send(row.id,'viewer');
 assert.deepEqual(f.events,[['mini2','send','same','host','viewer']]);assert.equal(f.active(),'air');
 f.invalidate();assert.equal(f.menu.snapshot().entries.length,0);
 await assert.rejects(f.menu.open(row.id));assert.equal(f.events.length,1);
});
test('one offline host leaves the rest usable',async()=>{
 const f=fixture();f.scopes[2].context.pageChannel.list=async()=>{throw Error('offline');};await f.menu.show();
 assert.equal(f.menu.snapshot().entries.length,2);
 assert.ok(f.menu.snapshot().devices.some(d=>d.name==='mini2'&&d.error));
});
function threeDevices(){
 const f=fixture(),names=['Lab_Air','Lab_Mini','guo'];
 const scopes=f.menu.options.scopes;
 f.menu.options.scopes=()=>scopes().map((s,i)=>({...s,local:i===0,name:names[i]}));
 const peer=(id,ref,name,host=false)=>({id,ref,name,host,online:true});
 const records=f.scopes.map((s,i)=>({version:1,epoch:s.deviceId,viewerId:i===0?'local':'air',
  devices:i===0?[peer('local','A','Air.local',true)]:i===1?[
   peer('mini','M','mini.local',true),peer('other-mini','M','mini.local'),peer('air','A','Air.local'),peer('guo-channel','G','guo')
  ]:[],pages:[]}));
 f.scopes.forEach((s,i)=>s.context.pageChannel.list=async()=>records[i]);
 const page=(id,deviceId,originId=deviceId)=>({id,title:id,url:'https://example.test',deviceId,originId,group:'other',kind:'native',
  profile:'daily',online:true,moved:originId!==deviceId,canReturn:originId!==deviceId,openable:true});
 return {...f,records,peer,page,names};
}

test('only account devices count when a host advertises another connection before its own host record arrives',async()=>{
 const f=threeDevices();await f.menu.show();
 assert.deepEqual(f.menu.snapshot().devices.map(d=>d.name),f.names);
 f.records[2].devices.push(f.peer('third','G','guo',true));
 await f.menu.update(f.scopes[2].context);
 assert.deepEqual(f.menu.snapshot().devices.map(d=>d.name),f.names);
});

test('matching the viewer resolves its label without moving the network owner or changing the return route',async()=>{
 const f=threeDevices();
 f.records[1].pages.push(f.page('doc','guo-channel','mini'));
 await f.menu.show();
 let {devices,entries:[row]}=f.menu.snapshot();
 assert.equal(devices.length,3);
 assert.equal(row.deviceKey,devices[1].key);
 assert.equal(row.connectionName,'guo');
 const id=row.id;
 f.records[2].devices.push(f.peer('third','G','workstation',true));
 await f.menu.update(f.scopes[2].context);
 row=f.menu.snapshot().entries[0];
 assert.equal(row.deviceKey,devices[1].key);assert.equal(row.id,id);
 assert.equal(row.originName,'Lab_Mini');assert.equal(row.deviceName,'Lab_Mini');assert.equal(row.openedOn,'guo');
 await f.menu.send(id,'origin');
 assert.deepEqual(f.events,[['mini','send','doc','guo-channel','origin']]);
});

test('duplicate connections are never offered as self or duplicate destinations, including after reconnect',async()=>{
 const f=threeDevices();
 const {devices,pages}=f.records[1];
 devices.push(f.peer('air-extra','A','Air.local'),f.peer('second-guo','G','guo'));
 pages.push(f.page('doc','other-mini'));
 await f.menu.show();
 const snapshot=()=>f.menu.snapshot().entries[0];
 assert.deepEqual(snapshot().targets.map(d=>d.id),['air','guo-channel']);
 devices.find(d=>d.id==='guo-channel').online=false;
 await f.menu.update(f.scopes[1].context);
 assert.deepEqual(snapshot().targets.map(d=>d.id),['air','second-guo']);
 await f.menu.send(snapshot().id,'second-guo');
 assert.deepEqual(f.events,[['mini','send','doc','other-mini','second-guo']]);
});

test('two distinct hosts named guo keep separate groups and channels even if their aliases match a third client',async()=>{
 const f=threeDevices();const scopes=f.menu.options.scopes;
 f.menu.options.scopes=()=>scopes().map((s,i)=>i?{...s,name:'guo'}:s);
 f.records[2].devices.push(f.peer('third','G','guo',true));
 f.records[1].devices.push(f.peer('guest','U','guo'));
 f.records[1].pages.push(f.page('one','mini'),f.page('two','guo-channel'),f.page('three','guest'));
 await f.menu.show();
 const {devices,entries}=f.menu.snapshot();
 assert.deepEqual(devices.map(d=>d.name),['Lab_Air','guo','guo (2)']);
 assert.deepEqual(entries.map(p=>p.deviceKey),[devices[1].key,devices[1].key,devices[1].key]);
 assert.equal(entries[1].openedOn,'guo (2)');
 assert.equal(entries[2].connectionName,'guo');
 assert.equal(new Set(entries[0].targets.map(t=>t.name)).size,3);
});

test('stale destinations do not allow a loopback, and clients without references are not collapsed by name',async()=>{
 const f=threeDevices(),mini=f.records[1];
 mini.devices.push(f.peer('foreign-one',undefined,'guest'),f.peer('foreign-two',undefined,'guest'));
 mini.pages.push(f.page('doc','mini'));
 await f.menu.show();
 const row=f.menu.snapshot().entries[0];
 assert.deepEqual(row.targets.map(t=>t.id),['air','guo-channel','foreign-one','foreign-two']);
 await f.menu.send(row.id,'other-mini');
 assert.deepEqual(f.events,[]);
 assert.match(f.menu.snapshot().error,/刷新/);
});

test('a search displayed on Air through Mini stays under Mini and only the Mini host is offered once',async()=>{
 const f=threeDevices();
 f.records[1].pages.push({...f.page('search','air'),group:'current',localId:'on-air'});
 f.records[2].devices.push(f.peer('third','G','guo',true));
 await f.menu.show();
 const {devices,entries:[row]}=f.menu.snapshot();
 assert.equal(row.deviceKey,devices[1].key);
 assert.equal(row.deviceName,'Lab_Mini');
 assert.equal(row.openedOn,'Lab_Air');
 assert.equal(row.original,true);
 assert.deepEqual(row.targets,[{id:'mini',name:'Lab_Mini'},{id:'guo-channel',name:'guo'}]);
 await f.menu.send(row.id,'mini');
 assert.deepEqual(f.events,[['mini','send','search','air','mini']]);
});

test('conversation shortcuts take by directory ID without fetching the directory or legacy requests',async()=>{
 const {menu,scopes,events}=fixture(),context=scopes[0].context;
 context.pageChannel.list=async()=>{events.push('list');throw Error('slow directory');};
 menu.options.load=async()=>{events.push('legacy');return {requests:[]};};
 context.warmup=opts=>{if(opts?.check!==false)events.push('probe');};
 await menu.openById(context,'same');
 assert.deepEqual(events,[['air','take','same']]);
 assert(!menu.visible);
});

test('the ordinary take receipt focuses an existing local tab only in the originating context',async()=>{
 const {menu,scopes,events}=fixture(),context=scopes[0].context;
 menu.options.tabs.items=[{id:'tab',context:scopes[1].context},{id:'tab',context}];
 menu.options.tabs.select=id=>events.push(['select',id]);
 context.pageChannel.take=async id=>{
  if(id==='closed')throw Error('网页已关闭，请刷新目录');
  if(id==='pending')return {state:'uncertain',id:'tab',message:'待确认'};
  return {state:'committed',id:'tab'};
 };
 await menu.openById(context,'same');
 await assert.rejects(menu.openById(scopes[1].context,'same'));
 await assert.rejects(menu.openById(context,'closed'),/已关闭/);
 await assert.rejects(menu.openById(context,'pending'),/待确认/);
 menu.options.tabs.items.pop();
 await menu.openById(context,'same');
 assert.deepEqual(events,[['select','tab']]);
});

test('a device switch during channel recovery cannot dispatch or focus a stale shortcut',async()=>{
 const {menu,scopes,events}=fixture(),context=scopes[0].context;
 const wait=Promise.withResolvers();
 context.pageChannel.ready=false;
 context.pageChannel.available=()=>wait.promise;
 const opening=menu.openById(context,'same');
 context.outdated=true;
 wait.resolve();
 await assert.rejects(opening,/设备/);
 assert.deepEqual(events,[]);
});

test('a late take receipt cannot focus a tab after switching devices',async()=>{
 const {menu,scopes,events}=fixture(),context=scopes[0].context;
 const receipt=Promise.withResolvers();
 menu.options.tabs.items=[{id:'tab',context}];
 menu.options.tabs.select=id=>events.push(id);
 context.pageChannel.take=()=>receipt.promise;
 const opening=menu.openById(context,'same');
 await menu.options.activate(scopes[1]);
 receipt.resolve({state:'committed',id:'tab'});
 await assert.rejects(opening,/设备/);
 assert.deepEqual(events,[]);
});

test('third device without a receiver is visible but only a live channel on the source host can receive',async()=>{
 const f=threeDevices(),mini=f.records[1];
 f.records[2].devices.push(f.peer('third','G','workstation',true));
 mini.devices.pop();
 mini.pages.push({...f.page('letter','mini'),group:'background',kind:'background',postOffice:true});
 await f.menu.show();
 const row=()=>f.menu.snapshot().entries[0];
 assert.equal(row().postOffice,true);
 assert.deepEqual(row().destinations,[{id:'air',name:'Lab_Air'},{id:'',name:'guo',unavailable:'disconnected'}]);
 await f.menu.send(row().id,'third');
 await f.menu.send(row().id,'');
 assert.deepEqual(f.events,[]);
 mini.devices.push(f.peer('receiver','G','workstation'));
 await f.menu.update(f.scopes[1].context);
 assert.deepEqual(row().destinations,[{id:'air',name:'Lab_Air'},{id:'receiver',name:'guo'}]);
 await f.menu.send(row().id,'receiver');
 assert.deepEqual(f.events,[['mini','send','letter','mini','receiver']]);
 mini.devices.at(-1).online=false;
 await f.menu.update(f.scopes[1].context);
 await f.menu.send(row().id,'receiver');
 assert.equal(f.events.length,1);
 assert.equal(row().destinations.at(-1).unavailable,'disconnected');
});

test('offline registered hosts are not sent to and moved pages have a separate return action',async()=>{
 const f=threeDevices(),scopes=f.menu.options.scopes;
 f.menu.options.scopes=()=>scopes().map((s,i)=>({...s,isOffline:()=>i===2}));
 f.records[1].devices.pop();
 f.records[1].pages.push(f.page('doc','air','mini'),{...f.page('task','mini'),kind:'task'});
 await f.menu.show();
 const {entries:[moved,task]}=f.menu.snapshot();
 assert.deepEqual(moved.destinations,[{id:'',name:'guo',unavailable:'offline'}]);
 assert.deepEqual(task.destinations,[]);
});

test('background receiver discovery refreshes a missing peer without reviving a previous account',async()=>{
 let reads=0,updates=0;
 const account={generation:1,data:{account:{id:'owner'}},async refresh(){reads++;}};
 const update=()=>{updates++;};
 await refreshPageReceivers({...account,data:null},update);
 assert.equal(reads,0);
 await refreshPageReceivers(account,update);
 assert.equal(reads,1);assert.equal(updates,1);
 const stale=refreshPageReceivers(account,update);
 ++account.generation;
 await stale;
 assert.equal(updates,1);
});

function disconnectedReceiver(){
 const f=threeDevices(),source=f.records[1],destination=f.records[2];
 f.scopes[1].hostId='source-account-host';f.scopes[2].hostId='other-account-host';
 source.localDelivery=true;source.devices.pop();
 source.pages.push({...f.page('doc','air','mini'),group:'current',localId:'tab'});
 const host={...f.peer('target-local','G','Laptop',true),receiverConnect:true};
 destination.devices.push(host,f.peer('air','A','Air'));
 destination.pages.push({...f.page('second','air'),group:'current',localId:'secondTab'});
 const remote=f.scopes[2].context.pageChannel;
 remote.ready=true;
 remote.connectReceiver=async(...args)=>{
  f.events.push(['connect',...args]);
  source.devices.push(f.peer('fresh-receiver','G','Laptop'));
  return {connected:true};
 };
 const row=()=>f.menu.snapshot().entries.find(e=>e.title==='doc');
 return {...f,row,source,destination,remote,host};
}
test('Air connects the selected third device and sends only to its fresh registration on the page host',async()=>{
 const f=disconnectedReceiver();
 await f.menu.show();
 const row=f.row(),option=row.destinations.find(d=>d.name==='guo');
 assert.equal(option.connect,true);
 assert.ok(option.id);
 assert.equal(row.targets.length,0);
 await f.menu.send(row.id,option.id);
 assert.deepEqual(f.events,[['connect','source-account-host','mini','target-local'],['mini','send','doc','air','fresh-receiver']]);
 assert.equal(f.active(),'air');
 assert.equal(f.row().destinations[0].id,'fresh-receiver');
});
test('the registration must be live on the original host and belong to the selected device',async()=>{
 for(const failure of ['none','wrong-ref','disconnected','changed-host','moved','lost-access','timeout','replaced','ambiguous-after','duplicate','navigated','blocked']){
  const f=disconnectedReceiver();
  await f.menu.show();
  const row=f.row(),option=row.destinations[0];
  assert.equal(option.connect,true);
  f.remote.connectReceiver=async()=>{
   if(failure==='timeout')throw Error('timeout');
   if(failure==='lost-access')f.invalidate();
   if(failure==='changed-host')f.source.epoch='other';
   if(failure==='navigated')f.source.pages[0].url='https://example.test/other';
   if(failure==='moved')f.source.pages[0].deviceId='mini';
   if(failure==='blocked')f.source.pages[0].blocked='登录中';
   if(failure==='replaced')f.host.ref='replacement';
   if(failure==='duplicate')f.source.devices.push(f.peer('duplicate','G','Laptop'));
   if(failure==='ambiguous-after')f.source.devices[0].ref='G';
   if(failure!=='none')f.source.devices.push({...f.peer('new',failure==='wrong-ref'?'unknown':'G','guo'),online:failure!=='disconnected'});
   return {connected:true};
  };
  if(failure==='lost-access')await assert.rejects(f.menu.send(row.id,option.id));
  else {await f.menu.send(row.id,option.id);assert.match(f.menu.error,/原网页已保留/,failure);}
  assert.deepEqual(f.events,[],failure);
 }
});
test('a legacy, missing, ambiguous or unauthorised receiver cannot be woken by guessing a menu value',async()=>{
 for(const failure of ['legacy','old-source','no-id','no-host','ambiguous','offline','disconnected']){
  const f=disconnectedReceiver();
  if(failure==='legacy')delete f.host.receiverConnect;
  if(failure==='old-source')delete f.source.localDelivery;
  if(failure==='no-id')delete f.scopes[1].hostId;
  if(failure==='no-host')delete f.scopes[2].hostId;
  if(failure==='ambiguous')f.host.ref='M';
  if(failure==='offline')f.host.online=false;
  if(failure==='disconnected')f.remote.ready=false;
  await f.menu.show();
  const row=f.row();
  assert.ok(!row.destinations.some(t=>t.connect),failure);
  await f.menu.send(row.id,'connect:1-2:target-local');
  assert.deepEqual(f.events,[],failure);
 }
});
test('a directory read started before reconnect cannot overwrite the receiver or block the send',async()=>{
 const f=disconnectedReceiver();
 await f.menu.show();
 const row=f.row(),slow=Promise.withResolvers(),channel=f.scopes[1].context.pageChannel;
 const old=structuredClone(f.source),list=channel.list;
 channel.list=()=>slow.promise;
 const refreshing=f.menu.update(f.scopes[1].context);
 channel.list=list;
 await f.menu.send(row.id,row.destinations[0].id);
 slow.resolve(old);await refreshing;
 assert.equal(f.events.filter(e=>e[1]==='send').length,1);
 assert.equal(f.row().targets[0].id,'fresh-receiver');
});
