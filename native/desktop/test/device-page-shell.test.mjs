import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';
test('page directory keeps device groups, targets, and ordinary page navigation across renders',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1160,height:800}});
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async value=>window.browserActions.push(value),onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const air={id:'local',key:'a',local:true,name:'Air',available:true},mini={id:'mini',key:'m',name:'Mac mini',available:true};
  const web={id:'web',active:true,title:'控制台首页',deviceId:'local',url:'https://example.org/'};
  const item={id:'1:shared:p',deviceKey:'a',title:'控制台首页',deviceName:'Air',originName:'Mac mini',site:'https://example.org',shared:true,online:true,original:true,openable:true,moved:true,canReturn:true,originId:'mini',targets:[{id:'mini',name:'Mac mini'},{id:'endpoint',name:'Laptop'},{id:'desktop',name:'Desktop'}]};
  const state={devices:[air,mini],selectedDevice:air,workspaceSide:'local',unified:true,devicesEnabled:true,hasLocalHost:true,localWorkspace:true,workspaceStatus:'ready',downloads:[],tabs:[web],canReturnToWorkspace:true,pageDirectory:{open:true,devices:[air,mini],entries:[item,{...item,id:'2',profile:'daily',targets:[],canReturn:false,deviceKey:'m',deviceName:'Mac mini',title:'登录任务',moved:false,original:false,group:'host'}]}};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state);
  await render();
  assert.equal(await page.locator('#page-list h3').count(),2);
  assert.match(await page.locator('#page-list').innerText(),/原属 Mac mini.*当前 Air/);
  const select=page.locator('#page-list select');
  await select.selectOption('endpoint');
  assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'page-send',id:item.id,destination:'endpoint'});
  assert.equal(await page.getByRole('button',{name:'发送',exact:true}).count(),0);
  await page.getByRole('button',{name:'返回原设备'}).click();
  await page.getByRole('button',{name:'接管到本机'}).click();
  assert.deepEqual(await page.evaluate(()=>window.browserActions.slice(-3)),[{type:'page-send',id:item.id,destination:'endpoint'},{type:'page-send',id:item.id,destination:'origin'},{type:'page-open',id:'2'}]);
  item.targets=item.targets.slice(0,2);await render();
  assert.deepEqual(await select.locator('option').allTextContents(),['发送到设备…','Laptop']);
  await select.selectOption('endpoint');
  assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'page-send',id:item.id,destination:'endpoint'});
  assert.equal(await page.getByRole('button',{name:'发送到 Mac mini'}).count(),0);
  for(const width of [900,480]){
   await page.setViewportSize({width,height:800});
   assert.ok(await page.locator('#page-panel').evaluate(e=>e.scrollWidth<=e.clientWidth));
  }
  await page.setViewportSize({width:1160,height:800});
  const search={...item,deviceKey:'m',deviceName:'Mac mini',openedOn:'Air',title:'搜索',originName:'Mac mini',group:'current',moved:false,
   targets:[{id:'mini',name:'Mac mini'},{id:'other',name:'Desktop'}]};
  state.pageDirectory.entries=[search];await render();
  assert.match(await page.locator('#page-list h3').first().innerText(),/0 个网页/);
  assert.match(await page.locator('#page-list h3').last().innerText(),/1 个网页/);
  assert.match(await page.locator('#page-list article').innerText(),/网络归属 Mac mini · 在 Air 打开/);
  assert.doesNotMatch(await page.locator('#page-list article').innerText(),/本机网页/);
  assert.deepEqual(await page.locator('#page-list option').allTextContents(),['发送到设备…','Mac mini','Desktop']);
  await page.getByRole('button',{name:'切换',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'page-open',id:item.id});
  assert.equal(await page.locator('#task-bar').count(),0);
 }finally{await browser.close();}
});

