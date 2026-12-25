import {beforeAll,afterAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';
import {readFile} from 'node:fs/promises';
let server:ViteDevServer,browser:Browser,origin:string,source:string;
beforeAll(async()=>{
 server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;
 source=await readFile('native/desktop/console-preload.cjs','utf8');browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();});
async function open(allowed=true){
 const page=await browser.newPage({viewport:{width:1244,height:875},hasTouch:true});
 const target=origin+'/tests/fixtures/legacy-console-layout.html';
 await page.addInitScript(({source,target,allowed})=>{
  // The real preload, with only Electron IPC replaced by an inert test bridge.
  new Function('require','process',source)(()=>({contextBridge:{exposeInMainWorld(){}},ipcRenderer:{}}),{isMainFrame:allowed,argv:['--cloustra-console-url='+target]});
 },{source,target,allowed});
 await page.goto(target);return page;
}
it('repairs an older paired host locally without moving focus, caret or page scroll',async()=>{
 const page=await open();try{
  const composer=page.locator('.codex-composer-wrap'),input=page.getByRole('textbox',{name:'消息草稿'});
  const gap=()=>composer.evaluate(el=>innerHeight-el.getBoundingClientRect().bottom);
  await page.locator('.connection').evaluate(el=>el.remove());await expect.poll(gap).toBe(0);
  const before=await input.boundingBox();await input.click();expect((await input.boundingBox())!.y).toBe(before!.y);
  await input.fill('保留草稿');await input.evaluate(el=>(el as HTMLTextAreaElement).setSelectionRange(2,2));
  for(const height of [1000,700]){await page.setViewportSize({width:1244,height});await expect.poll(gap).toBe(0);}
  expect(await input.evaluate(el=>({focused:el===document.activeElement,text:(el as HTMLTextAreaElement).value,caret:(el as HTMLTextAreaElement).selectionStart,scroll:document.scrollingElement!.scrollTop}))).toEqual({focused:true,text:'保留草稿',caret:2,scroll:0});
  await page.evaluate(()=>{document.documentElement.dataset.mobileKeyboard='true';});
  expect(await composer.evaluate(el=>getComputedStyle(el).paddingBottom)).toBe('0px');
 }finally{await page.close();}
},30000);
it('does not repair subframes or replace a modern host geometry owner',async()=>{
 const page=await open(false);try{
  await page.locator('.connection').evaluate(el=>el.remove());
  expect(await page.locator('style[data-cloustra-console-layout]').count()).toBe(0);
  expect(await page.locator('.codex-composer-wrap').evaluate(el=>innerHeight-el.getBoundingClientRect().bottom)).toBe(160);
 }finally{await page.close();}
 const modern=await open();try{
  await modern.locator('.office-desktop').evaluate(el=>{(el as HTMLElement).dataset.fitViewport='observed';});
  await modern.locator('.connection').evaluate(el=>el.remove());
  await modern.setViewportSize({width:1244,height:900});
  await modern.evaluate(()=>new Promise(requestAnimationFrame));
  expect(await modern.locator('.office-inline-session').evaluate(el=>(el as HTMLElement).style.height)).toBe('715px');
 }finally{await modern.close();}
},30000);

it('leaves a CSS-sized host in control even when it has no viewport marker',async()=>{
 const page=await open();
 try{
  const panels=page.locator('.office-scaled-space,.office-desktop-plane,.office-inline-session');
  await panels.evaluateAll(elements=>elements.forEach(element=>(element as HTMLElement).style.removeProperty('height')));
  await page.locator('.connection').evaluate(element=>element.remove());
  await page.setViewportSize({width:1244,height:900});
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  expect(await panels.evaluateAll(elements=>elements.map(element=>(element as HTMLElement).style.height))).toEqual(['','','']);
 }finally{await page.close();}
},30000);
