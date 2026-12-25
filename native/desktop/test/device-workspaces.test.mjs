import test from 'node:test';
import assert from 'node:assert/strict';
import {DeviceWorkspaces,workspaceEntryURL} from '../device-workspaces.mjs';
import {HostBrowserController} from '../host-browser.mjs';
import {targetPartition} from '../browser-target.mjs';

function fixture(getContext,options={}){
 const remote={id:'https://device.example/',name:'Remote',target:{id:'https://device.example/',url:'https://device.example/'},available:true};
 const local={id:'local',local:true,available:true};
 const catalog={selectedId:'local',get:id=>id==='local'?local:id===remote.id?remote:undefined,resolve:id=>id,select(id){this.selectedId=id;return this.get(id);},snapshot(){return {devices:[local,remote],selectedId:this.selectedId,brainId:this.brainId};},save:async()=>{}};
 const tabs={items:[{id:'local-tab',deviceId:'local'}],active:'local-tab',current(){return this.items.find(t=>t.id===this.active);},layout(){},add(url,options){const tab={id:'new-'+this.items.length,url,...options};this.items.push(tab);return tab;},select(id){this.active=id;}};
 const manager=new DeviceWorkspaces({catalog,tabs,home:new URL('http://127.0.0.1/'),localContext:{id:'local'},getContext,onChange(){},...options});
 return {manager,catalog,remote,tabs};
}
test('device space routes town and workspace only to its own loaded console, preserving the covered website',()=>{
 const {manager,tabs}=fixture(),sent=[];
 const owner={id:'console',workspace:true,deviceId:'local',context:manager.localContext,simpleWorkspace:true,
  view:{webContents:{isDestroyed:()=>false,focus(){},send:(...args)=>sent.push(args)}}};
 const website=tabs.current();website.draft='unsent';tabs.items.push(owner);
 manager.devicesOpen=true;manager.display();
 assert.equal(manager.snapshot().deviceNavigationReady,true);
 manager.navigateFromOverlay('workspace');
 assert.equal(tabs.current(),owner);assert.equal(tabs.hidden,false);assert.equal(website.draft,'unsent');
 assert.equal(manager.snapshot().deviceNavigationReady,false);
 manager.navigateFromOverlay('workspace');
 manager.devicesOpen=true;manager.display();manager.navigateFromOverlay('town');
 assert.deepEqual(sent,[['workspace-bar:command','workspace'],['workspace-bar:command','town']]);
 assert.equal(manager.snapshot({accountOpen:true}).deviceNavigationReady,true);
 owner.context.outdated=true;
 assert.equal(manager.snapshot({accountOpen:true}).deviceNavigationReady,false);
 manager.navigateFromOverlay('workspace',true);
 owner.context.outdated=false;
 tabs.select(website.id);manager.devicesOpen=true;website.sensitive=true;manager.display();
 manager.navigateFromOverlay('workspace');assert.equal(manager.devicesOpen,true);assert.equal(tabs.current(),website);
 website.sensitive=false;owner.loadFailed=true;manager.navigateFromOverlay('town');
 assert.equal(sent.length,2);assert.equal(manager.devicesOpen,true);
});
test('web tabs and the page directory can open Hub only on the selected live workbench',()=>{
 const {manager,tabs}=fixture(),sent=[];
 const owner={id:'console',workspace:true,deviceId:'local',context:manager.localContext,simpleWorkspace:true,
  view:{webContents:{isDestroyed:()=>false,focus(){},send:(...args)=>sent.push(args)}}};
 const web=tabs.current();
 web.draft='unsent';tabs.items.push(owner);
 assert.equal(manager.snapshot().deviceNavigationReady,true);
 manager.navigateFromOverlay('town');
 assert.equal(tabs.current(),web);
 manager.navigateFromOverlay('workspace');
 assert.equal(tabs.current(),owner);
 assert.equal(manager.snapshot().deviceNavigationReady,false);
 assert.equal(manager.snapshot({pageDirectoryOpen:true}).deviceNavigationReady,true);
 manager.navigateFromOverlay('workspace',true);
 assert.deepEqual(sent,[['workspace-bar:command','workspace'],['workspace-bar:command','workspace']]);
 assert.equal(web.draft,'unsent');
 tabs.select(web.id);
 for(const props of [{sensitive:true},{deviceId:'other'},{handoffPrepared:true},{loginPending:true}]){
  const tab={...web,...props};tabs.items[0]=tab;
  assert.equal(manager.snapshot({pageDirectoryOpen:true}).deviceNavigationReady,false);
  manager.navigateFromOverlay('workspace',true);
  assert.equal(tabs.current(),tab);
 }
 assert.equal(sent.length,2);
});
test('does not restore a saved development preference on a host without a development URL',()=>{
 const {manager}=fixture(async()=>{}, {developmentAllowed:true,developmentMode:true,developmentDevices:['local']});
 assert.equal(manager.snapshot().developmentMode,false);
});
test('stable installation opens the normal entrance even with a saved development preference',async()=>{
 const {manager}=fixture(async()=>{}, {developmentAllowed:false,developmentMode:true,developmentDevices:['local']});
 assert.equal(manager.snapshot().developmentMode,false);
 assert.equal(manager.snapshot().developmentAllowed,false);
 await assert.rejects(manager.setDevelopmentMode(true),/稳定通道/);
});
test('phone chat owns the connected entrance and keeps the project host and its development preference intact',async()=>{
 const phone={id:'phone:handset',kind:'phone',name:'Android One',online:true};
 const connectionWrites=[],developmentWrites=[];
 const getContext=async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>Response.json({csrfToken:'ok'})}});
 const {manager,catalog,remote,tabs}=fixture(getContext,{phoneForTab:tab=>tab?.id==='phone-chat'?phone:undefined,
  onConnectionChange:async id=>connectionWrites.push(id),onDevelopmentChange:async value=>developmentWrites.push(value)});
 tabs.select=function(id){this.active=id;manager.follow(this.current());};
 remote.developmentTarget={...remote.target,url:'https://preview.example/',development:true};
 catalog.brainId=remote.id;await manager.select(remote.id,{connection:true,projects:true});await manager.setDevelopmentMode(true);
 const project=tabs.current();project.draft='project draft';
 const phoneTab={id:'phone-chat',gateway:true,deviceId:remote.id,context:await getContext(remote.target),draft:'phone draft'};
 tabs.items.push(phoneTab);const writes=[connectionWrites.length,developmentWrites.length];
 tabs.select(phoneTab.id);manager.display();
 const view=manager.snapshot();assert.equal(view.selectedDevice,phone);assert.equal(view.connectionDevice,phone);assert.equal(view.workspaceSide,'connected');
 await assert.rejects(manager.setDevelopmentMode(false),/请先选择电脑/);
 assert.equal(view.brainId,remote.id);assert.deepEqual(view.visibleTabIds,[phoneTab.id]);assert.equal(tabs.hidden,false);
 assert.equal(manager.developmentMode,true);assert.deepEqual([connectionWrites.length,developmentWrites.length],writes);
 await manager.switchWorkspace('local');assert.equal(manager.snapshot().selectedDevice.id,'local');assert.equal(manager.snapshot().connectionDevice,phone);
 await manager.switchWorkspace('connected');assert.equal(tabs.current(),phoneTab);assert.equal(tabs.current().draft,'phone draft');
 await manager.select(remote.id,{projects:true,connection:true});assert.equal(tabs.current(),project);assert.equal(project.draft,'project draft');
 assert.equal(manager.snapshot().selectedDevice,remote);assert.equal(manager.snapshot().connectionDevice,remote);
 tabs.select(phoneTab.id);await manager.switchWorkspace('local');tabs.items.splice(tabs.items.indexOf(phoneTab),1);
 assert.equal(manager.snapshot().connectionDevice,remote);
});
test('sliding entrances restore the selected remote workbench and preserve local network and both drafts',async()=>{
 const remembered=[];
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}),{onConnectionChange:async id=>remembered.push(id)});
 await f.manager.select('local',{projects:true});const local=f.tabs.current();assert.equal(local.url,'http://127.0.0.1/');local.draft='local draft';
 await f.manager.select(f.remote.id,{connection:true,projects:true});const remote=f.tabs.current();assert.equal(remote.url,'https://device.example/');remote.draft='remote draft';
 remote.view={webContents:{isDestroyed:()=>false,executeJavaScript:()=>assert.fail('switching must not navigate the retained console')}};
 const site=f.tabs.add('https://site.example/',{deviceId:f.remote.id,context:f.manager.context});f.manager.show(site);
 await f.manager.switchWorkspace('connected');assert.equal(f.tabs.current(),remote);assert.equal(remote.draft,'remote draft');
 await f.manager.switchWorkspace('local');assert.equal(f.tabs.current(),local);assert.equal(local.draft,'local draft');assert.equal(f.manager.context,f.manager.localContext);
 assert.equal(f.manager.snapshot().connectionDevice.id,f.remote.id);assert.equal(f.manager.snapshot().workspaceSide,'local');
 await f.manager.switchWorkspace('connected');assert.equal(f.tabs.current(),remote);assert.equal(f.manager.snapshot().workspaceSide,'connected');assert.equal(f.tabs.items.includes(site),true);assert.deepEqual(remembered,[f.remote.id,f.remote.id,f.remote.id]);
});
test('opening the workbench address keeps the neutral entry and explicit deep links',async()=>{
 const f=fixture(async()=>{}, {websiteURL:value=>value});
 await f.manager.select('local');
 const tab=f.tabs.current(),visits=[];
 tab.view={webContents:{isDestroyed:()=>false,loadURL:async url=>{visits.push(url);tab.url=url;}}};
 tab.url='http://127.0.0.1/?app=paint';
 for(const [query,expected] of [['',''],['?app=codex','?app=codex'],['?mail=1','?mail=1'],['?workspaceSession=abc','?workspaceSession=abc']]){
  await f.manager.browse('http://127.0.0.1/'+query);assert.equal(visits.at(-1),'http://127.0.0.1/'+expected);
 }
});
test('connected side can return to this physical machine through its account without replacing local context',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}));
 f.catalog.get('local').target={id:'https://self.example/',url:'https://self.example/'};f.catalog.brainId='local';
 await f.manager.switchWorkspace('local');const local=f.tabs.current();
 await f.manager.switchWorkspace('connected');const cloud=f.tabs.current();assert.equal(cloud.gateway,true);assert.notEqual(cloud,local);assert.equal(f.manager.snapshot().workspaceSide,'connected');
 await f.manager.switchWorkspace('local');assert.equal(f.tabs.current(),local);assert.equal(f.manager.context,f.manager.localContext);
 await f.manager.switchWorkspace('connected');assert.equal(f.tabs.current(),cloud);
});
test('device entrances leave the initial page to its workspace, resume their own room and honor explicit links',async()=>{
 const getContext=async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>Response.json({csrfToken:'ok'})}});
 const {manager,catalog,tabs}=fixture(getContext,{websiteURL:value=>value});
 const localEntry=manager.home.href;
 const cloudEntry='https://cloud.example/computers/11111111-1111-4111-8111-111111111111/';
 catalog.get('local').target={id:cloudEntry,url:cloudEntry};catalog.brainId='local';
 const navigations=[];
 function openRoom(entry,id){
  const tab=tabs.current();
  assert.equal(tab.url,entry);
  tab.url=entry+'?home=1&town=1&workspaceSession='+id;
  tab.view={webContents:{isDestroyed:()=>false,loadURL:async url=>{navigations.push(url);tab.url=url;}}};
  return tab;
 }
 await manager.switchWorkspace('local');const local=openRoom(localEntry,'local-room');
 await manager.switchWorkspace('connected');const cloud=openRoom(cloudEntry,'connected-room');
 await manager.switchWorkspace('local');assert.equal(tabs.current(),local);
 await manager.browse(localEntry);assert.match(local.url,/workspaceSession=local-room$/);
 await manager.browse(cloudEntry);assert.equal(tabs.current(),cloud);assert.match(cloud.url,/workspaceSession=connected-room$/);
 assert.deepEqual(navigations,[]);
 for(const route of ['?town=1','?files=1#sync','?app=codex&workspaceSession=explicit']){
  await manager.browse(cloudEntry+route);assert.equal(navigations.at(-1),cloudEntry+route);
 }
});
const normalURL='https://hub.example/computers/11111111-1111-4111-8111-111111111111/';
const previewURL='https://hub.example:8445/';
const sessionQuery='?app=codex&workspaceSession=22222222-2222-4222-8222-222222222222';
test('matches only the exact workbench entrance, excluding embedded tools and standalone messages',()=>{
 assert.equal(workspaceEntryURL(normalURL.slice(0,-1)+sessionQuery,normalURL),true);
 for(const value of ['invalid',previewURL.replace('https:','http:'),previewURL.replace('https:','ftp:'),
  previewURL.replace('hub.example','user:pass@hub.example'),previewURL+'?townPage=messages',
  previewURL+'?officeSession=test',previewURL+'?collaborationFrame=1',previewURL+'?wordProjection=1']){
  assert.equal(workspaceEntryURL(value,previewURL),false,value);
 }
});
async function connectedWorkspace(preview=false){
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,session:{},controlSession:{fetch:async()=>Response.json({csrfToken:'ok'})}}),
  {websiteURL:value=>value,openWebsite:(url,options)=>browser.open(url,options)});
 const browser=new HostBrowserController({tabs:f.tabs});
 f.remote.target={id:f.remote.id,url:normalURL,accountId:'owner'};
 f.remote.developmentTarget={...f.remote.target,url:previewURL,development:true};
 await f.manager.select(f.remote.id,{connection:true,projects:true});
 if(preview)await f.manager.setDevelopmentMode(true);
 const current=f.tabs.current();
 current.view={webContents:{isDestroyed:()=>false,loadURL:async url=>{current.url=url;}}};
 return {...f,current};
}
for(const [preview,expected,other] of [[false,normalURL,previewURL],[true,previewURL,normalURL]]){
 test('opening the other entrance keeps the selected '+(preview?'development':'normal')+' workspace and session',async()=>{
  const {manager,tabs,current}=await connectedWorkspace(preview);
  const count=tabs.items.length;
  await manager.browse(other+sessionQuery,{newTab:true});
  assert.equal(tabs.current().workspace,true);
  assert.equal(tabs.current(),current);
  assert.equal(tabs.items.length,count);
  assert.equal(manager.developmentMode,preview);
  assert.equal(current.url,expected+sessionQuery);
  await manager.browse(other);
  assert.equal(current.url,expected+sessionQuery);
 });
}
test('routes the town but never sends another origin’s private parameters to the workspace',async()=>{
 const {manager,tabs,current}=await connectedWorkspace(true);
 await manager.browse(normalURL+'?home=1&town=1&token=private#access_token=private');
 assert.equal(tabs.current(),current);
 assert.equal(current.url,previewURL+'?home=1&town=1');
});
test('leaves unrelated hosts, non-entry paths and standalone pages outside the workspace',async()=>{
 const {manager,tabs,current,remote}=await connectedWorkspace();
 for(const other of ['https://hub.example:8446/','https://hub.example/computers/other/','https://other.example:8445/',previewURL+'api/files',previewURL+'?hostBrowser=1',normalURL+'?butlerToolWindow=example']){
  await manager.browse(other,{newTab:true});
  assert.notEqual(tabs.current(),current,other);
  assert.equal(tabs.current().url,other);
  assert.equal(current.url,normalURL);
 }
 const original=remote.developmentTarget;
 for(const mismatch of [{url:'https://other.example:8445/'},{accountId:'different-owner'},{id:'different-device'}]){
  remote.developmentTarget={...original,...mismatch};
  await manager.browse(remote.developmentTarget.url+sessionQuery,{newTab:true});
  assert.notEqual(tabs.current(),current);
  assert.equal(current.url,normalURL);
 }
});
test('unconfigured or removed remembered connections open the picker without selecting another host',async()=>{
 const f=fixture(async()=>{throw Error('must not connect');});await f.manager.switchWorkspace('connected');assert.equal(f.manager.devicesOpen,true);assert.equal(f.catalog.selectedId,'local');
 f.manager.devicesOpen=false;f.manager.connectionDeviceId=f.remote.id;f.remote.available=false;
 await f.manager.switchWorkspace('connected');assert.equal(f.manager.devicesOpen,true);assert.equal(f.catalog.selectedId,'local');
 f.remote.available=true;f.catalog.brainId=f.remote.id;f.manager.connectionDeviceId='https://removed.example/';await f.manager.switchWorkspace('connected');assert.equal(f.catalog.selectedId,'local');assert.equal(f.manager.snapshot().connectionDevice.available,false);
 await assert.rejects(f.manager.switchWorkspace('invalid'),/入口/);
 f.manager.resetEnvironments();assert.equal(f.manager.connectionDeviceId,null);
});
test('context initialization failure keeps the requested target unavailable without exposing the previous host',async()=>{
 let online=false;
 const f=fixture(async target=>{if(!online)throw Error('context unavailable');return {target,mode:'connected',id:targetPartition(target),controlSession:{fetch:async()=>Response.json({csrfToken:'ok'})}};});
 await assert.rejects(f.manager.select(f.remote.id),/context unavailable/);
 assert.equal(f.catalog.selectedId,f.remote.id);assert.equal(f.manager.status,'offline');assert.equal(f.tabs.hidden,true);assert.equal(f.tabs.active,null);
 online=true;await f.manager.select(f.catalog.selectedId,{connection:!f.manager.localWorkspace,recheck:true});
 assert.equal(f.manager.status,'ready');assert.equal(f.tabs.current().deviceId,f.remote.id);assert.equal(f.tabs.hidden,false);
});
test('local selection always uses its own backend and network without a second cloud project',async()=>{
 const context={mode:'connected',route:'cloud',controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})},async changeRoute(value){this.route=value;}};
 const f=fixture(async target=>Object.assign(context,{id:targetPartition(target),target}));
 f.catalog.get('local').target={id:'https://self.example/',url:'https://self.example/'};
 await f.manager.select('local');const original=f.tabs.current();original.draft='keep me';
 await assert.rejects(f.manager.changeConsoleRoute('cloud'),/本机/);
 await assert.rejects(f.manager.changeBrowserRoute('direct'),/本机/);
 // A cached route from an older UI must not restore cloud routing for this computer.
 f.manager.consoleContexts.set('local',context);f.manager.contexts.set('local',context);
 await f.manager.select('local',{projects:true});
 assert.equal(f.tabs.current(),original);assert.equal(original.draft,'keep me');
 assert.equal(f.manager.consoleContext,f.manager.localContext);assert.equal(f.manager.context,f.manager.localContext);
 assert.equal(f.tabs.items.filter(t=>t.workspace).length,1);
});
test('selecting this computer through the octopus uses its authenticated connection while local home keeps its draft',async()=>{
 const context={mode:'connected',route:'cloud',controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})},async changeRoute(value){this.route=value;}};
 const f=fixture(async target=>Object.assign(context,{id:targetPartition(target),target}));
 f.catalog.get('local').target={id:'https://self.example/',url:'https://self.example/'};
 await f.manager.select('local');const local=f.tabs.current();local.draft='local draft';
 await f.manager.select('local',{connection:true,projects:true});
 assert.equal(f.tabs.current().gateway,true);assert.equal(f.manager.consoleContext,context);assert.equal(f.manager.context,context);
 await assert.rejects(f.manager.changeConsoleRoute('local'),/顶部.*本机/);
 await assert.rejects(f.manager.changeBrowserRoute('local'),/顶部.*本机/);
 await f.manager.changeConsoleRoute('direct');await f.manager.changeBrowserRoute('cloud');
 assert.equal(f.manager.consoleContext,context);assert.equal(f.manager.context,context);
 await f.manager.select('local',{projects:true});assert.equal(f.tabs.current(),local);assert.equal(local.draft,'local draft');
 assert.equal(f.manager.context,f.manager.localContext);
});
test('same-computer entrances keep website contexts separate when following tabs or returning to either workbench',async()=>{
 const connected={mode:'connected',route:'cloud',controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}};
 const f=fixture(async target=>Object.assign(connected,{id:targetPartition(target),target}));
 f.catalog.get('local').target={id:'https://self.example/',url:'https://self.example/'};
 await f.manager.select('local');
 const localPage=f.tabs.add('https://local-site.example/',{deviceId:'local',context:f.manager.localContext});f.manager.follow(localPage);
 await f.manager.select('local',{projects:true,connection:true});
 const remotePage=f.tabs.add('https://connected-site.example/',{deviceId:'local',context:connected});f.manager.follow(remotePage);
 await f.manager.select('local',{projects:true});
 assert.equal(f.manager.context,f.manager.localContext);
 assert.equal(f.manager.contexts.get('local'),connected,'local selection must retain the connected website mapping');
 assert.equal(f.manager.snapshot().browserContextId,'local');
 f.tabs.active=remotePage.id;f.manager.display();assert.equal(f.tabs.hidden,true,'a stale same-device tab must not appear in the other entrance');
 f.manager.follow(remotePage);assert.equal(f.manager.workspaceSide,'connected');assert.equal(f.manager.context,connected);
 f.manager.follow(localPage);assert.equal(f.manager.workspaceSide,'local');assert.equal(f.manager.context,f.manager.localContext);
 assert.equal(f.manager.contexts.get('local'),connected);
 assert.equal(f.manager.websiteContextFor('local',connected),connected,'a background console must keep its source connection');
 assert.equal(f.manager.websiteContextFor('local',f.manager.localContext),f.manager.localContext);
});
test('a background connected console never borrows a pending local or foreign website mapping',async()=>{
 let finish;const paused=new Promise(resolve=>finish=resolve);
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}),{onConnectionChange:()=>paused});
 f.catalog.get('local').target={id:'https://self.example/',url:'https://self.example/',accountId:'owner'};
 const selecting=f.manager.select('local',{connection:true});
 await f.manager.changeConsoleRoute('cloud');const source=f.tabs.current().context;
 await f.manager.switchWorkspace('local');
 assert.equal(f.manager.websiteContextFor('local',source),source,'a pending connected selection cannot fall back to the local website session');
 const foreign={...source,id:'other-account',target:{...source.target,accountId:'other'}};f.manager.contexts.set('local',foreign);
 assert.equal(f.manager.websiteContextFor('local',source),source,'the source account owns its popup');
 finish();await selecting;
});
test('remote devices cannot use local routing and unjoined local devices cannot borrow another target',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}));
 await f.manager.select(f.remote.id);
 await assert.rejects(f.manager.changeConsoleRoute('local'),/本机/);
 await assert.rejects(f.manager.changeBrowserRoute('local'),/本机/);
 await f.manager.select('local');
 await assert.rejects(f.manager.changeConsoleRoute('cloud'),/本机/);
 assert.equal(f.manager.consoleContext,f.manager.localContext);
});
test('following a remote project tab does not overwrite its website connection choice',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}));
 await f.manager.select(f.remote.id);const tab=f.tabs.current(),consoleContext=f.manager.consoleContext;
 const websiteContext={id:'website',mode:'connected',route:'direct'};f.manager.contexts.set(f.remote.id,websiteContext);
 f.manager.follow(tab);assert.equal(f.manager.context,websiteContext);assert.equal(f.manager.consoleContext,consoleContext);
});
test('console and website route selections can finish concurrently without cancelling each other',async()=>{
 const waiting=[],commands=[];let defer=false;
 const ready=()=>({ok:true,json:async()=>({csrfToken:'fixture'})});
 const context={mode:'connected',route:'cloud',controlSession:{fetch:()=>defer?new Promise(resolve=>waiting.push(()=>resolve(ready()))):Promise.resolve(ready())},async changeRoute(value){this.route=value;}};
 const f=fixture(async target=>Object.assign(context,{id:targetPartition(target),target}));f.manager.onConsoleRoute=(_tab,value)=>commands.push(value);
 await f.manager.select(f.remote.id);defer=true;
 const a=f.manager.changeConsoleRoute('cloud'),b=f.manager.changeBrowserRoute('direct');
 for(let i=0;i<8;i++)await Promise.resolve();assert.equal(waiting.length,2);waiting.forEach(done=>done());await Promise.all([a,b]);
 assert.equal(f.manager.consoleContext,context);assert.equal(f.manager.context.route,'direct');assert.deepEqual(commands,['cloud']);
});
test('revocation during bootstrap cannot publish ready from a stale response',async()=>{
 let finish,started;const entered=new Promise(r=>started=r);
 const f=fixture(async target=>({id:targetPartition(target),target,controlSession:{fetch:()=>{started();return new Promise(r=>finish=r);}}}));
 const selecting=f.manager.select(f.remote.id);await entered;f.remote.available=false;
 finish({ok:true,status:200,json:async()=>({csrfToken:'fixture'})});await selecting;
 assert.equal(f.manager.status,'removed');
});
test('an unpaired remote computer cannot use local website permissions',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({status:401,ok:false})}}));
 await f.manager.select(f.remote.id);
 await assert.rejects(f.manager.browsingContext(),/配对/);
 assert.equal(f.manager.status,'pairing');
});
test('development mode belongs to each selected host and restores independent console drafts',async()=>{
 const contexts=new Map(),f=fixture(async target=>{const key=targetPartition(target);if(!contexts.has(key))contexts.set(key,{id:key,mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}});return contexts.get(key);});
 const local=f.catalog.get('local');local.target={id:'https://device.example/computers/self/',url:'https://device.example/computers/self/'};
 local.developmentTarget={...local.target,url:'https://device.example:8445/',development:true};
 f.remote.developmentTarget={...f.remote.target,url:'https://device.example:8446/',development:true};
 await f.manager.select(f.remote.id);const ordinary=f.tabs.current();ordinary.draft='normal draft';
 await f.manager.setDevelopmentMode(true);const development=f.tabs.current();development.draft='dev draft';
 assert.equal(development.context.target.url,'https://device.example:8446/');assert.notEqual(ordinary,development);
 await f.manager.select('local',{connection:true});assert.equal(f.manager.consoleContext.target.url,'https://device.example/computers/self/');assert.equal(f.manager.developmentMode,false);
 await f.manager.setDevelopmentMode(true);assert.equal(f.manager.consoleContext.target.url,'https://device.example:8445/');
 await f.manager.select(f.remote.id);assert.equal(f.tabs.current(),development);assert.equal(development.draft,'dev draft');
 await f.manager.setDevelopmentMode(false);assert.equal(f.tabs.current(),ordinary);assert.equal(ordinary.draft,'normal draft');
 assert.equal(development.context.outdated,undefined);
 await f.manager.setDevelopmentMode(true);f.manager.follow(ordinary);assert.equal(f.manager.developmentMode,false);
 f.manager.resetEnvironments();assert.equal(f.manager.developmentMode,false);assert.equal(f.manager.contexts.has(f.remote.id),false);
});
test('an old host without a development entrance cannot fall back to another host or flip the mode',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}));
 await f.manager.select(f.remote.id);const original=f.tabs.current();
 await assert.rejects(f.manager.setDevelopmentMode(true),/开发入口/);assert.equal(f.manager.developmentMode,false);assert.equal(f.tabs.current(),original);
});

