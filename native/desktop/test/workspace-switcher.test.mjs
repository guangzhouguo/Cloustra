import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';

test('the phone name and control icon follow the active conversation across the header, tab and device map',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage();
  await page.addInitScript(()=>{window.deviceActions=[];window.butlerBrowser={action:async request=>{window.deviceActions.push(request);return true;},onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const host={id:'local',hostId:'host',local:true,available:true,name:'Laptop'},phone={id:'phone:one',hostId:'host',name:'Android One',kind:'phone',online:true,available:true};
  const chat={id:'chat',active:true,gateway:true,deviceId:host.id,phoneName:phone.name,title:'Phone conversation',url:'about:blank'};
  const state={devices:[host],canNameLocal:true,nameableHosts:['host'],brainId:host.id,brainLabel:host.name,selectedDevice:phone,connectionDevice:phone,accountPhones:[phone],devicesEnabled:true,devicesOpen:false,workspaceSide:'connected',unified:true,hasLocalHost:true,workspaceStatus:'ready',visibleTabIds:[chat.id],downloads:[],tabs:[chat]};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state);
  await render();
  const device=page.getByRole('button',{name:'手机 · Android One',exact:true});
  assert.ok(await device.isVisible());
  assert.ok(await device.locator('.phone-icon').isVisible());
  assert.equal(await device.locator('.computer-icon').isVisible(),false);
  await device.click();
  assert.deepEqual(await page.evaluate(()=>window.deviceActions.at(-1)),{type:'workspace-devices'});
  assert.ok(await page.getByRole('button',{name:'Android One · 手机对话',exact:true}).isVisible());
  assert.ok(await page.getByRole('button',{name:'切换设备，当前 Android One'}).isVisible());
  const avatar=page.locator('#device-avatar');
  const outline=()=>avatar.evaluate(el=>getComputedStyle(el).borderColor);
  const onlineOutline=await outline();
  state.selectedDevice={...phone,online:false};state.workspaceStatus='offline';await render();
  assert.equal(await outline(),onlineOutline);
  assert.match(await avatar.getAttribute('title'),/离线/);
  state.selectedDevice=phone;state.workspaceStatus='ready';
  state.devicesOpen=true;await render();
  assert.equal(await page.getByRole('button',{name:/Android One Android 手机/}).getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('#selected-device-status').innerText(),'Android 手机 · 在线');
  state.language='en';await render();
  assert.equal(await page.locator('#selected-device-status').innerText(),'Android phone · Online');
  assert.ok(await page.getByRole('button',{name:'Phone · Android One',exact:true}).isVisible());
  assert.ok(await page.getByRole('button',{name:'Android One · Mobile chat',exact:true}).isVisible());
  state.language='zh-CN';await render();
  await page.getByText('设备命名',{exact:true}).click();
  assert.equal(await page.getByLabel('设备名称',{exact:true}).inputValue(),phone.name);
  await page.getByLabel('设备名称',{exact:true}).fill('随身手机');await render();
  await page.getByRole('button',{name:'保存名称'}).click();
  assert.deepEqual(await page.evaluate(()=>window.deviceActions.at(-1)),{type:'rename-device',id:phone.id,name:'随身手机'});
  await page.locator('#name-device').selectOption(host.id);await page.getByRole('button',{name:'恢复默认名称'}).click();
  assert.deepEqual(await page.evaluate(()=>window.deviceActions.at(-1)),{type:'rename-device',id:host.id,name:null});
  assert.equal(await page.locator('#development-mode').isVisible(),false);
  Object.assign(state,{devicesOpen:false,selectedDevice:host,connectionDevice:host,tabs:[{...chat,id:'ordinary',phoneName:undefined,title:'Other gateway'}],visibleTabIds:['ordinary']});await render();
  assert.ok(await page.getByRole('button',{name:'主机 · Laptop',exact:true}).locator('.computer-icon').isVisible());
  assert.ok(await page.getByRole('button',{name:'连接网页版',exact:true}).isVisible());
 }finally{await browser.close();}
});

