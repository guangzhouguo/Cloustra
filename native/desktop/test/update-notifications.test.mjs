import {test} from 'node:test';
import {EventEmitter} from 'node:events';
import {runInNewContext} from 'node:vm';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createDesktopUpdates} from '../updates/notifications.mjs';
import {desktopMenuActions,updateMenuItems,workbenchAbout} from '../updates/menu.mjs';

const bytes=Buffer.from('test update');
async function fixture(t,platform='darwin'){
 const root=await mkdtemp(join(tmpdir(),'cloustra-reminder-'));
 const host={homeURL:'http://127.0.0.1:4327/',channel:'development',root};
 const installed={version:'1.2.9',buildId:'development-current',platform,arch:'arm64'};
 const status={...installed,owned:true,projectRoot:root,channel:host.channel,quarantined:false,csrfToken:'fixture-only'};
 const update={version:'1.2.10',buildId:'development-next',channel:'development',platform,arch:installed.arch,fromBuildId:installed.buildId,
  name:'desktop.cloustra-update',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 const metadata={version:update.version,buildId:update.buildId,channel:update.channel,compatibility:platform==='linux'?{platform,arch:'arm64'}:{}};
 const calls=[],dialogs=[],progress=[];
 const window=Object.assign(new EventEmitter(),{isDestroyed:()=>false,isFocused:()=>true,isVisible:()=>true,setProgressBar:value=>progress.push(value)});
 const state={update,metadata,status,host,installed,calls,dialogs,progress,window,answer:1,body:bytes,busy:false,language:'zh-CN',stage:join(root,'staged')};
 const dialog={async showMessageBox(_window,value){dialogs.push(value);state.onDialog?.(value);return {response:state.answer};}};
 const manager={
  createUpdateActions:()=>({install:(_window,path)=>calls.push('manual:'+path)}),
  async prepareUpdate({packagePath}){
   calls.push('prepare');
   state.temp=dirname(packagePath);
   state.mode=(await stat(packagePath)).mode&0o777;
   state.payload=await readFile(packagePath);
   await state.hold?.();
   await mkdir(state.stage);
   return {config:{transactionDir:state.stage},manifest:{metadata},packageBytes:state.payload.length};
  },
  async launchPreparedUpdate(){calls.push('launch');}
 };
 async function request(url,init){
  const {pathname,origin}=new URL(url);
  assert.equal(origin,'http://127.0.0.1:4327');
  assert.equal(init.redirect,'error');
  assert.ok(init.signal);
  if(pathname==='/api/desktop-updates/status'){
   calls.push('status');
   return Response.json(status);
  }
  assert.equal(init.method,'POST');
  const headers=new Headers(init.headers);
  assert.equal(headers.get('Origin'),origin);
  assert.equal(headers.get('X-Butler-Token'),status.csrfToken);
  assert.equal(headers.get('Content-Type'),'application/json');
  const body=JSON.parse(init.body);
  if(pathname==='/api/desktop-updates/drain'){
   assert.deepEqual(body,{});
   calls.push('drain');
   return Response.json({busy:state.busy});
  }
  assert.equal(pathname,'/api/desktop-updates/module');
  if(body.expected){
   assert.deepEqual(body,{expected:update});
   calls.push('download');
   return new Response(state.body,{headers:{'content-type':'application/octet-stream'}});
  }
  assert.deepEqual(body,{});
  calls.push('check');
  if(state.failure)return new Response('private upstream detail',{status:state.failure});
  if(state.unregistered)return new Response(null,{status:409});
  return Response.json({update:state.update});
 }
 state.create=()=>createDesktopUpdates({host,root,installed,profile:root,dialog,blocked:()=>state.dirty,language:()=>state.language,quit:()=>calls.push('quit')},
  manager,{request,platform,arch:'arm64'});
 state.actions=state.create();
 t.after(async()=>{await state.actions.close();await rm(root,{recursive:true,force:true});});
 return state;
}

for(const platform of ['darwin','linux'])test(platform+' reminds once across restarts, respects Later and installs exactly the confirmed build',async t=>{
 const f=await fixture(t,platform);
 f.update.name='desktop_1.2.10-Mac.cloustra-update';
 await f.actions.check(f.window,true);
 assert.deepEqual(f.calls,['status','check']);
 assert.deepEqual(f.dialogs[0].buttons,['更新并重启','稍后']);
 assert.match(f.dialogs[0].message,/1\.2\.10/);
 f.actions.close();
 f.actions=f.create();
 await f.actions.check(f.window,true);
 assert.equal(f.dialogs.length,1);
 f.answer=0;f.language='en';
 await f.actions.check(f.window);
 assert.equal(f.dialogs.length,2);
 assert.deepEqual(f.dialogs[1].buttons,['Update and restart','Later']);
 assert.deepEqual(f.calls.filter(c=>c!=='status'),['check','check','check','download','prepare','drain','launch','quit']);
 assert.deepEqual(f.payload,bytes);
 assert.equal(f.mode,0o600);
 await assert.rejects(stat(f.temp),{code:'ENOENT'});
 assert.ok((await stat(f.stage)).isDirectory());
});

test('checks later at startup and at most every 12 hours, never per page or after close',async t=>{
 const f=await fixture(t);
 f.update=null;
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 f.actions.start(f.window);
 f.actions.start(f.window);
 assert.deepEqual(f.calls,[]);
 t.mock.timers.tick(60000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.calls,['status','check']);
 t.mock.timers.tick(11*3600000);
 assert.deepEqual(f.calls,['status','check']);
 t.mock.timers.tick(3600000);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.calls,['status','check','status','check']);
 assert.deepEqual(f.dialogs,[]);
 f.actions.close();
 t.mock.timers.tick(24*3600000);
 assert.equal(f.calls.length,4);
});

