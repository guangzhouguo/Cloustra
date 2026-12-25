import test from 'node:test';import assert from 'node:assert/strict';
import {PageDirectory} from '../page-directory.mjs';
function setup(){const context={mode:'connected'},other={mode:'local'},items=[{id:'a',url:'https://site.test/',title:'Native',context,deviceId:'host',view:{},hostBrowser:false},{id:'old',url:'https://old.test/',title:'Legacy',context,deviceId:'host',hostBrowser:true},{id:'foreign',url:'https://private.test/',context:other,deviceId:'other'}],opened=[],selected=[];const tabs={items,snapshot:()=>items,current:()=>items[0],select:id=>selected.push(id),close:id=>items.splice(items.findIndex(t=>t.id===id),1)};let current=context;const menu=new PageDirectory({tabs,getScope:()=>({context:current,deviceId:'host'}),load:async()=>({epoch:'host-epoch',pages:[{id:'held',kind:'native',profile:'daily',title:'Draft',url:'https://draft.test/?doc=1'},{id:'unsafe',url:'file:///secret'}]}),open:(url,options)=>opened.push({url,options})});return{menu,context,items,opened,selected,switch:()=>current=other};}
test('native directory never opens a DOM portal and preserves source drafts',async()=>{const f=setup();await f.menu.show();assert.deepEqual(f.menu.snapshot().entries.map(x=>x.id),['host:held','native:a']);await f.menu.open('native:a');assert.deepEqual(f.selected,['a']);await f.menu.show();await f.menu.open('host:held');assert.deepEqual(f.opened,[{url:'https://draft.test/?doc=1',options:{context:f.context,deviceId:'host',newTab:true}}]);assert.equal(f.items.length,3);});
test('a different selected device cannot reuse directory actions',async()=>{const f=setup();await f.menu.show();f.switch();await assert.rejects(f.menu.open('host:held'),/设备/);assert.equal(f.opened.length,0);});
test('native close updates immediately without waiting for host directory I/O',async()=>{const f=setup();await f.menu.show();f.menu.closeTab('native:a');assert.equal(f.items.some(x=>x.id==='a'),false);assert.equal(f.menu.snapshot().entries.some(x=>x.id==='native:a'),false);});
test('slow directory reads cannot reopen a dismissed directory',async()=>{const f=setup();let release,signal;f.menu.load=(_scope,options)=>{signal=options.signal;return new Promise(r=>release=r);};const loading=f.menu.show();f.menu.hide();assert.equal(signal.aborted,true);release({tabs:[]});await loading;assert.equal(f.menu.snapshot().open,false);});

test('host isolated task is visible but cannot silently reopen in a daily profile',async()=>{const f=setup();f.menu.load=async()=>({epoch:'e',pages:[{id:'task',title:'Login',url:'https://github.com/login',kind:'task',profile:'isolated',state:'waiting'}]});await f.menu.show();assert.equal(f.menu.snapshot().entries[0].profile,'isolated');await assert.rejects(f.menu.open('host:task'),/原设备/);assert.equal(f.opened.length,0);});
test('on the actual host, directory entry selects the original native tab only once',async()=>{const f=setup();f.context.mode='local';f.menu.load=async()=>({epoch:'e',pages:[{id:'a',title:'Original',url:'https://site.test/',kind:'native',profile:'daily'}]});await f.menu.show();assert.equal(f.menu.snapshot().entries.filter(t=>t.title==='Original').length,1);assert.equal(f.menu.snapshot().entries.length,1);await f.menu.open('host:a');assert.deepEqual(f.selected,['a']);assert.equal(f.opened.length,0);});
test('registered pages use classified all-device directory and take over instead of duplicating URLs',async()=>{const f=setup(),taken=[];f.context.pageChannel={list:async()=>({version:1,epoch:'e',pages:[{id:'logical',title:'On mini',group:'host',kind:'native',url:'https://example.test/',deviceName:'mini',openable:true,online:true}]}),take:async id=>{taken.push(id);return{state:'committed',id:'received'};}};await f.menu.show();assert.equal(f.menu.snapshot().entries[0].group,'host');await f.menu.open('shared:logical');assert.deepEqual(taken,['logical']);assert.equal(f.opened.length,0);});
test('uncertain takeover keeps an actionable directory with a clear status',async()=>{const f=setup();f.context.pageChannel={list:async()=>({version:1,epoch:'e',pages:[{id:'p',title:'P',group:'other',openable:true}]}),take:async()=>({state:'uncertain',id:'copy',message:'来源关闭尚未确认'})};await f.menu.show();await f.menu.open('shared:p');assert.equal(f.menu.snapshot().open,true);assert.match(f.menu.snapshot().error,/未确认/);});
test('older hosts still show original pages with explicit compatibility mode',async()=>{const f=setup();f.context.pageChannel={list:async()=>{throw Error('所选主机尚未连接新版网页目录');}};await f.menu.show();assert.equal(f.menu.snapshot().entries[0].id,'host:held');assert.equal(f.menu.snapshot().legacy,true);});
test('an open directory replaces obsolete page IDs after the host restarts',async()=>{const f=setup();let epoch='before';f.context.pageChannel={list:async()=>({version:1,epoch,pages:[{id:epoch,title:epoch,group:'other',openable:true}]})};await f.menu.show();epoch='after';await f.menu.update(f.context);assert.equal(f.menu.snapshot().open,true);assert.deepEqual(f.menu.snapshot().entries.map(p=>p.id),['shared:after']);assert.equal(f.menu.epoch,'after');});

test('uses the authenticated fallback host reference and switches to the live directory on late connection',async()=>{
 const f=setup();
 const host={id:'endpoint',ref:'client',name:'Other',host:true,online:true};
 f.context.pageChannel={ready:false,list:async()=>{throw Error('not ready');}};
 f.menu.load=async()=>({epoch:'legacy',pages:[],directory:{devices:[host]}});
 await f.menu.show();
 assert.equal(f.menu.devices[0]?.ref,'client');
 f.context.pageChannel={ready:true,list:async()=>({version:1,epoch:'connected',devices:[host],pages:[{id:'doc',title:'Report'}]})};
 await f.menu.update(f.context);
 assert.equal(f.menu.shared,true);assert.equal(f.menu.snapshot().entries[0]?.title,'Report');
});

test('a ready event during fallback refreshes the live list once, even if fallback finishes later',async()=>{
 const f=setup();
 const load=Promise.withResolvers(),started=Promise.withResolvers();
 let attempts=0;
 f.context.pageChannel={ready:false,list:async()=>{
  attempts++;
  if(!f.context.pageChannel.ready)throw Error('waiting');
  return {version:1,epoch:'live',devices:[],pages:[{id:'latest'}]};
 }};
 f.menu.load=()=>{started.resolve();return load.promise;};
 const open=f.menu.show();await started.promise;
 f.context.pageChannel.ready=true;
 await f.menu.update(f.context);
 load.resolve({epoch:'old',pages:[]});
 await open;
 assert.equal(f.menu.epoch,'live');assert.equal(attempts,2);
 assert.equal(f.menu.snapshot().entries[0]?.id,'shared:latest');
});
