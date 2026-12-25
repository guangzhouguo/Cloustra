import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer as httpServer,type Server} from 'node:http';
import {chromium,type Browser} from 'playwright-core';
import {createServer,type ViteDevServer} from 'vite';
import {expect,it,vi} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {lookupTravel} from '../src/server/travel/lookup';
import {digest} from '../src/server/personal/records';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import type {TicketChoice} from '../src/shared/trip-services';
import {closeTestApp} from './helpers/close-app';

vi.mock(import('../src/server/travel/lookup.js'),async original=>({...await original(),lookupTravel:vi.fn()}));

it('a local owner can opt in, leave the page, receive an alert and disable the host watch',async()=>{
  const root=await mkdtemp(join(tmpdir(),'trip-background-'));
  secureDirectory(root);
  const archive=digest('local'),date='2098-10-15';
  const ticket:TicketChoice={checkedAt:new Date().toISOString(),query:{mode:'高铁',date,from:'广州南站',to:'深圳北站',people:1,bag:false},
    offer:{operator:'中国铁路',source:'去哪儿',url:'https://www.qunar.com/',date,from:'广州南',to:'深圳北',number:'G1234',depart:'15:30',arrive:'16:00',days:0,price:80,seat:'二等座'}};
  const draft={...blankPlan(date),origin:ticket.query.from,legs:[{...newLeg(ticket.query.to),at:date+'T15:30',travel:30,ticket}]};
  const store=new Store(join(root,'state.sqlite'));
  const plan=store.itinerary.change('local',{requestId:crypto.randomUUID(),change:{kind:'save-plan',archive,plan:draft}}).plans![0];
  let vite:ViteDevServer|undefined,browser:Browser|undefined,server:Server|undefined,close:(()=>Promise<void>)|undefined;
  let finish!:()=>void;
  vi.mocked(lookupTravel).mockImplementationOnce(async()=>new Promise(resolve=>{
    finish=()=>resolve({results:[{query:ticket.query,offers:[{...ticket.offer,price:40}],checkedAt:new Date().toISOString(),notices:[]}]});
  }));
  try{
    const app=createApp({store,dataDir:root,projectRoot:root,adapter:new CodexAdapter({codexHome:join(root,'empty')}),
      token:'fixture-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('no messages');},stop:async()=>{},close:async()=>{}}});
    close=()=>closeTestApp(app);
    server=httpServer(app);await new Promise<void>(done=>server!.listen(0,'127.0.0.1',done));
    const target='http://127.0.0.1:'+(server.address() as {port:number}).port;
    const unauth=await fetch(target+'/api/itinerary/background',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'start',archive,id:plan.id,version:plan.version})});
    expect(unauth.status).toBe(403);
    vite=await createServer({cacheDir:join(root,'vite'),logLevel:'silent',server:{host:'127.0.0.1',port:0,hmr:false,proxy:{'/api':{target,changeOrigin:false}}},
      optimizeDeps:{entries:[],include:['react','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zod','fflate','@noble/hashes/sha2.js','@noble/hashes/utils.js']}});
    await vite.listen();
    const origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
    browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:390,height:850}});
    page.setDefaultTimeout(10000);
    const html=await vite.transformIndexHtml('/watch.html',`
      <meta name="viewport" content="width=device-width">
      <div id="app" class="trip-app"></div>
      <script type="module">
        import {createElement} from 'react';
        import {createRoot} from 'react-dom/client';
        import {TripAlerts} from '/src/client/itinerary/TripAlerts.tsx';
        import {schedulePlan} from '/src/shared/trip-plan.ts';
        import {setToken} from '/src/client/api.ts';
        setToken('fixture-token');
        const plan=${JSON.stringify(plan)};
        createRoot(document.querySelector('#app')).render(createElement(TripAlerts,{
          active:true,archive:'${archive}',rooms:true,plan,schedule:schedulePlan(plan)
        }));
      </script>`);
    await page.route('**/watch.html',r=>r.fulfill({contentType:'text/html',body:html}));
    await page.goto(origin+'/watch.html');
    const control=page.getByRole('checkbox',{name:/后台追价/});
    await control.waitFor();expect(await control.isChecked()).toBe(false);
    expect(lookupTravel).not.toHaveBeenCalled();
    await control.click();await expect.poll(()=>control.isChecked()).toBe(true);
    await expect.poll(()=>!!finish).toBe(true);
    await page.goto('about:blank');
    finish();
    await expect.poll(()=>store.itinerary.personal.all('local','alert').length).toBe(1);
    await page.goto(origin+'/watch.html');
    await control.waitFor();expect(await control.isChecked()).toBe(true);
    await page.getByText(/降 ¥40/).waitFor();
    await control.click();await expect.poll(()=>control.isChecked()).toBe(false);
    await page.reload();
    await control.waitFor();expect(await control.isChecked()).toBe(false);
    expect(lookupTravel).toHaveBeenCalledOnce();
  }finally{
    finish?.();await browser?.close();await vite?.close();
    if(server){server.closeAllConnections();await new Promise<void>(done=>server!.close(()=>done()));}
    await close?.();store.close();await rm(root,{recursive:true,force:true,maxRetries:3});
  }
},60000);