test('web tabs and the background page directory retain session return and Hub',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(3000);
  await page.addInitScript(()=>{window.actions=[];window.butlerBrowser={action:async value=>window.actions.push(value.type),onAddress(){},onState(fn){window.showState=fn;}};});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const device={id:'local',key:'local',name:'Ubuntu',local:true,available:true};
  const state={unified:true,devicesEnabled:true,hasLocalHost:true,deviceNavigationReady:true,selectedDevice:device,devices:[device],downloads:[],localWorkspace:true,workspaceStatus:'ready'};
  const pages=page.getByRole('button',{name:'后台网页',exact:true});
  const back=page.getByRole('button',{name:'返回会话',exact:true});
  const settings=page.getByRole('button',{name:'枢纽',exact:true});
  for(const [width,workspace,open] of [[1280,false,false],[1280,false,true],[800,false,true],[800,true,true]]){
   await page.setViewportSize({width,height:720});
   await page.evaluate(s=>window.showState(s),{...state,canReturnToWorkspace:!workspace,workspaceActive:workspace,
    tabs:[{id:'current',deviceId:'local',active:true,workspace,title:'新标签页',url:'about:blank'}],
    pageDirectory:{open,devices:[device],entries:[]}});
   assert.equal(await page.locator('#page-panel').isVisible(),open);
   for(const id of ['social','workspace-tools','devices-town'])assert.equal(await page.locator('#'+id).isVisible(),false,id);
   assert.ok(await pages.isVisible());
   assert.ok((await pages.boundingBox()).x<(await settings.boundingBox()).x);
   for(const button of [back,pages,settings])await button.click();
   assert.deepEqual(await page.evaluate(()=>window.actions.slice(-3)),['return-workspace','pages','devices-workspace']);
  }
 }finally{await browser.close();}
});
test('conference offers a session return and the hall offers the retained conference',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1080,height:720}});
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async value=>window.browserActions.push(value),onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const state={devices:[],unified:true,downloads:[],tabs:[],socialOpen:true,conferenceActive:true,socialURL:'https://cloud.example/social/conferences/001234567'};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state);
  await render();
  assert.ok(await page.getByRole('button',{name:'返回会话'}).isVisible());
  await page.locator('#return-workspace').click();
  state.socialURL='https://cloud.example/social/';
  await render();
  await page.getByRole('button',{name:'返回会议',exact:true}).click({timeout:2000});
  assert.deepEqual(await page.evaluate(()=>window.browserActions.slice(-2)),[{type:'return-workspace'},{type:'resume-conference'}]);
  state.conferenceActive=false;
  await render();
  assert.equal(await page.getByRole('button',{name:'返回会议'}).count(),0);
  assert.equal(await page.locator('#task-bar').count(),0);
 }finally{await browser.close();}
});

test('shell switches language without changing device names, titles, or actions',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:960,height:720}});
  await page.addInitScript(()=>{
   window.actions=[];
   window.butlerBrowser={action:async value=>window.actions.push(value.type),onAddress(){},onState(fn){window.showState=fn;}};
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const local={id:'local',key:'local',name:'设置',local:true,available:true};
  const state={devices:[local],selectedDevice:local,localWorkspace:true,hasLocalHost:true,
   unified:true,devicesEnabled:true,deviceNavigationReady:true,downloads:[],canReturnToWorkspace:true,
   tabs:[{id:'page',active:true,deviceId:local.id,title:'我的城镇',url:'https://example.org/'}]};
  const render=language=>page.evaluate(s=>window.showState(s),{...state,language});
  await render('en');
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.equal(await page.locator('#workspace-device-name').textContent(),'Local · 设置');
  assert.equal(await page.locator('.work-web-tab button').first().textContent(),'我的城镇');
  assert.equal(await page.locator('#pages').textContent(),'Background tabs');
  await page.getByRole('button',{name:'Hub',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.actions.at(-1)),'devices-workspace');
  await render('zh-CN');
  assert.equal(await page.locator('#devices-workspace').getAttribute('title'),'枢纽');
  assert.equal(await page.locator('#pages').textContent(),'后台网页');
 }finally{await browser.close();}
});