test('one compact device menu follows the selected side and supports the keyboard across desktop views',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:700}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async(type)=>window.browserActions.push(type),onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const local={id:'local',local:true,name:'Laptop B',available:true},remote={id:'https://host.example/',name:'Mac mini',available:true,target:{id:'https://host.example/',url:'https://host.example/'}};
  const state={devices:[local,remote],brainId:remote.id,brainLabel:'Mac mini',selectedDevice:local,connectionDevice:remote,workspaceSide:'local',unified:true,hasLocalHost:true,localWorkspace:true,workspaceStatus:'ready',hostState:'本机后台已就绪',downloads:[],tabs:[{id:'local',active:true,home:true,workspace:true,deviceId:'local',url:'http://127.0.0.1/'}]};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state),device=page.locator('#workspace-devices');
  await render();assert.equal(await page.locator('#social').count(),1,'account messaging needs an independent global entrance');
  assert.equal(await page.getByRole('slider').count(),0);
  await page.setViewportSize({width:1520,height:800});
  const website={id:'page',active:true,title:'新标签页',deviceId:'local',url:'about:blank'};
  const workspace=state.tabs[0];
  state.tabs=[{...workspace,active:false},website];state.canReturnToWorkspace=true;state.devicesEnabled=true;
  for(const design of ['classic','navigator']){
   state.appearance={design,color:'light'};await render();
   assert.equal(await page.locator('#workspace-switcher').isVisible(),false);
   assert.ok(await page.locator('#device-avatar').isVisible());
   assert.ok(await device.isVisible());
   assert.ok(await page.locator('#tabs [aria-current=page]').isVisible());
  }
  await page.getByRole('button',{name:'新建网页标签'}).click();
  await page.getByRole('button',{name:'返回会话'}).click();
  assert.deepEqual(await page.evaluate(()=>window.browserActions.slice(-2).map(a=>a.type)),['new','return-workspace']);
  state.tabs=[workspace];state.canReturnToWorkspace=false;state.devicesEnabled=false;delete state.appearance;await render();
  assert.equal(await page.locator('#home').isVisible(),false);
  assert.equal(await device.innerText(),'本机 · Laptop B');
  assert.equal(await device.getAttribute('aria-haspopup'),'menu');
  await device.focus();
  for(const key of ['Enter','Space'])await device.press(key);
  assert.deepEqual(await page.evaluate(()=>window.browserActions.filter(a=>a.type==='workspace-devices')),[{type:'workspace-devices'},{type:'workspace-devices'}]);
  state.selectedDevice=remote;state.workspaceSide='connected';state.localWorkspace=false;state.consoleRoute='cloud';state.browserRoute='cloud';state.tabs=[{id:'site',active:true,deviceId:remote.id,url:'https://example.org',title:'Website'}];await render();
  assert.equal(await device.innerText(),'主机 · Mac mini');
  state.connectionDevice={...remote,id:'https://air.example/',name:'MacBook Air'};await render();
  assert.equal(await device.innerText(),'主机 · Mac mini','a remembered connection must not replace the active device');
  state.selectedDevice=state.connectionDevice;await render();
  assert.equal(await device.innerText(),'连接设备 · MacBook Air');
  state.workspaceSide='local';state.selectedDevice=local;state.localWorkspace=true;await render();
  assert.equal(await device.innerText(),'本机 · Laptop B');
  state.connectionDevice=local;state.selectedDevice=local;state.browserContextId='local';
  state.tabs=[{id:'local-page',deviceId:'local',context:{id:'local',mode:'local'},title:'Local website',url:'https://local.example/'},{id:'connected-page',deviceId:'local',context:{id:'self-cloud',mode:'connected',target:{name:'Self'}},active:true,title:'Connected website',url:'https://cloud.example/'}];
  await render();assert.match(await page.locator('#tabs').textContent(),/Local website/);assert.doesNotMatch(await page.locator('#tabs').textContent(),/Connected website/);
  state.workspaceSide='connected';state.localWorkspace=false;state.browserContextId='self-cloud';await render();assert.doesNotMatch(await page.locator('#tabs').textContent(),/Local website/);assert.match(await page.locator('#tabs').textContent(),/Connected website/);
  state.tabs.push({id:'dev-page',deviceId:'local',context:{id:'self-dev',mode:'connected',target:{name:'Self',development:true}},title:'Development website',url:'https://dev.example/'});state.browserContextId='self-dev';await render();assert.doesNotMatch(await page.locator('#tabs').textContent(),/Connected website/);assert.match(await page.locator('#tabs').textContent(),/Development website/);
  for(const width of [750,600,400]){await page.setViewportSize({width,height:700});const fits=await page.locator('header').evaluate(n=>{const r=n.getBoundingClientRect();return [...n.children].filter(x=>getComputedStyle(x).display!=='none').every(x=>{const b=x.getBoundingClientRect();return b.left>=r.left&&b.right<=r.right+1&&b.bottom<=r.bottom+2;});});assert.equal(fits,true,'header controls must fit at '+width);}
  state.unified=false;await render();assert.equal(await device.isVisible(),false);assert.equal(await page.locator('#home').isVisible(),true);
  assert.deepEqual(errors,[]);
  state.unified=true;state.workspaceSide='local';state.localWorkspace=true;state.simpleWorkspace=true;state.tabs=[{id:'home',workspace:true,active:true,deviceId:'local'}];await render();
  state.devicesEnabled=true;await render();
  const avatar=page.getByRole('button',{name:/切换设备/});
  assert(await avatar.isVisible());
  assert(await avatar.locator('img').evaluate(image=>image.complete&&image.naturalWidth>0));
  await avatar.click();assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'devices'});
  state.devicesOpen=true;await render();
  const back=page.getByRole('button',{name:'返回之前的页面',exact:true});
  assert.equal(await back.getAttribute('aria-expanded'),'true');
  state.developmentAllowed=false;await render();
  assert.equal(await page.title(),'云舱');
  assert.equal(await page.locator('#development-mode').evaluate(button=>button.closest('section').hidden),true);
  state.developmentAllowed=true;await render();
  assert.equal(await page.title(),'云舱 Cloustra·开发版');
  assert.equal(await page.locator('#development-mode').evaluate(button=>button.closest('section').hidden),true);
  state.selectedDevice={...local,developmentTarget:{url:'https://device.example:8445/'}};await render();
  assert.equal(await page.locator('#development-mode').evaluate(button=>button.closest('section').hidden),false);
  await back.click();assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'devices'});
  state.devicesOpen=false;await render();
  assert.equal(await avatar.getAttribute('aria-expanded'),'false');
  assert(await device.isVisible());
  await page.getByRole('button',{name:'搜索',exact:true}).click();assert.equal(await page.evaluate(()=>window.browserActions.at(-1).type),'workspace-search');
  await page.getByRole('button',{name:'更多',exact:true}).click();assert.equal(await page.evaluate(()=>window.browserActions.at(-1).type),'workspace-more');
  state.windowTitlebar=true;await render();
  const header=page.locator('body>header');
  assert.notEqual(await header.evaluate(el=>getComputedStyle(el).appRegion),'drag');
  const dragArea=header.locator('.window-drag-area');
  assert.equal(await dragArea.evaluate(el=>getComputedStyle(el).appRegion),'drag');
  assert.doesNotMatch(await header.innerText(),/云舱 Cloustra/);
  assert.equal(await header.evaluate(el=>getComputedStyle(el,'::before').content),'none');
  const avatarBox=await avatar.boundingBox(),dragBox=await dragArea.boundingBox();
  assert.equal(avatarBox.x,(await header.boundingBox()).x+8);
  const deviceBox=await device.boundingBox();
  assert.equal(dragBox.width,32);
  assert.ok(dragBox.x>=deviceBox.x+deviceBox.width);
  assert.equal(await avatar.evaluate(el=>getComputedStyle(el).appRegion),'no-drag');
  assert.equal(await device.evaluate(el=>getComputedStyle(el).appRegion),'no-drag');
  const add=page.locator('.shell-web-strip #new');
  assert.equal(await add.evaluate(el=>getComputedStyle(el).appRegion),'no-drag');
  assert.equal((await avatar.boundingBox()).width,34);
  assert.equal((await device.boundingBox()).height,30);
  state.windowTitlebar=false;await render();
  assert.notEqual(await header.evaluate(el=>getComputedStyle(el).appRegion),'drag');
  assert.equal(await dragArea.isVisible(),false);
  state.inlineToolbar=true;await render();assert(!(await page.locator('body>header').isVisible()));
  state.inlineToolbar=false;await render();assert(await page.locator('#workspace-devices').isVisible());
  state.simpleWorkspace=false;await render();assert(await device.isVisible());assert(!(await page.locator('#workspace-more').isVisible()));
  state.workspaceSide='connected';state.localWorkspace=false;state.selectedDevice=remote;state.workspaceStatus='offline';state.tabs=[];
  await render();
  const retry=page.locator('#workspace-retry');
  assert(await retry.isVisible(),'first failure must offer retry before the workbench mounts');
  await retry.click();assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'reconnect'});
  state.workspaceSide='local';state.localWorkspace=true;state.selectedDevice=local;state.workspaceStatus='offline';await render();
  assert(await retry.isVisible(),'a failed local document also needs native recovery');
  state.hostState='本机后台启动失败';await render();await retry.click();
  assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'retry-host'});
 }finally{await browser.close();}
});

