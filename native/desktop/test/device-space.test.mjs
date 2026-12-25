import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import * as catalog from '../devices.mjs';
import {DeviceWorkspaces} from '../device-workspaces.mjs';

export const local={id:'local',name:'Fixture Mac',local:true,available:true,status:'local'};
export const remote={id:'https://fixture.example/computers/remote/',name:'Fixture Brain',hostId:'remote',available:true,status:'online'};
export const state={unified:true,hasLocalHost:true,devicesEnabled:true,devicesOpen:true,devices:[local,remote],selectedDevice:local,connectionDevice:remote,brainId:remote.id,brainLabel:remote.name,workspaceSide:'local',localWorkspace:true,workspaceStatus:'ready',account:{origin:'https://fixture.example',profile:{id:'owner',email:'owner@example.test',activation:'active'},status:'online'},accountConnection:{status:'ready',previewReady:true},tabs:[],downloads:[]};

async function withDeviceSpace(run){
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:820}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{const listeners=[];window.actions=[];window.butlerBrowser={action:async x=>{window.actions.push(x);return true;},onAddress(){},onState:fn=>listeners.push(fn)};window.showState=s=>listeners.forEach(fn=>fn(s));});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const show=s=>page.evaluate(s=>window.showState(s),s);
  await run(page,show);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
}

test('stable and development shells keep the same Town, Hub, background pages and session actions',()=>withDeviceSpace(async(page,show)=>{
 const selectedDevice={...local,developmentTarget:{url:'https://fixture.example:8445/'}};
 const tab={id:'web',active:true,title:'Web',deviceId:'local',url:'https://site.example/'};
 for(const developmentAllowed of [false,true])for(const [language,town,hub,pages,back] of [
  ['zh-CN','我的城镇','枢纽','后台网页','返回会话'],['en','My Town','Hub','Background tabs','Back to chat'],
 ]){
  const view={...state,language,developmentAllowed,selectedDevice,deviceNavigationReady:true,tabs:[tab]};
  await show(view);
  assert.equal(await page.locator('#development-mode').isVisible(),developmentAllowed);
  assert.equal(await page.locator('#development-mode').isEnabled(),developmentAllowed);
  assert.equal(await page.locator('#devices-town').innerText(),town);
  await page.locator('#devices-town').click();
  await page.getByRole('button',{name:hub,exact:true}).click();
  await show({...view,devicesOpen:false,canReturnToWorkspace:true});
  for(const name of [pages,hub,back])await page.getByRole('button',{name,exact:true}).click({timeout:2500});
  assert.deepEqual(await page.evaluate(()=>window.actions.slice(-5).map(action=>action.type)),
   ['devices-town','devices-workspace','pages','devices-workspace','return-workspace']);
 }
}));

test('device space lets the blank title bar move the window without covering tabs or controls',()=>withDeviceSpace(async(page,show)=>{
 const caption=page.locator('.window-drag-area');
 for(const [language,width,controls] of [['zh-CN',800,114],['en',1280,0]]){
  await page.setViewportSize({width,height:820});
  await page.evaluate(n=>document.documentElement.style.setProperty('--linux-caption-width',n+'px'),controls);
  const device={...state,language,deviceNavigationReady:true,windowTitlebar:true,
   tabs:[{id:'web',deviceId:local.id,title:'Example',url:'https://example.test/'}]};
  await show(device);
  const add=await page.locator('#new').boundingBox(),hub=await page.locator('#devices-workspace').boundingBox();
  const middle=(add.x+add.width+hub.x)/2,drag=await caption.boundingBox();
  assert.ok(middle>add.x+add.width&&middle<hub.x);
  assert.ok(drag.x<=middle&&middle<drag.x+drag.width,'empty space between new tab and hub is draggable');
  assert.ok(drag.x+drag.width<=width-controls);
  assert.equal(await caption.evaluate(el=>getComputedStyle(el).appRegion),'drag');
  for(const el of await page.locator('body>header :is(button,#tabs):visible').all()){
   assert.equal(await el.evaluate(node=>getComputedStyle(node).appRegion),'no-drag');
  }
  await page.locator('#tabs button').first().click();
  await page.locator('#new').click();
  await page.locator('#devices-workspace').click();
  assert.deepEqual(await page.evaluate(()=>window.actions.slice(-3).map(a=>a.type)),['select','new','devices-workspace']);
  await show({...device,devicesOpen:false});
  assert.equal((await caption.boundingBox()).width,32);
  await show({...device,windowTitlebar:false});
  assert.ok(await caption.isHidden());
 }
}));