test('a disabled preview keeps its project unloaded and offers recovery on the same ordinary host',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>target.development?{ok:false,status:409,json:async()=>({error:'开发者预览已关闭。'})}:{ok:true,json:async()=>({csrfToken:'fixture'})}}}));
 f.remote.developmentTarget={...f.remote.target,url:'https://device.example:8446/',development:true};
 await f.manager.select(f.remote.id);const ordinary=f.tabs.current();ordinary.draft='unsent text';
 await f.manager.setDevelopmentMode(true);
 assert.equal(f.manager.status,'preview-disabled');assert.equal(f.manager.devicesOpen,true);
 assert.equal(f.tabs.items.some(t=>t.context?.target?.development),false);assert.equal(f.tabs.hidden,true);
 assert.equal(f.catalog.selectedId,f.remote.id);
 f.manager.devicesOpen=false;await f.manager.changeConsoleRoute('cloud');
 assert.equal(f.manager.devicesOpen,true);assert.equal(f.tabs.items.some(t=>t.context?.target?.development),false);
 await f.manager.setDevelopmentMode(false);
 assert.equal(f.manager.status,'ready');assert.equal(f.tabs.current(),ordinary);assert.equal(ordinary.draft,'unsent text');
});

test('a legacy global preference migrates to the current device without enabling another device',async()=>{
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})}}),{developmentMode:true});
 const local=f.catalog.get('local');local.target={id:'https://self.example/',url:'https://self.example/'};local.developmentTarget={...local.target,url:'https://self.example:8445/',development:true};
 f.remote.developmentTarget={...f.remote.target,url:'https://device.example:8446/',development:true};
 await f.manager.select(f.remote.id);assert.equal(f.manager.consoleContext.target.url,'https://device.example/');assert.equal(f.manager.developmentMode,false);
 await f.manager.select('local',{connection:true});assert.equal(f.manager.consoleContext.target.url,'https://self.example:8445/');
 await f.manager.select('local',{projects:true});assert.equal(f.manager.localWorkspace,true);assert.equal(f.manager.context,f.manager.localContext);
});

