import {beforeAll,afterAll,it,expect} from 'vitest';
import {createServer,type Server} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChatGptBrowserHost} from '../src/server/browser/chatgpt/host.js';
let server:Server,blocked:Server,origin:string,privateOrigin:string,dir:string,host:HumanChromeHost,hits=0,restrictedPopupHits=0;
beforeAll(async()=>{
 blocked=createServer((_q,r)=>{hits++;r.end('private');});await new Promise<void>(r=>blocked.listen(0,'127.0.0.1',r));privateOrigin=`http://127.0.0.1:${(blocked.address() as {port:number}).port}`;
 server=createServer((q,r)=>{if(q.url==='/restricted-popup')restrictedPopupHits++;r.setHeader('Content-Type','text/html');if(q.url==='/escape'){r.writeHead(302,{location:privateOrigin});r.end();return;}if(q.url==='/a')r.setHeader('Set-Cookie','human=retained; Max-Age=3600; Path=/; HttpOnly');r.end(`<h1>${q.url}</h1><p>${q.headers.cookie?.includes('human=retained')?'retained':'empty'}</p><img src="${privateOrigin}/img"><a target="_blank" href="${privateOrigin}/popup">Popup</a>`);});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;dir=await mkdtemp(join(tmpdir(),'chrome-human-'));host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]});
});
afterAll(async()=>{await host?.close();for(const s of [server,blocked]){s?.closeAllConnections();await new Promise<void>(r=>s?.close(()=>r()));}await rm(dir,{recursive:true,force:true});});
it('navigates real human tabs independently and preserves native history',async()=>{
 const a=await host.createTab('human'),b=await host.createTab('human');await a.page.goto(origin+'/a');await a.page.goto(origin+'/b');await a.page.goBack();expect(await a.page.locator('h1').innerText()).toBe('/a');await a.page.goForward();expect(await a.page.locator('h1').innerText()).toBe('/b');expect(b.page.url()).toBe('about:blank');
});
it('blocks private subresources, redirects and popup targets before connecting',async()=>{
 const {page}=await host.createTab('human');await page.goto(origin+'/a');await page.getByText('Popup',{exact:true}).click();await page.goto(origin+'/escape').catch(()=>{});expect(hits).toBe(0);
});
it('shares one controlled profile with the restricted ChatGPT adapter and retains login on restart',async()=>{
 const adapter=new ChatGptBrowserHost({dataDir:dir,allowTestOrigins:[origin],host});await adapter.withPage(async page=>{await page.goto(origin+'/cookie');expect(await page.locator('p').innerText()).toBe('retained');expect(page.context().pages().length).toBeGreaterThan(1);});await adapter.close();expect((await host.createTab('human')).page.isClosed()).toBe(false);
 await host.close();host=new HumanChromeHost({dataDir:dir,allowTestOrigins:[origin]});await host.withTab((await host.createTab('human')).tabId,async p=>{await p.goto(origin+'/cookie');expect(await p.locator('p').innerText()).toBe('retained');});
});
it('keeps the eight-tab budget under simultaneous creation',async()=>{
 const limited=new HumanChromeHost({dataDir:join(dir,'limit'),allowTestOrigins:[origin]});
 try{const results=await Promise.allSettled(Array.from({length:9},()=>limited.createTab('human')));expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(8);expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);}finally{await limited.close();}
});

it('shares reserved capacity with concurrent website popups',async()=>{
 const limited=new HumanChromeHost({dataDir:join(dir,'popups'),allowTestOrigins:[origin]});
 try{const source=await limited.createTab('human'),popups:unknown[]=[];limited.onPopup=t=>popups.push(t);await source.page.goto(origin);await source.page.evaluate(()=>{for(let i=0;i<10;i++)window.open('about:blank');});await source.page.waitForTimeout(500);expect(popups.length).toBeLessThanOrEqual(7);expect(source.page.context().pages().length).toBeLessThanOrEqual(8);}
 finally{await limited.close();}
});

it('permits the first navigation of a human popup while keeping restricted adapter popups blocked',async()=>{
 const isolated=new HumanChromeHost({dataDir:join(dir,'first-popup'),allowTestOrigins:[origin]});
 try{const human=await isolated.createTab('human');await human.page.goto(origin+'/a');const popup=human.page.waitForEvent('popup');await human.page.evaluate(url=>{window.open(url,'_blank','noopener');},origin+'/permitted-popup');const child=await popup;await expect.poll(()=>child.url()).toBe(origin+'/permitted-popup');expect(await child.locator('h1').innerText()).toBe('/permitted-popup');await child.close();
  const restricted=await isolated.createTab('chatgpt');await restricted.page.goto(origin+'/a');const restrictedPopup=restricted.page.waitForEvent('popup');await restricted.page.evaluate(url=>{window.open(url,'_blank');},origin+'/restricted-popup');const denied=await restrictedPopup;await expect.poll(()=>denied.isClosed()).toBe(true);expect(hits).toBe(0);expect(restrictedPopupHits).toBe(0);
 }finally{await isolated.close();}
},15000);