test('device map keeps each target reachable at compact widths and in the overflow list',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1000,height:740}});
  await page.addInitScript(()=>{window.butlerBrowser={action:async request=>{window.lastDeviceAction=request;return true;},onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const devices=Array.from({length:11},(_,i)=>({id:'host'+i,name:'同名工作站'.repeat(8),available:true,status:'online'}));
  const state={devices,brainId:devices[0].id,brainLabel:'主机',selectedDevice:devices[0],devicesOpen:true,devicesEnabled:true,workspaceStatus:'ready',downloads:[],tabs:[]};
  await page.evaluate(s=>window.renderBrowserState(s),state);
  const wires=page.locator('.map-wires path');
  for(const width of [1000,320]){
   await page.setViewportSize({width,height:740});
   assert.equal(await wires.count(),8);
   assert.equal(await page.locator('#device-overflow button').count(),2);
   const valid=await page.locator('#map-network').evaluate(el=>{
    const rects=Array.from(el.querySelectorAll('button'),b=>b.getBoundingClientRect());
    return rects.every((a,i)=>rects.slice(i+1).every(b=>a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top))
      &&el.closest('[role=dialog]').scrollWidth<=el.closest('[role=dialog]').clientWidth;
   });
   assert(valid);
  }
  await page.locator('#device-overflow button').last().click();
  assert.deepEqual(await page.evaluate(()=>window.lastDeviceAction),{type:'select-device',id:'host10'});
  await page.evaluate(s=>window.renderBrowserState({...s,brainId:null,brainLabel:''}),state);
  await page.getByRole('button',{name:/选择主机/}).click();
  assert(await page.getByLabel('默认主机').isVisible());
 }finally{await browser.close();}
});