test('a new local homepage stays usable even when target readiness cannot be checked',async()=>{
 const f=fixture(async()=>{throw Error('offline');},{websiteURL:value=>value});await f.manager.select('local');f.manager.readiness=async()=>{throw Error('must not block local homepage');};
 await f.manager.browse('cloustra://newtab/',{newTab:true});assert.equal(f.tabs.current().url,'cloustra://newtab/');assert.equal(f.tabs.current().deviceId,'local');
});

test('initializes the remembered host carrier from the local workbench without opening a website',async()=>{
 let activations=0;
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,warmup({check}){assert.equal(check,false);activations++;}}));
 f.manager.connectionDeviceId=f.remote.id;
 await f.manager.select('local',{projects:true});
 const project=f.tabs.current();
 await f.manager.connectRememberedBrowser();
 assert.equal(activations,1);
 assert.equal(f.tabs.current(),project);
 assert.equal(f.manager.localWorkspace,true);
 f.remote.available=false;
 await f.manager.connectRememberedBrowser();
 assert.equal(activations,1);
});
test('selecting a connected project initializes its carrier before any website navigation',async()=>{
 let activations=0;
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,controlSession:{fetch:async()=>({ok:true,json:async()=>({csrfToken:'fixture'})})},warmup({check}){assert.equal(check,false);activations++;}}));
 await f.manager.select(f.remote.id,{connection:true,projects:true});
 assert.equal(activations,1);
 assert.equal(f.tabs.items.filter(t=>t.context?.mode==='connected'&&!t.workspace).length,0);
});

