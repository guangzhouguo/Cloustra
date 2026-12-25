import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it.each(['app-workspace','town-workspace'])('%s reads the catalog on open, directory change and reconnect, and stays idle between them',async fixture=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});
 await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();
  let reads=0;
  await page.route('**/api/**',route=>{
   if(new URL(route.request().url()).pathname==='/api/workspace/directory'){
    reads++;
    return route.fulfill({json:{capabilities:{directoryEvents:true},projects:[],sessions:[],sync:{available:true,note:''},observedAt:'now'}});
   }
   return route.fulfill({status:404,json:{error:'unavailable'}});
  });
  await page.clock.install();
  await page.goto(server.resolvedUrls!.local[0]+'tests/fixtures/'+fixture+'.html');
  await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).some(key=>key.includes("butler:workspace-directory")))).toBe(true);
  expect(reads).toBe(1);
  const dispatch=(expression:string)=>page.evaluate("import('/src/client/sync-events.ts').then(events=>events."+expression+")");
  await dispatch("dispatchSyncEvent({type:'session.changed',app:'codex',threadId:'other'})");
  await page.clock.runFor(21000);
  expect(reads).toBe(1);
  await dispatch("dispatchSyncEvent({type:'directory.changed'})");
  await page.clock.runFor(300);
  await expect.poll(()=>reads).toBe(2);
  await dispatch('dispatchSyncReconnect()');
  await page.clock.runFor(300);
  await expect.poll(()=>reads).toBe(3);
 }finally{await browser.close();await server.close();}
},60000);
