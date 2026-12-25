import {it,expect} from 'vitest';
import {mkdir,writeFile} from 'node:fs/promises';
import {realDailyChrome} from './helpers/real-daily-chrome';
import {dailyChromeUi} from './helpers/daily-chrome-ui';
import {streamingSite} from './fixtures/daily-chrome/streaming-site';

/** Explicit benchmark, not a deterministic CI speed assertion. Both browsers
 * run on this Mac; epoch clocks share the OS clock. This is loopback HTTP,
 * never described as a measured phone/cloud/DataChannel result. */
it.skipIf(process.env.BUTLER_DAILY_LATENCY!=='1')('records five actual native-source/production-renderer samples per page and source visibility',async()=>{
 const real=await realDailyChrome({headless:process.env.BUTLER_DAILY_LATENCY_HEADED!=='1'}),site=await streamingSite(),ui=await dailyChromeUi(real.service),receiver=await real.context.newPage();
 const records:unknown[]=[];
 try{
  await real.context.addInitScript(()=>{
   const now=()=>performance.timeOrigin+performance.now();
   const measure=()=>{const local=location.hostname==='127.0.0.1'?document.querySelector('#first,#child-content,#search'):undefined,publicMatch=location.hostname==='tv.cctv.com'?[...document.querySelectorAll('a')].find(n=>n.textContent?.trim()==='首页'&&n.getClientRects().length):location.hostname==='arxiv.org'?[...document.querySelectorAll('h1')].find(n=>n.textContent?.includes('General Relativity and Quantum Cosmology')):undefined;const el=local??publicMatch;if(el&&!(window as any).__sourceMarker)(window as any).__sourceMarker=now();};
   new MutationObserver(measure).observe(document,{childList:true,subtree:true});measure();
  });
  await receiver.setViewportSize({width:390,height:844});
  await receiver.goto(ui.origin+'/tests/fixtures/daily-chrome-integrated.html');
  await receiver.waitForFunction(()=>(window as any).fixtureReady);
  let frame=receiver.frames().find(f=>f!==receiver.mainFrame())!;
  const cases=process.env.BUTLER_DAILY_PUBLIC_LATENCY==='1'?[['https://tv.cctv.com/','a','首页'],['https://arxiv.org/list/gr-qc/new','h1','General Relativity and Quantum Cosmology']]:[['/slow','#first',''],['/child','#child-content',''],['/form','#search','']];
  for(const visibility of ['background','foreground'] as const)for(const [path,selector,marker]of cases)for(let repeat=0;repeat<5;repeat++){
   const events:Array<{sourceId:string;at:number;event:any}>=[],off=real.bridge.onEvent((sourceId,event)=>events.push({sourceId,at:Date.now(),event}));
   let selected='';
   try{
    if(marker){await receiver.reload();await receiver.waitForFunction(()=>(window as any).fixtureReady);frame=receiver.frames().find(f=>f!==receiver.mainFrame())!;}
    const stamp=marker||crypto.randomUUID(),url=path.startsWith('https:')?path:site.origin+path+'?bench='+stamp;
    await frame.evaluate(({selector,stamp})=>{(window as any).__receiverMarker=0;const watch=()=>{const current=[...document.querySelectorAll(selector)].find(n=>((n as HTMLInputElement).value??n.textContent??'').includes(stamp)&&n.getClientRects().length);if(current){requestAnimationFrame(()=>{if(!(window as any).__receiverMarker)(window as any).__receiverMarker=performance.timeOrigin+performance.now();});}else requestAnimationFrame(watch);};watch();},{selector,stamp});
    const started=Date.now();
    await receiver.evaluate(url=>{void (window as any).openDaily(url);},url);
    await expect.poll(async()=>receiver.evaluate(()=>(window as any).session.getSnapshot().selected),{timeout:5000}).toEqual(expect.any(String));
    selected=await receiver.evaluate(()=>(window as any).session.getSnapshot().selected);
    const source=real.context.pages().find(p=>p!==receiver&&p.url()===url)??await new Promise<any>((resolve,reject)=>{const end=Date.now()+5000;const poll=()=>{const p=real.context.pages().find(p=>p!==receiver&&p.url()===url);if(p)resolve(p);else if(Date.now()>end)reject(Error('source page missing'));else setTimeout(poll,10);};poll();});
    await (visibility==='foreground'?source:receiver).bringToFront();
    await expect.poll(()=>frame.evaluate(()=>(window as any).__receiverMarker),{timeout:10000}).toBeGreaterThan(0);
    await expect.poll(()=>source.evaluate(()=>(window as any).__sourceMarker),{timeout:10000}).toBeGreaterThan(0);
    const mobileAt=await frame.evaluate(()=>(window as any).__receiverMarker) as number;
    const sourceTiming=await source.evaluate(()=>({marker:(window as any).__sourceMarker as number,response:performance.timeOrigin+(performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming).responseStart,fcp:performance.getEntriesByName('first-contentful-paint')[0]?.startTime,visibility:document.visibilityState}));
    const firstResponse=events.find(e=>e.sourceId===selected&&e.at>=started&&e.event.kind==='network.response'&&e.event.mainDocument),firstChunk=events.find(e=>e.sourceId===selected&&e.event.kind==='network.chunk'&&e.event.requestId===firstResponse?.event.requestId);
    const sample={path,visibility,repeat,headless:process.env.BUTLER_DAILY_LATENCY_HEADED!=='1',sourceVisibility:sourceTiming.visibility,sourceResponseMs:sourceTiming.response-started,sourceMarkerMs:sourceTiming.marker-started,receiverMarkerMs:mobileAt-started,sourceToReceiverMs:mobileAt-sourceTiming.marker,bridgeResponseMs:firstResponse?firstResponse.at-started:null,bridgeFirstChunkMs:firstChunk?firstChunk.at-started:null,sourceFcpMs:sourceTiming.fcp??null,nativeCanonicalMs:events.find(e=>e.sourceId===selected&&e.event.kind==='source.initial')?.at! - started,mainChunksBeforePaint:events.filter(e=>e.sourceId===selected&&e.at<=mobileAt&&e.event.kind==='network.chunk'&&e.event.requestId===firstResponse?.event.requestId).length};records.push(sample);
    // Keep slow responses alive past first content to prove streaming, then
    // close only the source created by this benchmark.
    if(path==='/slow')await source.waitForLoadState('load');
    await receiver.evaluate(()=>{const s=(window as any).session;return s.closeTab(s.getSnapshot().selected);});
   }catch(error){records.push({path,visibility,repeat,error:String(error),selected});throw error;}finally{off();}
  }
 }finally{
  await mkdir('.local/chrome-browser/daily-chrome',{recursive:true});
  await writeFile('.local/chrome-browser/daily-chrome/latency-'+(process.env.BUTLER_DAILY_PUBLIC_LATENCY==='1'?'public':'loopback')+'.json',JSON.stringify({transport:'loopback HTTP, real Native Messaging, production API validation/session/surface; no physical mobile',generatedAt:new Date().toISOString(),records},null,2));
  await ui.close();await site.close();await real.close();
 }
},300000);