test('device space preserves account actions, topology and scoped display names without host writes',()=>withDeviceSpace(async(page,show)=>{
  await show({...state,workspaceStatus:'starting',accountConnection:{status:'connecting',message:'正在等待本机后台就绪…'}});
  assert.equal(await page.locator('#selected-device-status').textContent(),'正在启动本机后台…');
  assert.equal(await page.locator('#device-retry').isHidden(),true);
  assert.equal(await page.locator('#account-link').isHidden(),true);
  assert.equal(await page.locator('#account-connection-status').isVisible(),true);
  const mini={...state,selectedDevice:remote,workspaceSide:'connected',localWorkspace:false};
  for(const [workspaceStatus,visible] of [['unknown',false],['ready',false],['offline',true],['pairing',true],['login',true]]){
   await show({...mini,workspaceStatus});
   assert.equal(await page.locator('#device-retry').isVisible(),visible,'retry visibility for '+workspaceStatus);
  }
  await show(state);
  assert.equal(await page.locator('.connection-board').count(),1,'native device space uses the complete connection board');
  assert.equal(await page.locator('#map-brain .device-node').textContent(),'Fixture Brain主机');
  assert.equal(await page.locator('#brain-settings summary').innerText(),'主机');
  await show({...state,language:'en'});
  assert.equal(await page.locator('#map-brain .device-node').textContent(),'Fixture BrainHost');
  assert.equal(await page.locator('#brain-settings summary').innerText(),'Host');
  await page.locator('#brain-settings summary').click();
  assert.equal(await page.locator('#brain-form button').innerText(),'Set as host');
  await page.locator('#brain-settings summary').click();
  await show({...state,language:'zh-CN'});
  assert.equal(await page.locator('.map-bank .device-node').count(),1);
  assert.equal(await page.locator('#account-form').isVisible(),false);
  assert.equal(await page.locator('#account-refresh').isVisible(),true);
  await show({...state,deviceNavigationReady:true,windowTitlebar:true});
  const town=page.getByRole('button',{name:'打开云舱城镇'}),workspace=page.getByRole('button',{name:'枢纽',exact:true});
  assert.equal((await workspace.textContent()).trim(),'枢纽');
  assert.equal(await workspace.getAttribute('title'),'枢纽');
  for(const width of [1280,800]){
   await page.setViewportSize({width,height:820});
   for(const id of ['social','pages','workspace-tools'])assert.equal(await page.locator('#'+id).isVisible(),false);
   const bounds=await Promise.all([page.locator('#workspace-devices'),town,page.locator('#new'),workspace].map(item=>item.boundingBox()));
   for(const [j,rect] of bounds.entries()){
    assert.ok(rect&&rect.width>0&&rect.x+rect.width<=width);
    if(j)assert.ok(rect.x>=bounds[j-1].x+bounds[j-1].width);
   }
   await town.click();await workspace.click();
   assert.deepEqual(await page.evaluate(()=>window.actions.slice(-2)),[{type:'devices-town'},{type:'devices-workspace'}]);
  }
  await show({...state,devicesOpen:false});
  assert.equal(await workspace.isVisible(),false);assert.equal(await town.isVisible(),false);
  for(const id of ['social','pages','workspace-tools'])assert.equal(await page.locator('#'+id).isVisible(),true);
  // Messages and meetings cover the inline toolbar. Keep its destinations and a way back.
  const account={...state,devicesOpen:false,socialOpen:true,deviceNavigationReady:true,windowTitlebar:true,addressVisible:false,
   tabs:[{id:'local-tab',active:true,workspace:true,home:true,deviceId:'local',url:'http://127.0.0.1/?app=codex&workspaceSession=fixture'}]};
  await page.evaluate(()=>document.documentElement.style.setProperty('--linux-caption-width','114px'));
  for(const [width,conferenceOpen] of [[1280,false],[800,true],[650,false]]){
   await page.setViewportSize({width,height:820});
   await show({...account,conferenceOpen});
   for(const id of ['social','pages','workspace-tools','navigation'])assert.equal(await page.locator('#'+id).isVisible(),false,id);
   const back=page.getByRole('button',{name:'返回会话',exact:true});
   let edge=0;
   for(const item of [page.locator('#device-avatar'),page.locator('#workspace-devices'),town,back,page.locator('#new'),workspace]){
    const rect=await item.boundingBox();
    assert.ok(rect&&rect.width>0&&rect.x>=edge&&rect.x+rect.width<=width-114);
    assert.ok(Math.abs(rect.y+rect.height/2-24)<=1);
    edge=rect.x+rect.width;
   }
   assert.ok(width-150<=edge,'workspace button stays beside the caption controls');
   await back.click();await town.click();await workspace.click();
   assert.deepEqual(await page.evaluate(()=>window.actions.slice(-3)),[{type:'return-workspace'},{type:'devices-town'},{type:'devices-workspace'}]);
  }
  await show({...account,deviceNavigationReady:false});
  assert.equal(await workspace.isVisible(),false);
  assert.equal(await page.getByRole('button',{name:'返回工作区'}).isVisible(),true);
  await show({...state,devicesOpen:false,canReturnToWorkspace:true,deviceNavigationReady:true});
  assert.equal(await page.locator('#return-workspace').textContent(),'‹ 返回会话');
  for(const id of ['pages','devices-workspace','navigation'])assert.equal(await page.locator('#'+id).isVisible(),true,id);
  for(const id of ['social','workspace-tools','devices-town'])assert.equal(await page.locator('#'+id).isVisible(),false,id);
  await page.setViewportSize({width:1000,height:820});await show(state);
  await page.locator('#device-naming summary').click();
  await page.locator('#device-name').fill('我的电脑');await page.getByRole('button',{name:'保存名称',exact:true}).click();
  assert.equal(await page.locator('.map-bank .device-node strong').textContent(),'我的电脑');
  assert.equal(await page.locator('#workspace-device-name').textContent(),'本机 · 我的电脑');
  assert.equal(await page.locator('#workspace-local-name').textContent(),'我的电脑');
  assert.equal(await page.evaluate(()=>window.actions.some(x=>x.type==='rename-device')),false);
  assert.match(await page.locator('#device-naming').textContent(),/仅本机当前账号/);
  await show({...state,account:{...state.account,profile:{...state.account.profile,id:'other'}}});
  assert.equal(await page.locator('.map-bank .device-node strong').textContent(),'Fixture Mac');
  await show(state);assert.equal(await page.locator('#workspace-local-name').textContent(),'我的电脑');
  await page.getByRole('button',{name:'恢复默认名称',exact:true}).click();assert.equal(await page.locator('#workspace-local-name').textContent(),'Fixture Mac');
  await page.locator('#brain-settings summary').click();await page.locator('#brain-form button').click();
  assert.equal((await page.evaluate(()=>window.actions)).at(-1).type,'brain-device');
  await page.locator('#account-logout').click();assert.equal((await page.evaluate(()=>window.actions)).at(-1).type,'account-logout');
  await show({...state,account:{origin:state.account.origin,profile:null}});assert.equal(await page.locator('#account-form').isVisible(),true);assert.equal(await page.locator('#device-name').isDisabled(),true);
  for(const width of [1000,650,400]){await page.setViewportSize({width,height:820});assert.equal(await page.locator('#device-picker').evaluate(n=>n.scrollWidth<=n.clientWidth),true,'device board fits '+width);}
}));

