import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';
import sharp from 'sharp';
import {readCompletedCrop} from './screenshot-test-display.mjs';

const browserOptions=process.env.BUTLER_TEST_CHROME_EXECUTABLE?{headless:true,executablePath:process.env.BUTLER_TEST_CHROME_EXECUTABLE}:{headless:true,channel:'chrome'};

test('screenshot toolbar and preview support capture, copy, save cancellation, errors and Escape',async()=>{
 const browser=await chromium.launch(browserOptions);
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.addInitScript(()=>{window.actions=[];window.butlerBrowser={action:async value=>window.actions.push(value),onAddress(){},onState(fn){window.renderState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const state={devices:[],downloads:[],tabs:[{id:'page',active:true,url:'https://example.test/',title:'Example'}],screenshotAvailable:false,systemScreenshot:true};
  await page.evaluate(state=>window.renderState(state),state);const button=page.getByRole('button',{name:'截图',exact:true});assert.equal(await button.isDisabled(),true);
  state.screenshotAvailable=true;await page.evaluate(state=>window.renderState(state),state);await button.click();assert.deepEqual(await page.evaluate(()=>window.actions.at(-1)),{type:'screenshot'});
  state.systemScreenshot=false;await page.evaluate(state=>window.renderState(state),state);assert.equal(await button.isDisabled(),true);assert.match(await button.getAttribute('title'),/重新打开云舱/);state.systemScreenshot=true;await page.evaluate(state=>window.renderState(state),state);
  for(const width of [1280,650,400]){await page.setViewportSize({width,height:800});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'toolbar fits at '+width);}
  const png=await sharp({create:{width:640,height:360,channels:3,background:'#376e5e'}}).png().toBuffer();
  const preview=await browser.newPage({viewport:{width:920,height:720}});
  await preview.addInitScript(dataURL=>{window.calls=[];window.cloustraScreenshot={action:async action=>{window.calls.push(action);if(action==='state')return {canSelectRegion:true,dataURL,title:'<img onerror="window.injected=true">'};return window.nextResult??{message:'已复制图片'};}};},'data:image/png;base64,'+png.toString('base64'));
  await preview.goto(pathToFileURL(fileURLToPath(new URL('../screenshot.html',import.meta.url))).href);
  await preview.getByRole('button',{name:'全选',exact:true}).click();
  await preview.keyboard.press(process.platform==='darwin'?'Meta+c':'Control+c');
  assert.deepEqual(await preview.evaluate(()=>window.calls.at(-1)),{action:'copy',rect:{x:0,y:0,width:640,height:360}});
  await preview.getByRole('button',{name:'复制图片',exact:true}).click();assert.deepEqual(await preview.evaluate(()=>window.calls.at(-1)),{action:'copy',rect:{x:0,y:0,width:640,height:360}});assert.match(await preview.locator('#status').textContent(),/已复制/);assert.equal(await preview.evaluate(()=>window.injected),undefined);
  await preview.evaluate(()=>window.nextResult={canceled:true});await preview.getByRole('button',{name:'保存 PNG…',exact:true}).click();assert.match(await preview.locator('#status').textContent(),/已取消保存/);assert.equal(await preview.getByRole('button',{name:'保存 PNG…',exact:true}).isDisabled(),false);
  await preview.evaluate(()=>window.nextResult={error:'保存失败，请重试。'});await preview.getByRole('button',{name:'保存 PNG…',exact:true}).click();assert.match(await preview.locator('#status').textContent(),/保存失败/);
  for(const width of [920,650,520]){await preview.setViewportSize({width,height:540});assert.equal(await preview.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
  await preview.keyboard.press('Escape');assert.equal(await preview.evaluate(()=>window.calls.at(-1)),'close');
 }finally{await browser.close();}
});

test('scaled screenshot selection supports drawing, all resize handles, dragging, keyboard adjustment and completion',async()=>{
 const browser=await chromium.launch(browserOptions);
 try{
  const page=await browser.newPage({viewport:{width:920,height:720},deviceScaleFactor:2});
  const png=await sharp({create:{width:1600,height:900,channels:3,background:'#124f86'}}).png().toBuffer();
  await page.addInitScript(dataURL=>{window.calls=[];window.cloustraScreenshot={action:async request=>{window.calls.push(request);return request==='state'?{canSelectRegion:true,dataURL,title:'区域调整测试'}:{message:'已复制选区'};}};},'data:image/png;base64,'+png.toString('base64'));
  await page.goto(pathToFileURL(fileURLToPath(new URL('../screenshot.html',import.meta.url))).href);
  const surface=page.locator('#selection-surface'),selected=page.locator('#selection');
  await page.getByRole('button',{name:'全选',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'复制图片',exact:true}).isDisabled(),true);
  const rect=()=>selected.evaluate(element=>element.hidden?null:Object.fromEntries(['x','y','width','height'].map(key=>[key,Number(element.dataset[key])])));
  async function drag(from,to){await page.mouse.move(from.x,from.y);await page.mouse.down();await page.mouse.move(to.x,to.y,{steps:4});await page.mouse.up();}
  async function coordinates(x,y){const box=await surface.boundingBox();return {x:box.x+x/1600*box.width,y:box.y+y/900*box.height};}
  async function draw(region,reverse=false){
   await page.getByRole('button',{name:'全选',exact:true}).click();await page.getByRole('button',{name:'重新框选',exact:true}).click();
   const a=await coordinates(region.x,region.y),b=await coordinates(region.x+region.width,region.y+region.height);
   await drag(reverse?b:a,reverse?a:b);
  }
  const initial={x:400,y:250,width:500,height:300};
  await draw(initial,true);assert.deepEqual(await rect(),initial,'reverse dragging selects original pixels');
  await drag(await coordinates(650,400),await coordinates(700,440));assert.deepEqual(await rect(),{...initial,x:450,y:290});
  await page.keyboard.press('ArrowRight');await page.keyboard.press('Shift+ArrowDown');assert.deepEqual(await rect(),{...initial,x:451,y:300});
  await page.getByRole('button',{name:'调整右边',exact:true}).focus();await page.keyboard.press('ArrowRight');assert.equal((await rect()).width,501);
  const adjustments=[['nw',-20,-20,{x:380,y:230,width:520,height:320}],['n',0,-20,{...initial,y:230,height:320}],['ne',20,-20,{...initial,y:230,width:520,height:320}],['e',20,0,{...initial,width:520}],['se',20,20,{...initial,width:520,height:320}],['s',0,20,{...initial,height:320}],['sw',-20,20,{...initial,x:380,width:520,height:320}],['w',-20,0,{...initial,x:380,width:520}]];
  for(const [handle,dx,dy,expected] of adjustments){
   await draw(initial);const box=await page.locator('[data-handle="'+handle+'"]').boundingBox(),bounds=await surface.boundingBox(),from={x:box.x+box.width/2,y:box.y+box.height/2};
   await drag(from,{x:from.x+dx/1600*bounds.width,y:from.y+dy/900*bounds.height});assert.deepEqual(await rect(),expected,handle+' adjusts the correct edges');
  }
  await draw(initial);await drag(await coordinates(650,400),{x:1,y:1});assert.deepEqual(await rect(),{...initial,x:0,y:0},'moving outside the image clamps the selection');
  await draw(initial);
  for(const width of [650,520,920]){await page.setViewportSize({width,height:540});assert.deepEqual(await rect(),initial,'window resizing preserves original pixel coordinates');assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);}
  await page.getByRole('button',{name:'复制图片',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),{action:'copy',rect:initial});
  await page.getByRole('button',{name:'保存 PNG…',exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),{action:'save',rect:initial});
  await page.mouse.click((await coordinates(600,400)).x,(await coordinates(600,400)).y,{button:'right'});assert.equal(await rect(),null,'right click clears the selection');
  await draw(initial);await selected.focus();await page.keyboard.press('Enter');assert.deepEqual(await page.evaluate(()=>window.calls.slice(-2)),[{action:'copy',rect:initial},'close']);
  await draw(initial);const center=await coordinates(650,400);await page.mouse.dblclick(center.x,center.y);assert.deepEqual(await page.evaluate(()=>window.calls.slice(-2)),[{action:'copy',rect:initial},'close']);
 }finally{await browser.close();}
});

test('a running older desktop asks to reopen before accepting region operations',async()=>{
 const browser=await chromium.launch(browserOptions);
 try{
  const page=await browser.newPage();await page.addInitScript(()=>{window.cloustraScreenshot={action:async()=>({title:'旧版截图'})};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../screenshot.html',import.meta.url))).href);
  assert.match(await page.locator('#status').textContent(),/重新打开云舱/);
  assert.equal(await page.getByRole('button',{name:'复制图片',exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'全选',exact:true}).isDisabled(),true);
 }finally{await browser.close();}
});

test('the current screen starts fully selected, can be redrawn directly, and exports the adjusted rectangle',async()=>{
 const browser=await chromium.launch(browserOptions);
 try{
  const png=await sharp({create:{width:1280,height:800,channels:3,background:'#124f86'}}).png().toBuffer();
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.addInitScript(dataURL=>{window.calls=[];window.cloustraScreenshot={action:async request=>{window.calls.push(request);return request==='state'?{phase:'crop',system:true,overlay:true,canSelectRegion:true,selectAll:true,dataURL,title:'电脑屏幕'}:{message:'已复制'};}};},'data:image/png;base64,'+png.toString('base64'));
  await page.goto(pathToFileURL(fileURLToPath(new URL('../screenshot.html',import.meta.url))).href);
  await page.getByRole('button',{name:'复制图片',exact:true}).click();assert.deepEqual(await page.locator('#capture-stage').boundingBox(),{x:0,y:0,width:1280,height:800});assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),{action:'copy',rect:{x:0,y:0,width:1280,height:800}});
  assert.equal(await page.getByRole('button',{name:'应用窗口',exact:true}).count(),0);
  assert.equal(await page.evaluate(readCompletedCrop),null,'the default full screen is not a completed crop');
  await page.mouse.move(220,200);await page.mouse.down();await page.mouse.move(600,500);
  assert.equal(await page.evaluate(readCompletedCrop),null,'the selection is still being drawn');
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(readCompletedCrop),{x:220,y:200,width:380,height:300});
  await page.mouse.move(600,350);await page.mouse.down();await page.mouse.move(640,350);await page.mouse.up();
  await page.getByRole('button',{name:'复制图片',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)),{action:'copy',rect:{x:220,y:200,width:420,height:300}});
 }finally{await browser.close();}
});
