import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';

test('address drafts and toolbar height survive simultaneous upload and download progress',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async(value)=>window.browserActions.push(value),onAddress(){},onDownloadProgress(fn){window.renderDownloadProgress=fn;},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const state={devices:[],downloads:[],tabs:[{id:'fixture',active:true,title:'Fixture',url:'https://fixture.example/first'}]};
  const render=()=>page.evaluate(s=>window.renderBrowserState(s),state);
  await render();const address=page.locator('#address');await address.fill('https://fixture.example/draft');
  state.tabs[0].url='https://fixture.example/background-update';await render();assert.equal(await address.inputValue(),'https://fixture.example/draft','background reports must preserve unfinished input');
  await address.press('Enter');assert.equal((await page.evaluate(()=>window.browserActions)).at(-1).value,'https://fixture.example/draft');
  state.tabs[0].url='https://fixture.example/redirected';await render();assert.equal(await address.inputValue(),state.tabs[0].url,'submitted input must follow the actual destination, even when this renderer retains the address element as activeElement');
  await address.fill('unfinished new draft');await render();assert.equal(await address.inputValue(),'unfinished new draft');
  const progress=page.locator('#console-download-progress');
  await render();assert.equal(await progress.isVisible(),false);
  const toolbarHeight=(await page.locator('#navigation').boundingBox()).height;
  await page.evaluate(()=>window.renderDownloadProgress([{name:'archive.zip',percent:98}]));
  assert.equal(await progress.isVisible(),true);
  assert.equal(await progress.textContent(),'下载 98%');
  assert.equal(await progress.getAttribute('title'),'archive.zip · 98%');
  await page.evaluate(()=>window.renderDownloadProgress([{name:'archive.zip',percent:98},{kind:'upload',name:'image.png',percent:32}]));
  assert.equal(await progress.textContent(),'上传 32% · 下载 98%');
  assert.match(await progress.getAttribute('title'),/image\.png · 上传 32%/);
  assert.equal((await page.locator('#navigation').boundingBox()).height,toolbarHeight);
  assert.equal(await address.inputValue(),'unfinished new draft');
  await page.evaluate(()=>window.renderDownloadProgress([]));assert.equal(await progress.isVisible(),false);
 }finally{await browser.close();}
});