test('a conflicting saved gateway leaves sign-in available and explains why the session was not reused',()=>withDeviceSpace(async(page,show)=>{
 const gatewayWarning='已保存的帐号属于另一个云端。原配置已保留，请重新登录本机使用的云端。';
 const notice=page.locator('#account-connection-status');
 for(const language of ['zh-CN','en']){
  await show({...state,language,account:{profile:null,gatewayWarning}});
  assert.equal(await notice.isVisible(),true);
  assert.match(await notice.textContent(),language==='en'?/different cloud.*settings are unchanged.*Sign in again/:/另一个云端.*原配置已保留.*重新登录/);
  assert.equal(await page.locator('#account-submit').isEnabled(),true);
  await show({...state,language,account:{profile:null}});
  assert.equal(await notice.isVisible(),false);
 }
}));

function offlineDirectory(extra=0){
 const origin=state.account.origin;
 const hosts=['Local','Host',...Array(extra).fill('Other'),'Office <Mac>','Office <Mac>'].map((name,i)=>{
  const id='00000000-0000-4000-8000-'+String(i).padStart(12,'0');
  return {id,name,url:origin+'/computers/'+id+'/',online:i>=2&&i!==extra+3};
 });
 const profile={...state.account.profile,id:'11111111-1111-4111-8111-111111111111',brainId:hosts[1].id};
 const devices=new catalog.DeviceCatalog({profile:'.',accountOnly:true});
 devices.useAccount({origin,account:profile,hosts},{configured:true,hostId:hosts[0].id,url:hosts[0].url});
 const workspace=new DeviceWorkspaces({catalog:devices,localContext:{id:'local'},tabs:{items:[],current:()=>null}});
 workspace.devicesOpen=true;
 return {...state,...workspace.snapshot(),account:{...state.account,profile,hosts,selectedId:devices.selectedId}};
}