test('native shell sliding entrances support drag, same-side return, device symbols and keyboard without disturbing tabs',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1320,height:700}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async(type)=>window.browserActions.push(type),onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const local={id:'local',local:true,name:'Laptop B',available:true},remote={id:'https://host.example/',name:'Mac mini',available:true,target:{id:'https://host.example/',url:'https://host.example/'}};
  const state={devices:[local,remote],brainId:remote.id,brainLabel:'Mac mini',selectedDevice:local,connectionDevice:remote,workspaceSide:'local',unified:true,hasLocalHost:true,localWorkspace:true,workspaceStatus:'ready',hostState:'本机后台已就绪',downloads:[],tabs:[{id:'local',active:true,home:true,workspace:true,deviceId:'local',url:'http://127.0.0.1/'}]};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state),actions=()=>page.evaluate(()=>window.browserActions.filter(a=>a.type==='workspace'));
  await render();assert.equal(await page.locator('#social').count(),1,'account messaging needs an independent global entrance');
  state.appearance={design:'guo',color:'light'};await render();
  assert.equal(await page.locator('#workspace-switcher').count(),1,'Guo layout keeps its sliding entrance');
  assert.equal(await page.locator('#workspace-switcher').isVisible(),true);assert.equal(await page.locator('#home').isVisible(),false);
  assert.equal(await page.locator('#workspace-remote-symbol').textContent(),'Ω');assert.match(await page.locator('#workspace-local-name').textContent(),/Laptop B/);
  const input=page.locator('#workspace-slider');await input.focus();await input.press('ArrowRight');assert.equal((await actions()).at(-1).side,'connected');
  state.selectedDevice=remote;state.workspaceSide='connected';state.localWorkspace=false;state.consoleRoute='cloud';state.browserRoute='cloud';state.tabs=[{id:'site',active:true,deviceId:remote.id,url:'https://example.org',title:'Website'}];await render();
  const box=await input.boundingBox();assert(box);await page.mouse.click(box.x+box.width-12,box.y+box.height/2);assert.equal((await actions()).at(-1).side,'connected','clicking an unchanged side still returns to its workbench');
  const before=(await actions()).length;await page.mouse.move(box.x+box.width-12,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+10,box.y+box.height/2,{steps:10});await page.mouse.up();assert.equal((await actions()).length,before+1);assert.equal((await actions()).at(-1).side,'local');
  state.workspaceSide='local';state.selectedDevice=local;state.localWorkspace=true;await render();
  const old=(await actions()).length;await input.dispatchEvent('pointerdown',{pointerId:3});await input.fill('80');await input.dispatchEvent('pointercancel',{pointerId:3});assert.equal((await actions()).length,old);assert.equal(await input.inputValue(),'0');
  state.connectionDevice={...remote,id:'https://air.example/',name:'MacBook Air'};await render();assert.equal(await page.locator('#workspace-remote-symbol').textContent(),'∫');assert.equal(await page.locator('#workspace-remote-name').textContent(),'MacBook Air');
  state.connectionDevice=local;state.selectedDevice=local;state.browserContextId='local';
  state.tabs=[{id:'local-page',deviceId:'local',context:{id:'local',mode:'local'},title:'Local website',url:'https://local.example/'},{id:'connected-page',deviceId:'local',context:{id:'self-cloud',mode:'connected',target:{name:'Self'}},active:true,title:'Connected website',url:'https://cloud.example/'}];
  await render();assert.match(await page.locator('#tabs').textContent(),/Local website/);assert.doesNotMatch(await page.locator('#tabs').textContent(),/Connected website/);
  state.workspaceSide='connected';state.localWorkspace=false;state.browserContextId='self-cloud';await render();assert.doesNotMatch(await page.locator('#tabs').textContent(),/Local website/);assert.match(await page.locator('#tabs').textContent(),/Connected website/);
  state.tabs.push({id:'dev-page',deviceId:'local',context:{id:'self-dev',mode:'connected',target:{name:'Self',development:true}},title:'Development website',url:'https://dev.example/'});state.browserContextId='self-dev';await render();assert.doesNotMatch(await page.locator('#tabs').textContent(),/Connected website/);assert.match(await page.locator('#tabs').textContent(),/Development website/);
  for(const width of [750,600,400]){await page.setViewportSize({width,height:700});const fits=await page.locator('header').evaluate(n=>{const r=n.getBoundingClientRect();return [...n.children].filter(x=>getComputedStyle(x).display!=='none').every(x=>{const b=x.getBoundingClientRect();return b.left>=r.left&&b.right<=r.right+1&&b.bottom<=r.bottom+2;});});assert.equal(fits,true,'header controls must fit at '+width);}
  state.unified=false;await render();assert.equal(await page.locator('#workspace-switcher').isVisible(),false);assert.equal(await page.locator('#home').isVisible(),true);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