test('Post Office follows regular device sections, with scoped send choices even for a single live receiver',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1120,height:800}});
  page.setDefaultTimeout(2500);
  await page.addInitScript(()=>{window.actions=[];window.butlerBrowser={action:async v=>window.actions.push(v),onAddress(){},onState(fn){window.showState=fn;}};});
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const local={id:'a',key:'a',name:'Air',local:true,available:true},mini={id:'m',key:'m',name:'Mini',available:true};
  const state={devices:[local,mini],selectedDevice:local,unified:true,hasLocalHost:true,localWorkspace:true,downloads:[],tabs:[],devicesEnabled:true,
   pageDirectory:{open:true,devices:[local,mini],entries:[]}};
  const mail={id:'m:shared:g',deviceKey:'m',title:'Inbox',site:'https://mail.google.com',group:'background',kind:'background',shared:true,postOffice:true,
   destinations:[{name:'Air',id:'dest'},{name:'Office',id:'',unavailable:'offline'},{name:'Laptop',id:'',unavailable:'disconnected'},{name:'LabMBP',id:'connect:desk',connect:true}]};
  const ordinary={...mail,id:'m:shared:g2',postOffice:false,title:'Manual Gmail'};
  state.pageDirectory.entries=[mail,ordinary,{...mail,id:'a:shared:q',deviceKey:'a',title:'QQ mail',site:'https://wx.mail.qq.com',destinations:[]}];
  const render=language=>page.evaluate(s=>window.showState(s),{...state,language});
  await render('zh-CN');
  const post=page.locator('#page-list > .page-mail:last-child');
  assert.equal(await post.locator('article').count(),2);
  assert.deepEqual(await page.locator('#page-list > .page-device article strong').allTextContents(),['Manual Gmail']);
  assert.match(await page.locator('#page-status').innerText(),/2 台设备 · 1 个网页 · 邮局 2/);
  assert.deepEqual(await post.locator('h3').allInnerTexts().then(rows=>rows.map(t=>t.split(/\s/)[0])),['Air','Mini']);
  assert.equal(await post.getByRole('button',{name:'在本机打开'}).count(),2);
  const select=post.locator('select');
  assert.deepEqual(await select.locator('option').allTextContents(),['发送到设备…','Air','Office · 离线','Laptop · 未连接到 Mini 的网页服务','LabMBP · 连接后发送']);
  assert.equal(await select.locator('option:disabled').count(),2);
  await select.selectOption('connect:desk');
  assert.deepEqual(await page.evaluate(()=>window.actions.at(-1)),{type:'page-send',id:mail.id,destination:'connect:desk'});
  await select.selectOption('dest');
  assert.deepEqual(await page.evaluate(()=>window.actions.at(-1)),{type:'page-send',id:mail.id,destination:'dest'});
  for(const width of [1120,390]){
   await page.setViewportSize({width,height:800});
   await render('en');
   assert.equal(await post.getByRole('heading',{name:/Post Office/}).count(),1);
   assert.match(await select.innerText(),/Offline/);
   assert.match(await select.innerText(),/LabMBP · Connect and send/);
   assert.match(await select.innerText(),/Laptop · Not connected to the tab service on Mini/);
   assert.match(await page.locator('#page-status').innerText(),/2 devices · 1 tab · Post Office 2/);
   assert.doesNotMatch(await post.innerText(),/[\u4e00-\u9fff]/);
   assert.ok(await page.locator('#page-panel').evaluate(e=>e.scrollWidth<=e.clientWidth));
  }
  state.pageDirectory.entries=[ordinary];
  await render('zh-CN');
  assert.equal(await page.locator('.page-mail').count(),0);
 }finally{await browser.close();}
});