test('removing an offline computer confirms its identity without connecting or submitting twice',()=>withDeviceSpace(async(page,show)=>{
 page.setDefaultTimeout(3000);
 const raw=offlineDirectory(),old=raw.devices.at(-1);
 await page.evaluate(()=>{
  window.removals=[];
  window.butlerBrowser.removeOfflineDevice=data=>new Promise(resolve=>{window.removals.push(data);window.finish=resolve;});
 });
 await show({...raw,devicesOpen:false});
 await page.locator('#device-avatar').click();
 assert.deepEqual(await page.evaluate(()=>window.actions.at(-1)),{type:'devices'});
 await show(raw);
 const remove=page.locator('.device-remove'),dialog=page.locator('#device-remove-dialog');
 assert.equal(await remove.count(),1,'local, host and online namesake are protected');
 assert.match(await remove.getAttribute('aria-label'),/Office <Mac>.*000003/);
 const actions=await page.evaluate(()=>window.actions);
 await remove.click();
 assert.match(await dialog.innerText(),/Office <Mac>.*000003/s);
 assert.match(await dialog.innerText(),/项目.*会话.*文件.*再次登记/);
 await dialog.getByRole('button',{name:'取消'}).click();
 await remove.click();await page.keyboard.press('Escape');
 assert.ok(await dialog.isHidden());
 assert.deepEqual(await page.evaluate(()=>window.actions),actions);
 assert.deepEqual(await page.evaluate(()=>window.removals),[]);
 await remove.click();
 const english={...raw,language:'en'};
 await show(english);
 assert.doesNotMatch(await dialog.innerText(),/\p{Script=Han}/u);
 assert.match(await dialog.innerText(),/Projects.*chats.*files.*register it again/);
 await dialog.getByRole('button',{name:'Cancel'}).click();
 for(const width of [1000,650,390,320]){
  await page.setViewportSize({width,height:740});
  assert.ok(await page.locator('#device-picker').evaluate(el=>el.scrollWidth<=el.clientWidth),'no horizontal scroll at '+width);
  assert.ok(await remove.evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.ok(await page.locator('.removable-device>span').evaluate(el=>el.scrollWidth<=el.clientWidth));
 }
 await remove.click();
 assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
 const confirm=dialog.getByRole('button',{name:'Remove',exact:true});
 await confirm.evaluate(el=>{el.click();el.click();});
 assert.deepEqual(await page.evaluate(()=>window.removals),[{id:old.id,hostId:old.hostId,accountId:raw.account.profile.id}]);
 assert.ok(await confirm.isDisabled());
 await page.keyboard.press('Escape');assert.ok(await dialog.isVisible());
 await show({...english,devices:raw.devices.slice(0,-1),account:{...raw.account,hosts:raw.account.hosts.slice(0,-1)}});
 await page.evaluate(()=>window.finish({ok:true}));
 await dialog.waitFor({state:'hidden'});
 assert.equal(await remove.count(),0);
 assert.equal(await page.locator('.device-node strong').filter({hasText:'Office <Mac>'}).count(),1);
 assert.deepEqual(await page.evaluate(()=>window.actions),actions);
}));

test('right click and a stationary long press open removal without selecting the offline computer',()=>withDeviceSpace(async(page,show)=>{
 page.setDefaultTimeout(3000);
 const raw=offlineDirectory(),old=raw.devices.at(-1);
 await page.evaluate(()=>{window.butlerBrowser.removeOfflineDevice=async data=>window.actions.push(data);});
 await show(raw);
 const card=page.locator('.removable-device .device-node'),dialog=page.locator('#device-remove-dialog');
 const initial=await page.evaluate(()=>window.actions);
 await page.locator('#map-brain .device-node').click({button:'right'});
 assert.ok(await dialog.isHidden());
 await card.click({button:'right'});
 await dialog.waitFor();
 assert.match(await dialog.innerText(),/Office <Mac>.*000003/s);
 await page.keyboard.press('Escape');
 await page.locator('.device-remove').press('Enter');
 assert.ok(await dialog.isVisible());
 await page.keyboard.press('Escape');
 await card.hover();await page.mouse.down();await dialog.waitFor();await page.mouse.up();
 await dialog.getByRole('button',{name:'取消'}).click();
 await page.setViewportSize({width:390,height:840});
 await show({...raw,language:'en'});
 assert.match(await card.getAttribute('title'),/Right-click or press and hold/);
 const touch=await page.context().newCDPSession(page);
 await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true});
 const bounds=await card.boundingBox(),x=bounds.x+20,y=bounds.y+20;
 const press=(type,dx=0)=>touch.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{id:1,x:x+dx,y}]});
 await press('touchStart');await press('touchMove',32);
 await page.waitForTimeout(650);await press('touchEnd');
 assert.ok(await dialog.isHidden(),'moving a finger cancels the hold');
 await press('touchStart');await dialog.waitFor();await press('touchEnd');
 await dialog.getByRole('button',{name:'Cancel'}).click();
 assert.deepEqual(await page.evaluate(()=>window.actions),initial);
 await press('touchStart');await press('touchEnd');
 assert.deepEqual(await page.evaluate(()=>window.actions.at(-1)),{type:'select-device',id:old.id});
}));

