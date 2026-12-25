import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';
import sharp from 'sharp';

test('address, workspace entrances, browser tabs and page directory follow system appearance both ways',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'light'});
  await page.addInitScript(()=>{window.butlerBrowser={action:async()=>{},onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const local={id:'local',local:true,name:'Laptop',available:true},remote={id:'https://host.example/',name:'Connected host',available:true,target:{id:'https://host.example/',url:'https://host.example/'}};
  const state={devices:[local,remote],brainId:remote.id,brainLabel:remote.name,selectedDevice:local,connectionDevice:remote,workspaceSide:'local',unified:true,hasLocalHost:true,localWorkspace:true,workspaceStatus:'ready',downloads:[],tabs:[{id:'local',active:true,home:true,workspace:true,deviceId:'local',url:'http://127.0.0.1/'},{id:'website',title:'Website',deviceId:'local',url:'https://website.example/'}]};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state);
  const palette=()=>page.evaluate(()=>Object.fromEntries(['html','header','#navigation','#address','#workspace-devices','#device-avatar','.tab','#pages'].map(selector=>{const css=getComputedStyle(document.querySelector(selector));return [selector,{background:css.backgroundColor,color:css.color}];})));
  await render();const day=await palette();
  const address=page.locator('#address');await address.fill('https://unfinished.example/');
  await page.emulateMedia({colorScheme:'dark'});
  assert.equal(await page.locator('html').evaluate(e=>getComputedStyle(e).colorScheme),'dark');
  const night=await palette();
  for(const selector of ['header','#navigation'])assert.notEqual(night[selector].background,day[selector].background,selector+' must follow system dark mode');
  for(const theme of [day,night])for(const selector of ['#workspace-devices','#device-avatar'])assert.equal(theme[selector].background,'rgba(0, 0, 0, 0)',selector+' blends into the titlebar');
  for(const theme of [day,night])assert.equal(theme['.tab'].background,'rgba(0, 0, 0, 0)','the background website tab blends into the themed header');
  for(const selector of ['#workspace-devices','#pages','.tab'])assert.notEqual(night[selector].color,day[selector].color,selector+' needs readable dark-mode text');
  assert.equal(await address.inputValue(),'https://unfinished.example/','appearance changes preserve the address draft');
  const image=await address.screenshot(),{data,info}=await sharp(image).removeAlpha().raw().toBuffer({resolveWithObject:true}),offset=(Math.floor(info.height/2)*info.width+8)*info.channels;
  assert.deepEqual([...data.subarray(offset,offset+3)],[21,24,30],'the focused address field must actually paint dark');
  await page.locator('#pages').focus();
  await page.emulateMedia({colorScheme:'light'});
  assert.deepEqual(await palette(),day,'every shell color must return to its original light appearance');
  assert.equal(await address.inputValue(),'https://unfinished.example/');
  await page.emulateMedia({colorScheme:'dark'});
  assert.equal((await palette())['#workspace-devices'].background,night['#workspace-devices'].background);
  state.pageDirectory={open:true,hostName:local.name,entries:[]};await render();
  assert.equal(await page.locator('#page-panel').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(21, 24, 30)');
  assert.equal(await page.locator('.page-directory-card').evaluate(e=>getComputedStyle(e).backgroundColor),'rgb(36, 41, 49)');
  state.appearance={design:'navigator',color:'light'};await render();
  assert.equal(await page.locator('html').evaluate(el=>getComputedStyle(el).colorScheme),'light');
  assert.equal((await palette()).html.background,'rgb(242, 246, 247)');
  state.appearance.color='dark';await render();
  assert.equal((await palette()).html.background,'rgb(16, 27, 32)');
  const accents=new Set();
  for(const scenery of ['river','forest','square']){
   state.appearance={design:'classic',color:'light',scenery};await render();
   assert.equal((await palette()).html.background,'rgb(245, 246, 248)');
   accents.add(await page.locator('html').evaluate(el=>getComputedStyle(el).getPropertyValue('--accent')));
  }
  assert.equal(accents.size,3);
  delete state.appearance;await render();
  assert.equal(await page.locator('html').getAttribute('data-interface-theme'),null);
  assert.deepEqual((await palette()).html,night.html);
 }finally{await browser.close();}
});
