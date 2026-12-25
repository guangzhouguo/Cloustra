import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';
import {mkdir} from 'node:fs/promises';
test('the shell shows a contextual install button, submits its bound URL and fits narrow windows',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.addInitScript(()=>{window.browserActions=[];window.butlerBrowser={action:async value=>window.browserActions.push(value),onAddress(){},onState(fn){window.renderBrowserState=fn;}};});
  await page.goto(pathToFileURL(fileURLToPath(new URL('../shell.html',import.meta.url))).href);
  const url='https://chromewebstore.google.com/detail/example/'+'a'.repeat(32),state={devices:[],unified:false,hasLocalHost:false,downloads:[],tabs:[{id:'store',active:true,url,title:'Example extension'}],storeExtension:{tabId:'store',url,id:'a'.repeat(32),mode:'install',busy:false,message:''}};
  await page.evaluate(state=>window.renderBrowserState(state),state);
  const install=page.getByRole('button',{name:'安装到云舱',exact:true});await install.click();assert.deepEqual(await page.evaluate(()=>window.browserActions.at(-1)),{type:'install-store-extension',tabId:'store',url});
  for(const width of [1440,800,650,400]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal overflow at '+width);}
  await page.setViewportSize({width:1440,height:900});await mkdir('.local/plugin-center',{recursive:true});await page.screenshot({path:'.local/plugin-center/store-one-click-shell.png'});
  state.storeExtension.busy=true;await page.evaluate(state=>window.renderBrowserState(state),state);assert.equal(await page.getByRole('button',{name:'正在安装…',exact:true}).isDisabled(),true);
  state.storeExtension.busy=false;state.storeExtension.mode='installed';await page.evaluate(state=>window.renderBrowserState(state),state);assert.equal(await page.getByRole('button',{name:'已安装',exact:true}).isDisabled(),true);
  state.storeExtension.mode='enable';await page.evaluate(state=>window.renderBrowserState(state),state);await page.getByRole('button',{name:'启用扩展',exact:true}).click();
  state.storeExtension.tabId='stale-tab';await page.evaluate(state=>window.renderBrowserState(state),state);assert.equal(await page.locator('#install-store-extension').isHidden(),true);
 }finally{await browser.close();}
});