test('offline removal in overflow rechecks account and host state and reports errors without retrying',()=>withDeviceSpace(async(page,show)=>{
 page.setDefaultTimeout(3000);
 const raw=offlineDirectory(7),old=raw.devices.at(-1),account=raw.account;
 const changeDevice=changes=>({...raw,devices:[...raw.devices.slice(0,-1),{...old,...changes}]});
 const remove=page.locator('.device-remove'),dialog=page.locator('#device-remove-dialog');
 await page.evaluate(()=>{
  window.removals=[];
  window.butlerBrowser.removeOfflineDevice=async data=>{window.removals.push(data);return {ok:false,reason:window.reason};};
 });
 for(const protectedState of [
  {account:{...account,profile:null}},{account:{...account,status:'offline'}},
  {account:{...account,profile:{...account.profile,activation:'pending'}}},
  {account:{...account,profile:{...account.profile,id:'another'}}},
  {account:{...account,selectedId:old.id}},{account:{...account,profile:{...account.profile,brainId:old.hostId}}},
  {selectedDevice:old},{brainId:old.id},changeDevice({available:false}),changeDevice({kind:'phone'}),
  changeDevice({local:true}),changeDevice({hostId:raw.selectedDevice.hostId}),
  changeDevice({source:'manual'}),changeDevice({status:'removed'}),changeDevice({status:'unknown'}),
 ]){
  await show({...raw,...protectedState});assert.equal(await remove.count(),0);
 }
 await show(raw);
 await page.locator('#device-overflow .device-remove').click();
 await show(changeDevice({status:'online'}));
 assert.equal(await dialog.getByRole('button',{name:'移除'}).count(),0);
 assert.match(await dialog.innerText(),/已变化/);
 await dialog.getByRole('button',{name:'关闭'}).click();
 await show(raw);await remove.click();
 await show({...raw,account:{...account,profile:null}});
 assert.ok(await dialog.isHidden());assert.deepEqual(await page.evaluate(()=>window.removals),[]);
 for(const [reason,pattern] of [['changed',/已变化/],['offline',/离线/],['unknown',/无法确认/],['failed',/未能移除/]]){
  await show(raw);
  await page.evaluate(reason=>{window.reason=reason;},reason);
  await remove.click();await dialog.getByRole('button',{name:'移除',exact:true}).click();
  assert.match(await dialog.getByRole('alert').innerText(),pattern);
  await show({...raw,language:'en'});
  assert.match(await dialog.getByRole('alert').innerText(),/Refresh the device list/);
  await dialog.getByRole('button',{name:'Close'}).click();
 }
 assert.equal(await page.evaluate(()=>window.removals.length),4);
 await page.locator('#device-overflow .device-node').last().click();
 assert.deepEqual(await page.evaluate(()=>window.actions.at(-1)),{type:'select-device',id:old.id});
}));