test('returning after an hour discovers a release once, without polling on every focus or after close',async t=>{
 const f=await fixture(t),release=f.update;
 f.update=null;
 t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 f.actions.start(f.window);
 f.window.emit('focus');
 assert.deepEqual(f.calls,[]);
 t.mock.timers.tick(20000);
 await settle();
 f.update=release;
 t.mock.timers.tick(3599999);
 f.window.emit('focus');
 assert.deepEqual(f.calls,['status','check']);
 const notice=Promise.withResolvers();
 f.onDialog=notice.resolve;
 t.mock.timers.tick(1);
 f.window.emit('focus');
 f.window.emit('focus');
 const shown=await notice.promise;
 assert.deepEqual(f.calls,['status','check','status','check']);
 assert.deepEqual(shown.buttons,['更新并重启','稍后']);
 await f.actions.close();
 assert.equal(f.window.listenerCount('focus'),0);
});

test('untrusted destinations and foreign local backends receive no module request',async t=>{
 const f=await fixture(t);
 for(const homeURL of ['https://example.org/','http://127.0.0.1.example.org/','http://user:pass@127.0.0.1/','http://127.0.0.1/other']){
  f.host.homeURL=homeURL;
  await f.actions.check(f.window,true);
 }
 assert.deepEqual(f.calls,[]);
 f.host.homeURL='http://127.0.0.1:4327/';
 for(const bad of [{owned:false},{channel:'stable'},{projectRoot:'/other'},{buildId:'development-other'},{version:'1.3.0'},{quarantined:true},{csrfToken:''}]){
  const saved={...f.status};
  Object.assign(f.status,bad);
  await f.actions.check(f.window,true);
  Object.assign(f.status,saved);
 }
 assert.ok(f.calls.every(call=>call==='status'));
 assert.deepEqual(f.dialogs,[]);
});

test('rejects incompatible, unsafe or non-upgrade offers before prompting',async t=>{
 const f=await fixture(t);
 const original=f.update;
 for(const bad of [{version:'1.2.9'},{version:'1.2.8'},{version:'dev'},{buildId:'development-current'},{fromBuildId:'development-other'},
  {channel:'stable'},{platform:'linux'},{arch:'x64'},{name:'../other.cloustra-update'},{name:'_bad.cloustra-update'},{size:0},{size:64*1024*1024+1},{sha256:'invalid'},{token:'private'}]){
  f.update={...original,...bad};
  await f.actions.check(f.window,true);
 }
 assert.deepEqual(f.dialogs,[]);
 assert.ok(!f.calls.includes('download'));
});

test('truncated, oversized and corrupt packages never reach the installer',async t=>{
 const f=await fixture(t);
 f.answer=0;
 for(const body of [bytes.subarray(1),Buffer.concat([bytes,bytes]),Buffer.alloc(bytes.length)]){
  f.body=body;
  await f.actions.check(f.window);
  assert.equal(f.dialogs.at(-1).type,'error');
 }
 assert.equal(f.calls.filter(c=>c==='download').length,3);
 assert.ok(!f.calls.includes('prepare'));
 assert.ok(!JSON.stringify(f.dialogs).includes(f.status.csrfToken));
});

