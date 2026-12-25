import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';
test('document tabs sit beside the brain project, route selection/close, and stay scoped to their device',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async value=>window.browserActions.push(value),onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const local={id:'local',local:true,name:'本机',available:true},brain={id:'brain',name:'laptop',available:true},doc='11111111-1111-4111-8111-111111111111';
  const owner={id:'console',gateway:true,workspace:true,active:true,deviceId:'brain',documentTabs:{tabs:[{id:doc,title:'空白文档.docx',dirty:true}],activeId:doc}};
  const state={devices:[local,brain],brainId:'brain',selectedDevice:brain,connectionDevice:brain,workspaceSide:'connected',unified:true,hasLocalHost:true,localWorkspace:false,workspaceStatus:'ready',downloads:[],visibleTabIds:['console','website'],tabs:[owner,{id:'website',title:'网页',deviceId:'brain'},{id:'other',home:true,documentTabs:{tabs:[{id:doc,title:'其他设备.docx',dirty:false}],activeId:doc}}]};
  await page.evaluate(state=>window.renderBrowserState(state),state);
  assert.equal(await page.getByRole('tab',{name:'空白文档.docx 有未保存修改',exact:true}).getAttribute('aria-selected'),'true');assert.equal(await page.getByText('其他设备.docx').count(),0);
  const project=await page.locator('#workspace-devices').boundingBox(),file=await page.getByRole('tab',{name:/空白文档/}).boundingBox();assert(file.x>=project.x+project.width);assert(Math.abs(file.y-project.y)<10);
  await page.getByRole('button',{name:'关闭 空白文档.docx',exact:true}).click();await page.getByRole('tab',{name:'工作区',exact:true}).click();
  const actions=await page.evaluate(()=>window.browserActions.filter(value=>value.type==='document-tab'));assert.deepEqual(actions,[{type:'document-tab',ownerId:'console',action:'close',id:doc},{type:'document-tab',ownerId:'console',action:'select',id:null}]);
  owner.documentTabs.tabs[0].session=true;owner.documentTabs.tabs[0].detachable=true;
  await page.evaluate(state=>window.renderBrowserState(state),state);
  await page.getByRole('tab',{name:'‹ 返回会话',exact:true}).waitFor();
  const tabBox=await page.getByRole('tab',{name:/空白文档/}).boundingBox();
  await page.mouse.move(tabBox.x+12,tabBox.y+12);await page.mouse.down();await page.mouse.move(tabBox.x+90,tabBox.y+70);await page.mouse.up();
  const drag=await page.evaluate(()=>window.browserActions.at(-1));
  assert.equal(drag.action,'detach');assert.equal(drag.id,doc);assert.ok(Number.isFinite(drag.position.left));
  for(const width of [1000,600,400]){
   await page.setViewportSize({width,height:800});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  const tabs=page.locator('#tabs');
  assert.ok(await tabs.evaluate(node=>{node.scrollLeft=node.scrollWidth;return node.scrollLeft>0;}),'the tab strip scrolls at 400px');
  await page.setViewportSize({width:1000,height:800});
  assert.ok(await tabs.evaluate(node=>node.scrollWidth<=node.clientWidth),'the tabs fit at 1000px');
  state.visibleTabIds=[];await page.evaluate(state=>window.renderBrowserState(state),state);assert.equal(await page.getByRole('tablist',{name:'工作区与文档'}).count(),0);
 }finally{await browser.close();}
});
