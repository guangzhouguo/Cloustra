import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from '../../../node_modules/playwright-core/index.mjs';

test('an extension listing opens as a regular website in the address bar',async()=>{
 const browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
 try{
  const page=await browser.newPage();
  await page.addInitScript(()=>{
   window.butlerBrowser={action:async value=>{window.lastAction=value;},onAddress(){},onState(fn){window.renderBrowserState=fn;}};
  });
  await page.goto(new URL('../shell.html',import.meta.url).href);
  const url='https://chromewebstore.google.com/detail/example/'+'a'.repeat(32);
  await page.evaluate(url=>window.renderBrowserState({devices:[],downloads:[],tabs:[{id:'site',active:true,url,title:'Example'}]}),url);
  const address=page.locator('#address');
  assert.equal(await address.inputValue(),url);
  assert.equal(await page.getByRole('button',{name:'安装到云舱',exact:true}).count(),0);
  await address.fill('https://example.org/');
  await address.press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.lastAction),{type:'navigate',value:'https://example.org/'});
 }finally{await browser.close();}
});
