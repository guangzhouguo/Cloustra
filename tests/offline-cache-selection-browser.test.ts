import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it.each([false,true])('restores selected history while preserving a newer compact snapshot (newer quick copy: %s)',async newerQuick=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;
    await page.route('**/cache-seed',route=>route.fulfill({contentType:'text/html',body:'<html><body>Cache fixture</body></html>'}));
    await page.route('**/api/**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic offline host'})}));
    await page.goto(origin+'/cache-seed');
    const compact=await page.evaluate(`(async()=>{
      const cache=await import('/src/client/offline-sessions.ts');
      const {offlineSession}=await import('/src/client/cloud-session.ts');
      const detail=(id,text)=>({...offlineSession({id,title:'Cached session'}),observedAt:'2026-10-20T00:00:00Z',session:{...offlineSession({id,title:'Cached session'}).session,stateSource:'native'},items:[{id:'reply',role:'assistant',kind:'message',text,timestamp:null}]});
      const id='01999999-1111-7111-8111-111111111111';
      await cache.rememberOfflineSession(detail(id,'Offline original opening\\n'+'x'.repeat(200000)+'\\nOffline ending'));
      for(let i=0;i<40;i++)await cache.rememberOfflineSession(detail('0000-'+i,'x'.repeat(200000)));
      if(${newerQuick})localStorage.setItem('butler:offline-sessions:v2',JSON.stringify({at:Date.now(),entries:[{...detail(id,'Newer offline reply'),observedAt:'2026-10-21T00:00:00Z',coverage:'partial'}]}));
      return (await cache.readOfflineSessionsPersistent())[id].items.some(item=>item.text.includes('Offline original opening'));
    })()`);
    expect(compact).toBe(false);
    await page.goto(origin+'/tests/fixtures/history-pages.html');
    const wanted=newerQuick?'Newer offline reply':'Offline original opening';
    const opening=async()=>(await page.locator('[data-conversation-key]').first().textContent())?.slice(0,100);
    await expect.poll(opening,{timeout:10000}).toContain(wanted);
    await page.waitForTimeout(100);expect(await opening()).toContain(wanted);
  }finally{await browser.close();await server.close();}
},30000);