test('a different signed target or pending work leaves the app open and removes staging',async t=>{
 const f=await fixture(t);
 f.answer=0;
 for(const bad of [{version:'1.2.11'},{buildId:'development-other'},{fromBuildId:'development-other'},{channel:'stable'},{compatibility:{arch:'x64'}},{platform:'linux'},{}]){
  const saved={...f.metadata};
  Object.assign(f.metadata,bad);
  f.busy=!Object.keys(bad).length;
  await f.actions.check(f.window);
  assert.equal(f.dialogs.at(-1).type,'error');
  await assert.rejects(stat(f.stage),{code:'ENOENT'});
  await assert.rejects(stat(f.temp),{code:'ENOENT'});
  for(const key of Object.keys(bad))delete f.metadata[key];
  Object.assign(f.metadata,saved);
 }
 assert.ok(f.calls.includes('drain'));
 assert.ok(!f.calls.includes('launch')&&!f.calls.includes('quit'));
});

test('the single update menu checks in both languages and keeps signed file opening independent',async t=>{
 const f=await fixture(t);
 f.update=null;
 for(const language of ['zh-CN','en']){
  f.language=language;
  const items=updateMenuItems(f.actions,f.window,(zh,en)=>language==='en'?en:zh);
  assert.deepEqual(items.map(item=>item.label),[language==='en'?'Check for updates…':'检查更新…']);
  await items[0].click();
  assert.equal(f.dialogs.at(-1).type,'info');
 }
 assert.deepEqual(f.calls,['status','check','status','check']);
 await f.actions.install(f.window,'manual.cloustra-update');
 assert.equal(f.calls.at(-1),'manual:manual.cloustra-update');
});

function aboutFixture(f,updates=f.actions,version=f.installed.version){
 const sender={mainFrame:{url:f.host.homeURL+'?app=codex#home'},isFocused:()=>true};
 const homeTab={home:true,workspace:true,context:{mode:'local'},view:{webContents:sender,getVisible:()=>true}};
 const tabs={current:()=>homeTab,hidden:false};
 const actions=desktopMenuActions({host:f.host,window:f.window,updates,fileAccess:f.fileAccess,platform:f.platform,
  language:()=>f.language,onError:error=>f.calls.push(error.message)});
 const handle=workbenchAbout({host:f.host,window:f.window,tabs,homeTab,actions,version});
 return {actions,handle,event:{sender,senderFrame:sender.mainFrame},homeTab,tabs};
}

test('the stable menu and local About use one online check and the installed desktop version',async()=>{
 const window={isDestroyed:()=>false,isFocused:()=>true},calls=[],host={channel:'stable',homeURL:'http://127.0.0.1:4317/'};
 const actions={check:async parent=>{calls.push(parent);},install:()=>assert.fail('manual package picker')};
 const installed={version:'1.2.42'};
 const {handle,event,actions:menu}=aboutFixture({window,actions,host,installed});
 assert.deepEqual(await handle(event,'info'),{version:installed.version,channel:'stable',canCheck:true,canOpenFullDiskAccess:false,canQuitAndStop:false});
 assert.equal(calls.length,0);
 for(const language of ['zh-CN','en']){
  const items=menu.items((zh,en)=>language==='en'?en:zh);
  assert.deepEqual(items.map(item=>item.label),[language==='en'?'Check for updates…':'检查更新…']);
  await items[0].click();
  assert.equal(await handle(event,'check'),true);
 }
 assert.equal(calls.length,4);
 assert.ok(calls.every(parent=>parent===window));
});

async function aboutPreload(f,{handle,event}){
 const preload=await readFile(new URL('../workbench-preload.cjs',import.meta.url),'utf8');
 const userActivation={isActive:false},calls=[];
 let onClick;
 function bridge(url=f.host.homeURL,isMainFrame=true){
  const api={};
  const ipcRenderer=Object.assign(new EventEmitter(),{invoke:async(channel,...args)=>{
   calls.push([channel,...args]);return handle(event,...args);
  }});
  const electron={ipcRenderer,contextBridge:{exposeInMainWorld:(name,value)=>{api[name]=value;}}};
  runInNewContext(preload,{location:new URL(url),process:{isMainFrame,argv:['--cloustra-workbench-origin='+new URL(f.host.homeURL).origin]},
   window:{addEventListener(type,handler,capture){if(type==='click'&&capture)onClick=handler;}},
   require:()=>electron,navigator:{userActivation}});
  return api.cloustraAbout;
 }
 function click(action,isTrusted=true){
  const target={closest:()=>({dataset:{cloustraAction:action}})};
  const input={target,isTrusted,eventPhase:1,detail:0};
  onClick(input);input.eventPhase=3;return input;
 }
 return {bridge,click,calls,userActivation};
}