test('an authenticated live website carrier avoids a second bootstrap before navigation',async()=>{
 let probes=0;
 const f=fixture(async target=>({id:targetPartition(target),mode:'connected',target,carrierReady:true,controlSession:{fetch:async()=>{probes++;return {ok:true,json:async()=>({csrfToken:'fixture'})};}}}));
 await f.manager.select(f.remote.id,{connection:true,projects:true});
 assert.equal(probes,1);
 await f.manager.browsingContext();
 assert.equal(probes,1);
 f.manager.context.carrierReady=false;
 await f.manager.browsingContext();
 assert.equal(probes,2);
 f.remote.available=false;
 await assert.rejects(f.manager.browsingContext());
});

test('returning to an authenticated remote workspace reuses its live connection without another bootstrap',async()=>{
 let probes=0;
 const {manager,tabs,remote}=fixture(async target=>({id:targetPartition(target),mode:'connected',target,route:'cloud',carrierReady:true,
  controlSession:{fetch:async()=>{probes++;return Response.json({csrfToken:'ok'});}}}));
 remote.status='online';
 await manager.switchWorkspace('connected',remote.id);
 const project=tabs.current(),context=project.context;
 project.view={webContents:{isDestroyed:()=>false}};
 project.documentCommitted=true;
 await manager.switchWorkspace('local');
 await manager.switchWorkspace('connected',remote.id);
 assert.equal(tabs.current(),project);
 assert.equal(manager.snapshot().workspaceStatus,'ready');
 await manager.switchWorkspace('local');
 tabs.select(project.id);manager.follow(project);
 assert.equal(manager.snapshot().workspaceStatus,'ready');
 assert.equal(probes,1);
 context.carrierReady=false;
 assert.equal(manager.snapshot().workspaceStatus,'unknown','directory presence alone cannot confirm a channel');
 remote.status='offline';
 assert.equal(manager.snapshot().workspaceStatus,'offline');
 remote.status='online';context.carrierReady=true;
 assert.equal(manager.snapshot().workspaceStatus,'ready','a later carrier update must reach the picker');
 project.loadFailed=true;
 assert.equal(manager.snapshot().workspaceStatus,'offline');
 project.loadFailed=false;context.outdated=true;
 assert.equal(manager.snapshot().workspaceStatus,'removed');
 assert.equal(probes,1);
});
test('a cached direct console uses its own route, not a healthy website on another route',async()=>{
 const {manager,tabs,remote}=fixture(async target=>({id:targetPartition(target),mode:'connected',target,route:'cloud',carrierReady:true,
  controlSession:{fetch:async()=>Response.json({csrfToken:'ok'})}}));
 remote.status='online';
 await manager.switchWorkspace('connected',remote.id);
 const project=tabs.current();
 project.view={webContents:{isDestroyed:()=>false}};
 project.documentCommitted=true;
 project.consoleState={preference:'direct',state:'ready'};
 await manager.switchWorkspace('local');
 await manager.switchWorkspace('connected',remote.id);
 assert.equal(manager.snapshot().workspaceStatus,'ready');
 project.consoleState.state='connecting';
 assert.equal(manager.snapshot().workspaceStatus,'unknown');
 project.consoleState.state='disconnected';
 assert.equal(manager.snapshot().workspaceStatus,'offline');
});
