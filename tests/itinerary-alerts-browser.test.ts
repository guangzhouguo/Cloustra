import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,type Browser} from 'playwright-core';
import {createServer,type ViteDevServer} from 'vite';
import {expect,it} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {transferKey,tripPlan} from '../src/shared/trip-plan';
import type {TicketChoice} from '../src/shared/trip-services';

type Fixture=Window & {
  show:(archive:string,active?:boolean,access?:string,version?:number)=>void;
  front:(visible:boolean)=>void;
};

it('keeps price watches opt-in, scoped to a saved plan, and paused outside the visible itinerary',async()=>{
  const root=await mkdtemp(join(tmpdir(),'itinerary-alerts-'));
  let vite:ViteDevServer|undefined,browser:Browser|undefined;
  const checkedAt='2026-12-20T00:00:00.000Z',date='2026-12-20';
  const ticket:TicketChoice={checkedAt,query:{mode:'高铁',date,from:'广州南站',to:'深圳北站',people:2,bag:false},
    offer:{operator:'中国铁路',source:'去哪儿',url:'https://www.qunar.com/',date,from:'广州南',to:'深圳北',number:'G1234',depart:'15:30',arrive:'16:00',days:0,price:80,seat:'二等座'}};
  const plan=tripPlan.parse({...blankPlan(date),origin:'保密地点',version:1,people:2,legs:[
    {...newLeg('广州南站'),mode:'打车',estimate:66,travel:20,at:date+'T14:30'},
    {...newLeg('深圳北站'),at:date+'T15:30',buffer:30,travel:30,ticket},
    {...newLeg('保密住址'),mode:'公交',estimate:6,travel:20},
  ]});
  plan.legs[0].transfer={key:transferKey(plan,0,date+'T14:30'),originalTravel:15,provider:'百度',amount:66,checkedAt};
  const a='a'.repeat(64),b='b'.repeat(64);
  try{
    vite=await createServer({cacheDir:join(root,'vite'),logLevel:'silent',server:{host:'127.0.0.1',port:0,hmr:false},
      optimizeDeps:{entries:[],include:['react','react-dom/client','react/jsx-runtime','react/jsx-dev-runtime','zod','fflate','@noble/hashes/sha2.js','@noble/hashes/utils.js']}});
    await vite.listen();
    const origin='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port;
    browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
    const page=await browser.newPage({viewport:{width:390,height:850}});
    page.setDefaultTimeout(12000);
    const calls:unknown[]=[],errors:string[]=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.clock.install({time:new Date(checkedAt)});
    const html=await vite.transformIndexHtml('/alerts.html',`
      <meta name="viewport" content="width=device-width">
      <div id="app" class="trip-app"></div>
      <script type="module">
        import {createElement} from 'react';
        import {createRoot} from 'react-dom/client';
        import TripOverview from '/src/client/itinerary/TripOverview.tsx';
        import {setToken} from '/src/client/api.ts';
        import {setAppSurfaceActive} from '/src/client/app-surface-visibility.ts';
        import '/src/client/itinerary/trip-planning.css';
        setToken('fixture-token');
        const root=createRoot(document.querySelector('#app'));
        window.front=setAppSurfaceActive;
        window.show=(archive,active=true,access='local',version=1)=>root.render(createElement(TripOverview,{
          active,plan:{...${JSON.stringify(plan)},version},data:{archive,access,entries:[],serviceSearch:true,hotelSearch:true},
          search:()=>document.title='replan'
        }));
        window.show('${a}');
      </script>`);
    await page.route('**/alerts.html',r=>r.fulfill({contentType:'text/html',body:html}));
    await page.route('**/api/itinerary/services',r=>{
      calls.push(r.request().postDataJSON());
      return r.fulfill({json:{results:[{query:ticket.query,offers:[{...ticket.offer,price:60}],checkedAt,notices:[]}],
        weather:{place:'深圳',date,description:'中雨',low:15,high:21,rain:65}}});
    });
    await page.goto(origin+'/alerts.html');
    const panel=page.getByRole('region',{name:'行程提醒'}),watch=panel.getByRole('checkbox');
    await watch.waitFor();
    expect(await watch.isChecked()).toBe(false);
    expect(await panel.innerText()).toContain('下一程');
    expect(await panel.innerText()).toContain('只余 10 分钟');
    expect(await page.locator('.tp-budget').innerText()).toMatch(/地图参考价[\s\S]*手动估价/);
    expect(calls).toEqual([]);
    await watch.check();
    await panel.getByText(/降 ¥20/).waitFor();
    expect(await panel.innerText()).toContain('降水概率 65%');
    expect(calls).toEqual([{archive:a,queries:[ticket.query],hotels:[]}]);
    expect(await page.locator('.tp-total').innerText()).toContain('232');
    expect(await panel.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
    await panel.getByRole('button',{name:/重新查价/}).click();
    expect(await page.title()).toBe('replan');
    await page.evaluate(()=> (window as unknown as Fixture).front(false));
    await page.clock.fastForward(16*60000);
    expect(calls).toHaveLength(1);
    await page.evaluate(()=> (window as unknown as Fixture).front(true));
    await expect.poll(()=>calls.length).toBe(2);
    await panel.getByText(/已过期/).waitFor();
    await page.evaluate(archive=>(window as unknown as Fixture).show(archive,false),a);
    await expect.poll(()=>panel.getByRole('button',{name:/重新查价/}).isDisabled()).toBe(true);
    await page.clock.fastForward(16*60000);
    expect(calls).toHaveLength(2);
    await watch.uncheck();
    await page.clock.fastForward(16*60000);
    expect(calls).toHaveLength(2);
    await page.evaluate(archive=>(window as unknown as Fixture).show(archive),a);
    await watch.check();
    await expect.poll(()=>calls.length).toBe(3);
    await page.evaluate(archive=>(window as unknown as Fixture).show(archive),b);
    await expect.poll(()=>watch.isChecked()).toBe(false);
    await page.evaluate(archive=>(window as unknown as Fixture).show(archive,true,'local',2),a);
    await expect.poll(()=>watch.isChecked()).toBe(false);
    await page.evaluate(archive=>(window as unknown as Fixture).show(archive,true,'shared'),a);
    await watch.waitFor({state:'detached'});
    expect(calls).toHaveLength(3);
    expect(errors).toEqual([]);
  }finally{await browser?.close();await vite?.close();await rm(root,{recursive:true,force:true,maxRetries:3});}
},60000);