test('About exposes the running version without checking, then runs the native manual check on a click',async t=>{
 const f=await fixture(t),a=aboutFixture(f);
 const {bridge,calls,userActivation}=await aboutPreload(f,a);
 assert.equal(bridge(f.host.homeURL,false),undefined);
 assert.equal(bridge(f.host.homeURL+'files/document.html'),undefined);
 assert.equal(bridge('https://remote.example/'),undefined);
 const about=bridge(a.event.senderFrame.url);
 assert.deepEqual(await about.info(),{version:'1.2.9',channel:'development',canCheck:true,canOpenFullDiskAccess:false,canQuitAndStop:false});
 assert.equal(await about.check(),false);
 assert.deepEqual(calls,[['workbench:about','info']]);
 assert.deepEqual(f.calls,[]);
 userActivation.isActive=true;
 for(const language of ['zh-CN','en']){
  f.language=language;
  const check=about.check('ignored');
  assert.equal(await about.check(),false);
  assert.equal(await check,true);
  assert.deepEqual(f.dialogs.at(-1).buttons,language==='en'?['Update and restart','Later']:['更新并重启','稍后']);
 }
 for(const call of calls.slice(1))assert.deepEqual(call,['workbench:about','check']);
 assert.deepEqual(f.calls,['status','check','status','check']);
});

test('About rejects foreign frames, remote or inactive workspaces, and never substitutes offline installation',async t=>{
 const f=await fixture(t);
 f.platform='darwin';
 f.host.stop=async()=>f.calls.push('stop');
 f.fileAccess={open:async()=>f.calls.push('settings')};
 const rejected=async a=>{
  for(const action of ['check','openFullDiskAccess','quitAndStop'])assert.equal(await a.handle(a.event,action),false);
 };
 for(const change of [a=>{a.event.senderFrame={url:f.host.homeURL};},a=>{a.event.sender={...a.event.sender};},
  a=>{a.event.senderFrame.url='https://remote.example/';},a=>{a.event.senderFrame.url=f.host.homeURL+'files/example';},
  a=>{a.event.senderFrame.url=f.host.homeURL+'?officeSession=other';},a=>{a.event.senderFrame.url=f.host.homeURL+'?collaborationFrame=1';},
  a=>{a.homeTab.context.mode='connected';},a=>{a.homeTab.context.outdated=true;},a=>{a.homeTab.workspace=false;}]){
  const a=aboutFixture(f);change(a);
  assert.equal(await a.handle(a.event,'info'),null);
  await rejected(a);
 }
 for(const change of [a=>{a.tabs.hidden=true;},a=>{a.tabs.current=()=>null;},
  a=>{a.homeTab.view.getVisible=()=>false;},a=>{a.event.sender.isFocused=()=>false;}]){
  const a=aboutFixture(f);change(a);await rejected(a);
 }
 f.window.isFocused=()=>false;
 await rejected(aboutFixture(f));
 f.window.isFocused=()=>true;
 const unpackaged=aboutFixture(f,f.actions,null);
 assert.equal(await unpackaged.handle(unpackaged.event,'info'),null);
 await rejected(unpackaged);
 f.host.channel='stable';
 const {handle,event}=aboutFixture(f,{install:()=>assert.fail('offline install')});
 assert.deepEqual(await handle(event,'info'),{version:f.installed.version,channel:'stable',canCheck:false,canOpenFullDiskAccess:true,canQuitAndStop:true});
 assert.equal(await handle(event,'check'),false);
 assert.equal(await handle(event,'install'),false);
 assert.deepEqual(f.calls,[]);
});