test('client aliases reach the native menu and active workspace by ID without renaming the host',async()=>{
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(4000);
  await page.addInitScript(()=>{
   const listeners=[];window.actions=[];
   window.butlerBrowser={action:async action=>{window.actions.push(action);return true;},onAddress(){},onState:fn=>listeners.push(fn)};
   window.showState=s=>listeners.forEach(fn=>fn(s));
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const linux={...remote,id:'linux',hostId:'linux',name:'guo',target:{id:'linux',accountId:'owner'}};
  const raw={...state,devices:[local,{...remote,target:{accountId:'owner'}},linux],nameableHosts:['linux']};
  const show=s=>page.evaluate(s=>window.showState(s),s);
  const updates=()=>page.evaluate(()=>window.actions.filter(a=>a.type==='device-aliases'));
  await show(raw);
  await page.locator('#device-naming summary').click();
  await page.locator('#name-device').selectOption('linux');
  assert.equal(await page.locator('#device-name-scope').inputValue(),'host');
  await page.locator('#device-name-scope').selectOption('client');
  await page.locator('#device-name').fill('Lab_Linux');
  await page.getByRole('button',{name:'保存名称',exact:true}).click();
  assert.equal(await page.locator('[data-device="linux"] strong').innerText(),'Lab_Linux');
  const message=(await updates()).at(-1);
  assert.deepEqual(message?.aliases,[['linux','Lab_Linux']]);
  assert.equal(await page.evaluate(()=>window.actions.some(x=>x.type==='rename-device')),false);
  const names=new catalog.DeviceAliases(),account=state.account;
  names.update(message,account,raw.devices);
  const menu=()=>catalog.workspaceDeviceChoices(raw,[],'owner',device=>names.name(device,account));
  assert.deepEqual(menu().at(-1),{label:'连接设备 · Lab_Linux',type:'workspace',side:'connected',id:'linux'});
  assert.equal(names.name(linux,{...account,profile:{id:'other'}}),'guo');
  assert.equal(names.name(linux,{...account,origin:'https://other.example'}),'guo');
  assert.equal(names.name({...linux,name:'remote rename'},account),'Lab_Linux');
  const tab={deviceId:linux.id,workspace:true,gateway:true,context:{target:{...linux.target,development:true}}};
  assert.equal(names.workspaceName(tab,linux,account),'Lab_Linux');
  assert.equal(names.workspaceName(tab,linux,{...account,profile:{id:'other'}}),null);
  assert.equal(names.workspaceName({...tab,deviceId:'remote'},linux,account),null);
  assert.equal(names.workspaceName({...tab,context:{target:{id:'other',accountId:'owner'}}},linux,account),null);
  assert.equal(names.workspaceName({...tab,context:{...tab.context,outdated:true}},linux,account),null);
  assert.equal(names.workspaceName({...tab,workspace:false},linux,account),null);
  assert.equal(linux.name,'guo');
  const count=(await updates()).length;
  await show({...raw,selectedDevice:linux,workspaceSide:'connected'});
  assert.equal((await updates()).length,count);
  assert.equal(await page.locator('#workspace-device-name').textContent(),'连接设备 · Lab_Linux');
  await page.locator('#device-name-reset').click();
  names.update((await updates()).at(-1),account,raw.devices);
  assert.equal(menu().at(-1).label,'连接设备 · guo');
  assert.equal(names.workspaceName(tab,linux,account),'guo');
  assert.equal(names.name({...linux,name:'remote rename'},account),'remote rename');
 }finally{await browser.close();}
});

test('default naming shares an existing alias only after save, keeps failures local and follows later host names',async()=>{
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(4000);
  await page.addInitScript(()=>{
   const listeners=[];window.writes=[];window.accept=false;
   window.butlerBrowser={action:async action=>{
    if(action.type==='rename-device'){window.writes.push(action);return window.accept;}
    return true;
   },onAddress(){},onState:fn=>listeners.push(fn)};
   window.showState=s=>listeners.forEach(fn=>fn(s));
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const linux={...remote,name:'guo',id:'linux',hostId:'linux'};
  const raw={...state,devices:[local,linux],selectedDevice:linux,brainId:local.id,workspaceSide:'connected',canNameLocal:true};
  const connected={...raw,nameableHosts:['linux']};
  const show=s=>page.evaluate(s=>window.showState(s),s);
  const scoped=page.locator('#device-name-scope'),field=page.locator('#device-name'),save=page.getByRole('button',{name:'保存名称',exact:true});
  await page.evaluate(s=>window.deviceDisplayNames.save(s,'linux','Lab_Linux'),raw);
  await show(raw);
  await page.locator('#device-naming summary').click();
  assert.equal(await scoped.inputValue(),'client');
  await show(connected);
  assert.equal(await scoped.inputValue(),'host');
  assert.equal(await field.inputValue(),'Lab_Linux');
  assert.deepEqual(await page.evaluate(()=>window.writes),[]);
  await save.click();
  assert.deepEqual(await page.evaluate(()=>window.writes),[{type:'rename-device',id:'linux',name:'Lab_Linux'}]);
  await show(connected);
  assert.equal(await page.locator('#workspace-device-name').textContent(),'连接设备 · Lab_Linux');
  await page.evaluate(()=>{window.accept=true;});
  await save.click();
  const renamed={...linux,name:'共享新名'};
  await show({...connected,devices:[local,renamed],selectedDevice:renamed});
  assert.equal(await page.locator('#workspace-device-name').textContent(),'连接设备 · 共享新名');
  await page.locator('#name-device').selectOption('local');
  assert.equal(await scoped.inputValue(),'host');
  await page.locator('#name-device').selectOption('linux');
  await field.fill('草稿');
  await show(raw);
  assert.equal(await save.isDisabled(),true);
  await show(connected);
  assert.equal(await field.inputValue(),'草稿');
  assert.equal(await scoped.inputValue(),'host');
  await show({...raw,devicesOpen:false});await show(raw);
  await field.fill('仅本机草稿');await show(connected);
  assert.equal(await scoped.inputValue(),'client');
  await save.click();
  assert.equal(await page.evaluate(()=>window.writes.length),2);
 }finally{await browser.close();}
});

test('quota shows real selected-host data, clears on switch, does not poll continuously and ignores late results',async()=>{
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 try{
  const page=await browser.newPage(),requests=[];await page.clock.install({time:new Date('2026-12-11T12:00:00Z')});
  await page.exposeFunction('readFixtureQuota',key=>new Promise(resolve=>requests.push({key,resolve})));
  await page.addInitScript(()=>{const listeners=[];window.butlerBrowser={action:async()=>true,onAddress(){},onState:fn=>listeners.push(fn),readDeviceQuota:window.readFixtureQuota};window.showState=s=>listeners.forEach(fn=>fn(s));});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const show=(key,name='Fixture Mac')=>page.evaluate(s=>window.showState(s),{...state,deviceQuotaHost:key?{key,name}:null,devicesOpen:!!key});
  await show(null);assert.equal(requests.length,0);
  await show('local');const card=page.getByRole('region',{name:'Codex 剩余额度'});await card.waitFor({timeout:2000});
  await page.waitForFunction(()=>document.querySelector('.codex-quota-status')?.textContent==='正在查询…');
  await show('local');assert.equal(requests.length,1);
  const view={account:{type:'chatgpt'},accountKey:'fixture',observedAt:'2026-12-11T00:00:00Z',usageError:null,limits:[{id:'codex',name:'Codex',windows:[{durationMins:300,usedPercent:37,resetsAt:'2026-12-12T00:00:00Z'}],individualLimit:null}]};
  requests[0].resolve({view});await card.getByText('63%',{exact:true}).waitFor();assert.equal(await card.getByRole('progressbar').getAttribute('value'),'63');
  await page.clock.fastForward('05:00');assert.equal(requests.length,1,'no continuous polling while the countdown runs');
  await show('remote','Fixture Brain');await card.getByText('Fixture Brain',{exact:true}).waitFor();assert.equal(await card.getByRole('progressbar').count(),0);
  await show('third','Third');await card.getByText('Third',{exact:true}).waitFor();
  requests[1].resolve({view});requests[2].resolve({status:403});await card.getByText('额度查询失败').waitFor();assert.equal(await card.getByRole('progressbar').count(),0);
  assert.equal(await card.getByRole('button',{name:'刷新额度'}).count(),0);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));await page.clock.fastForward(250);await card.getByText('正在查询…').waitFor();assert.equal(requests.length,4);requests[3].resolve({view:{...view,limits:[]}});await card.getByText('当前账户未提供额度数据。').waitFor();
  await show(null);await card.waitFor({state:'hidden'});assert.equal(requests.length,4);
 }finally{await browser.close();}
});