test('About accepts each matching trusted click only during dispatch, including keyboard clicks',async t=>{
 const f=await fixture(t);
 f.platform='darwin';
 f.host.stop=async()=>f.calls.push('stop');
 f.window.close=()=>f.calls.push('close');
 f.fileAccess={open:async language=>f.calls.push(language)};
 const {bridge,calls,click,userActivation}=await aboutPreload(f,aboutFixture(f));
 const about=bridge();
 click('quitAndStop');assert.equal(await about.quitAndStop(),false);
 userActivation.isActive=true;
 click('quitAndStop',false);assert.equal(await about.quitAndStop(),false);
 click('openFullDiskAccess');assert.equal(await about.quitAndStop(),false);
 click('quitAndStop').eventPhase=0;
 assert.equal(await about.quitAndStop(),false);
 assert.deepEqual(calls,[]);
 click('openFullDiskAccess');
 assert.equal(await about.openFullDiskAccess('ignored'),true);
 assert.equal(await about.openFullDiskAccess(),false);
 click('quitAndStop');
 assert.equal(await about.quitAndStop('ignored'),true);
 assert.deepEqual(calls,[['workbench:about','openFullDiskAccess'],['workbench:about','quitAndStop']]);
 assert.deepEqual(f.calls,['zh-CN','stop','close']);
});

for(const platform of ['darwin','linux','win32'])test(platform+' shares local menu actions with About, never closing before a successful stop',async t=>{
 const f=await fixture(t),mac=platform==='darwin';
 f.platform=platform;
 f.host.channel='stable';f.host.homeURL='http://127.0.0.1:4317/';
 const pending=Promise.withResolvers();
 f.host.stop=async()=>{f.calls.push('stop');await pending.promise;};
 f.window.close=()=>f.calls.push('close');
 f.fileAccess={open:async language=>f.calls.push(language)};
 const {actions,handle,event}=aboutFixture(f);
 assert.deepEqual(await handle(event,'info'),{version:f.installed.version,channel:'stable',canCheck:true,canOpenFullDiskAccess:mac,canQuitAndStop:true});
 const items=actions.items((zh,en)=>en);
 assert.deepEqual(items.map(i=>i.label),[...(mac?['Full Disk Access…']:[]),'Check for updates…','Quit and stop host']);
 assert.equal(await handle(event,'openFullDiskAccess'),mac);
 f.language='en';
 if(mac)await items[0].click();
 const stop=handle(event,'quitAndStop');
 assert.equal(await items.at(-1).click(),false);
 assert.equal(await handle(event,'quitAndStop'),false);
 assert.deepEqual(f.calls,mac?['zh-CN','en','stop']:['stop']);
 pending.reject(Error('stop failed'));
 assert.equal(await stop,false);
 assert.equal(f.calls.at(-1),'stop failed');
 assert.ok(!f.calls.includes('close'));
 f.host.stop=async()=>f.calls.push('retry');
 assert.equal(await items.at(-1).click(),true);
 assert.deepEqual(f.calls.slice(-2),['retry','close']);
});

test('the automatic notification installs directly with one confirmation and no package picker',async t=>{
 const f=await fixture(t);
 f.answer=0;
 await f.actions.check(f.window,true);
 assert.deepEqual(f.dialogs.map(dialog=>dialog.buttons),[['更新并重启','稍后']]);
 assert.deepEqual(f.calls,['status','check','status','download','prepare','status','drain','launch','quit']);
});

test('the prepared Windows updater keeps its tracked menu item and cancel action',async t=>{
 const calls=[],window={};
 const items=updateMenuItems({label:'Update and restart',install:w=>calls.push(['install',w]),cancel:w=>calls.push(['cancel',w])},window,(_,en)=>en);
 assert.equal(items[0].id,'cloustra-update');
 assert.deepEqual(items.map(i=>i.label),['Update and restart','Cancel pending update']);
 for(const item of items)await item.click();
 assert.deepEqual(calls,[['install',window],['cancel',window]]);
});

test('Linux keeps offline file installation in manual check results, never automatic checks',async t=>{
 const f=await fixture(t,'linux');
 f.update=null;
 await f.actions.check(f.window,true);
 assert.deepEqual(f.dialogs,[]);
 f.answer=0;
 await f.actions.check(f.window);
 assert.deepEqual(f.dialogs.at(-1).buttons,['好','从文件安装…']);
 assert.equal(f.calls.some(c=>c.startsWith('manual:')),false);
 f.answer=1;f.language='en';f.failure=503;
 await f.actions.check(f.window);
 assert.deepEqual(f.dialogs.at(-1).buttons,['OK','Install from file…']);
 assert.equal(f.calls.at(-1),'manual:undefined');
});

test('manual checks distinguish an old host, missing service and missing authorization without disclosing responses',async t=>{
 const f=await fixture(t);
 for(const [status,zh,en] of [[404,/本机后台/,/local service/],[501,/云端尚未提供/,/not available on this server/],[403,/更新授权/,/authorized/],[503,/更新服务暂时/,/temporarily unavailable/]]){
  f.failure=status;
  for(const language of ['zh-CN','en']){
   f.language=language;
   await f.actions.check(f.window);
   assert.match(f.dialogs.at(-1).message,language==='en'?en:zh);
  }
 }
 assert.doesNotMatch(JSON.stringify(f.dialogs),/private upstream detail/);
 assert.equal(f.calls.includes('download'),false);
});

test('manual selection remains available and a duplicate check cannot race installation',async t=>{
 const f=await fixture(t);
 await f.actions.install(f.window,'manual.cloustra-update');
 await Promise.all([f.actions.check(f.window),f.actions.check(f.window),f.actions.install(f.window,'busy')]);
 assert.deepEqual(f.calls,['manual:manual.cloustra-update','status','check']);
 assert.equal(f.dialogs.length,1);
});

test('keeps a background offer until focus without repeating a request and removes the listener on close',async t=>{
 const f=await fixture(t);
 f.window.isFocused=()=>false;
 await f.actions.check(f.window,true);
 assert.equal(f.dialogs.length,0);
 assert.equal(f.window.listenerCount('focus'),1);
 f.window.isFocused=()=>true;
 f.language='en';
 f.window.emit('focus');
 f.window.emit('focus');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.calls,['status','check']);
 assert.deepEqual(f.dialogs[0].buttons,['Update and restart','Later']);
 assert.equal(f.window.listenerCount('focus'),0);
 await f.actions.close();
 f.actions=f.create();
 await f.actions.check(f.window,true);
 assert.equal(f.dialogs.length,1);
 const other=await fixture(t);
 other.window.isFocused=()=>false;
 await other.actions.check(other.window,true);
 other.actions.close();
 assert.equal(other.window.listenerCount('focus'),0);
});

test('does not restart over edits made while downloading',async t=>{
 const f=await fixture(t);
 f.answer=0;f.hold=()=>{f.dirty=true;};
 await f.actions.check(f.window);
 assert.equal(f.dialogs.at(-1).type,'error');
 assert.ok(!f.calls.includes('launch')&&!f.calls.includes('quit'));
 await assert.rejects(stat(f.stage),{code:'ENOENT'});
});

test('closing during staging waits for private download and staging cleanup, without launching',async t=>{
 const f=await fixture(t);
 const started=Promise.withResolvers(),release=Promise.withResolvers();
 f.answer=0;
 f.hold=()=>{started.resolve();return release.promise;};
 const check=f.actions.check(f.window);
 await started.promise;
 const closed=f.actions.close();
 release.resolve();
 await closed;
 await assert.rejects(stat(f.stage),{code:'ENOENT'});
 await assert.rejects(stat(f.temp),{code:'ENOENT'});
 await check;
 assert.ok(!f.calls.includes('launch')&&!f.calls.includes('quit'));
});

test('a failed install does not generate repeated automatic prompts for the same version',async t=>{
 const f=await fixture(t);
 f.answer=0;f.dirty=true;
 await f.actions.check(f.window,true);
 assert.equal(f.dialogs.at(-1).type,'error');
 assert.ok(!f.calls.includes('download'));
 f.actions.close();
 f.actions=f.create();
 await f.actions.check(f.window,true);
 assert.equal(f.dialogs.length,2);
});

test('an inconsistent local runtime cannot request an offer',async t=>{
 const f=await fixture(t);
 for(const bad of [{channel:'stable'},{arch:'x64'},{platform:'linux'}]){
  const saved={...f.installed};
  Object.assign(f.installed,bad);
  await f.actions.check(f.window,true);
  for(const key of Object.keys(bad))delete f.installed[key];
  Object.assign(f.installed,saved);
 }
 assert.deepEqual(f.calls,[]);
});

test('gives an initially unavailable registration one quiet retry without repeated polling',async t=>{
 const f=await fixture(t);
 f.update=null;
 f.unregistered=true;
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const tick=async ms=>{t.mock.timers.tick(ms);await new Promise(resolve=>setImmediate(resolve));};
 f.actions.start(f.window);
 await tick(20000);
 assert.deepEqual(f.calls,['status','check']);
 await tick(5*60000);
 assert.deepEqual(f.calls,['status','check','status','check']);
 await tick(2*3600000);
 assert.equal(f.calls.length,4);
 assert.equal(f.dialogs.length,0);
 f.unregistered=false;
 await tick(10*3600000);
 assert.equal(f.calls.length,6);
 await tick(5*60000);
 assert.equal(f.calls.length,6);
});