test('addresses follow the selected computer, independently of the brain and naming controls',async()=>{
 const browser=await chromium.launch({headless:true,channel:process.platform==='win32'?'msedge':'chrome'});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(3000);
  await page.addInitScript(()=>{
   const listeners=[];window.actions=[];window.butlerBrowser={action:x=>window.actions.push(x),onAddress(){},onState:fn=>listeners.push(fn)};
   window.showState=s=>listeners.forEach(fn=>fn(s));
   Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text;}}});
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const hosts=[8445,19437].map((port,i)=>{
   const id='00000000-0000-4000-8000-00000000000'+i;
   return {id,name:i?'Air':'Mini',url:state.account.origin+'/computers/'+id+'/',developmentUrl:state.account.origin+':'+port+'/'};
  });
  const devices=state.devices.map((d,i)=>({...d,hostId:hosts[i].id}));
  const show=(selectedDevice,account={...state.account,hosts},extra={})=>page.evaluate(s=>window.showState(s),{...state,devices,selectedDevice,account,developmentAllowed:true,...extra});
  await show(local);
  const box=page.locator('#device-addresses');
  const initialActions=await page.evaluate(()=>window.actions);
  await box.locator('summary').click();
  const urls=()=>box.locator('#device-address-list span').allTextContents();
  assert.deepEqual(await urls(),[hosts[0].developmentUrl,hosts[0].url]);
  await box.getByRole('button',{name:'复制 Fixture Mac 的稳定版网址'}).click();
  assert.equal(await page.evaluate(()=>window.copied),hosts[0].url);
  await show(remote);
  assert.deepEqual(await urls(),[hosts[1].developmentUrl,hosts[1].url]);
  assert.equal(await box.evaluate(el=>el.open),true);
  await box.getByRole('button',{name:'复制 Fixture Brain 的开发版网址'}).click();
  assert.equal(await page.evaluate(()=>window.copied),hosts[1].developmentUrl);
  assert.deepEqual(await page.evaluate(()=>window.actions),initialActions);
  assert.ok(await page.locator('#device-picker').evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.deepEqual(await page.locator('.picker-tools summary').allTextContents(),['主机','设备命名','网址访问']);
  await page.setViewportSize({width:1100,height:820});
  const [brain,naming,addresses]=await page.locator('.picker-tool').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()));
  assert.ok(brain.y===naming.y&&brain.x<naming.x&&addresses.top>=brain.bottom&&addresses.width>brain.width);
  await show(local,{...state.account,hosts:[{...hosts[0],developmentUrl:'https://elsewhere.example/?bad=1'},hosts[1]]});
  assert.deepEqual(await urls(),[hosts[0].url]);
  for(const [language,name] of [['zh-CN','云舱'],['en','Cloustra']]){
   await show(remote,undefined,{language,developmentAllowed:false});
   assert.deepEqual(await urls(),[hosts[1].url]);
   assert.equal(await box.locator('strong').innerText(),'Fixture Brain · '+name);
   assert.equal(await page.title(),name);
   assert.equal(await page.locator('main h1').textContent(),name);
   assert.equal(await page.locator('#development-mode').isVisible(),false);
  }
  await show(remote,undefined,{developmentAllowed:undefined});
  assert.deepEqual(await urls(),[hosts[1].url]);
  for(const selected of [null,{id:'phone',kind:'phone',hostId:hosts[1].id},{id:'removed'}]){
   await show(selected);assert.equal(await box.isVisible(),false);assert.deepEqual(await urls(),[]);
  }
  await show(local,{...state.account,hosts:[hosts[1]]});
  assert.equal(await box.isVisible(),false);assert.deepEqual(await urls(),[]);
  await show(remote);
  await show(remote,{origin:state.account.origin,profile:null});
  assert.equal(await box.isVisible(),false);assert.doesNotMatch(await box.textContent(),/fixture.example/);
 }finally{await browser.close();}
});
