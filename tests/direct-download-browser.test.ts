import {createServer} from 'node:http';
import {readFile,mkdtemp,rm,stat,mkdir,writeFile,cp} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {expect,it} from 'vitest';
import {paintAssetHeaders} from '../src/server/paint-assets';
import {DeveloperVersions} from '../src/server/developer-versions';
const base='/computers/11111111-1111-4111-8111-111111111111',prefix=base+'/_client/synthetic-probe';
const mainCsp="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
async function fixture(workerOverride?:string,preview:false|'alias'|'versioned'|'gateway'=false){
 const assetPrefix=preview?'/_developer-preview/r/synthetic-probe':prefix;
 const pagePath=preview==='gateway'?'/':preview==='alias'?'/_developer-preview/':preview==='versioned'?assetPrefix+'/':base+'/';
 const out=await mkdtemp(join(tmpdir(),'butler-download-'));
 await build({configFile:false,publicDir:false,logLevel:'silent',build:{outDir:out,emptyOutDir:false,lib:{entry:'tests/fixtures/direct-download/probe.ts',formats:['es'],fileName:()=> 'probe.js'}}});
 const html=(await readFile('tests/fixtures/direct-download/index.html','utf8')).replace('<meta charset="utf-8">',`<meta charset="utf-8"><meta name="butler-client-base" content="${assetPrefix}">`).replace('./probe.js',assetPrefix+'/probe.js');
 let versions:DeveloperVersions|undefined;
 if(preview){
  const client=join(out,'dist/client');await mkdir(client,{recursive:true});
  await writeFile(join(client,'index.html'),html);
  await writeFile(join(client,'build-info.json'),JSON.stringify({format:1,application:'mac-butler',apiVersion:1,version:'0.1.0',buildId:'synthetic-probe',revision:null,builtAt:'2026-11-12T00:00:00.000Z'}));
  await cp('public/tools/direct-download',join(client,'tools/direct-download'),{recursive:true});
  versions=new DeveloperVersions({allowed:true,projectRoot:out,dataDir:join(out,'data')});versions.latest();
 }
 const requests:string[]=[];
 const server=createServer(async(req,res)=>{
  requests.push(req.url!);res.setHeader('Content-Security-Policy',mainCsp);res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','no-cache');
  try{
   if(req.url===pagePath){res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html);return;}
   if(req.url===assetPrefix+'/probe.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');res.end(await readFile(join(out,'probe.js')));return;}
   const path=req.url?.slice(assetPrefix.length);
   if(req.url?.startsWith(assetPrefix)&&['/tools/direct-download/1/bridge.html','/tools/direct-download/1/worker.js'].includes(path!)){
    for(const [key,value] of Object.entries(paintAssetHeaders(preview?req.url!:path!)??{}))res.setHeader(key,value);
    res.setHeader('Content-Type',path!.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8');res.end(workerOverride&&path!.endsWith('worker.js')?workerOverride:await readFile(versions?versions.file('synthetic-probe',path!.slice(1)):'public'+path));return;
   }
   res.statusCode=404;res.end();
  }catch(error){res.statusCode=500;res.end(String(error));}
 });await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 return {out,requests,url:`http://127.0.0.1:${(server.address() as {port:number}).port}${pagePath}`,async upgradePreview(){
  const file=join(out,'dist/client/build-info.json'),info=JSON.parse(await readFile(file,'utf8'));
  await writeFile(file,JSON.stringify({...info,buildId:'synthetic-next'}));versions!.latest();
  expect(versions!.status().releases.map(r=>r.buildId)).toEqual(['synthetic-next']);
 },async close(){await new Promise<void>(r=>server.close(()=>r()));await rm(out,{recursive:true,force:true});}};
}
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it(`${name} natively saves 100 MiB with Unicode filename outside worker scope, then a small Blob`,async()=>{
 const f=await fixture();const browser=await engine.launch(name==='Chrome'?{channel:'chrome',headless:true}:{headless:true});
 try{
  const context=await browser.newContext({acceptDownloads:true});await context.addInitScript(()=>{
   const metrics={maxOutstandingBytes:0,maxMessageBytes:0,maxCredit:0,outstanding:0,chunks:0,pulls:0};(window as any).sinkMetrics=metrics;
   const NativeChannel=MessageChannel;window.MessageChannel=function(){const channel=new NativeChannel();channel.port1.addEventListener('message',event=>{if(event.data?.type==='pull'){metrics.pulls++;metrics.outstanding=0;metrics.maxCredit=Math.max(metrics.maxCredit,event.data.bytes);}});const post=channel.port1.postMessage.bind(channel.port1);channel.port1.postMessage=((message:any,...args:any[])=>{if(message?.type==='chunk'){metrics.chunks++;metrics.outstanding+=message.bytes.byteLength;metrics.maxMessageBytes=Math.max(metrics.maxMessageBytes,message.bytes.byteLength);metrics.maxOutstandingBytes=Math.max(metrics.maxOutstandingBytes,metrics.outstanding);}return (post as any)(message,...args);}) as any;return channel;} as any;
  });const page=await context.newPage(),errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(f.url);
  for(const [button,size] of [['#large',104857600],['#small',120001]] as const){
   const downloadEvent=page.waitForEvent('download',{timeout:30000});void downloadEvent.catch(()=>{});await page.click(button);const download=await downloadEvent;
   const path=join(f.out,'中文合成下载🙂.bin');await download.saveAs(path);expect(download.suggestedFilename()).toBe('中文合成下载🙂.bin');expect(await download.failure()).toBeNull();expect((await stat(path)).size).toBe(size);
   const hash=createHash('sha256');for await(const bytes of createReadStream(path))hash.update(bytes);const digest=hash.digest('hex');await expect.poll(()=>page.evaluate(()=>(window as any).probe.status)).toBe('complete');
   await page.locator('#saved').setInputFiles(path);
   // WebKit reads and hashes the saved 100 MiB in 1,600 asynchronous blocks.
   // Keep the integrity assertion, allowing bounded CPU/file-I/O time beyond
   // Vitest's default 1 s polling budget on a busy host.
   await expect.poll(()=>page.evaluate(()=>(window as any).savedVerification?.verified),{timeout:15000}).toBe(true);
   const result=await page.evaluate(()=>(window as any).probe),metrics=await page.evaluate(()=>(window as any).sinkMetrics);if(button==='#large'){expect(metrics.chunks).toBe(1600);expect(metrics.maxOutstandingBytes).toBe(65536);expect(metrics.maxCredit).toBe(65536);expect(metrics.maxMessageBytes).toBe(65536);} expect(result.sha256).toBe(digest);expect(result.released).toBe(1);expect(result.maxBlockBytes).toBeLessThanOrEqual(65536);expect(result.mainControlled).toBe(false);expect(await page.evaluate(()=>navigator.serviceWorker.controller)).toBeNull();expect(await page.evaluate(async()=> (await navigator.serviceWorker.getRegistrations()).map(r=>new URL(r.scope).pathname))).toEqual([prefix+'/tools/direct-download/1/']);console.info(JSON.stringify({browser:name,size,sha256:digest,filename:download.suggestedFilename(),maxBlockBytes:result.maxBlockBytes,mainControlled:result.mainControlled,metrics}));
  }
  for(let attempt=0;attempt<2;attempt++){
   await page.reload();await page.evaluate(()=>(window as any).probeDelayMs=25);const downloading=page.waitForEvent('download');await page.click('#large');const partial=await downloading;if(attempt===0)await partial.cancel();else await page.click('#cancel');await expect.poll(()=>page.evaluate(()=>(window as any).probe.released),{timeout:35000}).toBe(1);await expect.poll(()=>page.evaluate(()=>(window as any).probe.status)).toMatch(/^error:/);expect(await partial.failure()).not.toBeNull();
  }
  expect(errors).toEqual([]);expect(f.requests.filter(path=>path.includes('/api/')||path.includes('/save/'))).toEqual([]);
 }finally{await browser.close();await f.close();}
},90000);

for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)for(const failure of ['abort','native-cancel','small-eof'] as const)it(`${name} ${failure} settles and clears local save resources while snapshot release is stalled`,async()=>{
 const f=await fixture(),browser=await engine.launch(name==='Chrome'?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage({acceptDownloads:true});await page.goto(f.url);
  await page.evaluate(()=>{
   const evidence={listeners:{message:0,pagehide:0,abort:0},ports:0,closedPorts:0,handlersCleared:0,timers:0,pulses:0,unhandled:[] as string[]};(window as any).cleanupEvidence=evidence;
   window.addEventListener('unhandledrejection',event=>evidence.unhandled.push(String(event.reason)));
   const listeners={message:new Set<unknown>(),pagehide:new Set<unknown>(),abort:new Set<unknown>()},add=EventTarget.prototype.addEventListener,remove=EventTarget.prototype.removeEventListener;
   const tracked=(target:EventTarget,type:string)=>target===window&&(type==='message'||type==='pagehide')||target===(window as any).probeSignal&&type==='abort';
   EventTarget.prototype.addEventListener=function(type:string,...args:any[]){if(tracked(this,type)){const key=type as keyof typeof listeners;listeners[key].add(args[0]);evidence.listeners[key]=listeners[key].size;}return (add as any).call(this,type,...args);};
   EventTarget.prototype.removeEventListener=function(type:string,...args:any[]){if(tracked(this,type)){const key=type as keyof typeof listeners;listeners[key].delete(args[0]);evidence.listeners[key]=listeners[key].size;}return (remove as any).call(this,type,...args);};
   const Channel=MessageChannel;window.MessageChannel=function(){const channel=new Channel();evidence.ports++;const close=channel.port1.close.bind(channel.port1);channel.port1.close=()=>{evidence.closedPorts++;if(channel.port1.onmessage===null&&channel.port1.onmessageerror===null)evidence.handlersCleared++;close();};return channel;} as any;
   const timers=new Set<number>(),timeout=window.setTimeout.bind(window),clear=window.clearTimeout.bind(window);window.setTimeout=((fn:any,ms?:number,...args:any[])=>{const id=timeout(fn,ms,...args);if(ms===30000){timers.add(id);evidence.timers=timers.size;}return id;}) as any;window.clearTimeout=((id?:number)=>{timers.delete(id!);evidence.timers=timers.size;clear(id);}) as any;
   const pulses=new Set<number>(),interval=window.setInterval.bind(window),clearInterval=window.clearInterval.bind(window);window.setInterval=((fn:any,ms?:number,...args:any[])=>{const id=interval(fn,ms,...args);if(ms===10000){pulses.add(id);evidence.pulses=pulses.size;}return id;}) as any;window.clearInterval=((id?:number)=>{pulses.delete(id!);evidence.pulses=pulses.size;clearInterval(id);}) as any;
   (window as any).probeRelease=new Promise((_resolve,reject)=>(window as any).rejectProbeRelease=reject);(window as any).probeDelayMs=25;
  });
  if(failure==='small-eof'){await page.click('#small');await expect.poll(()=>page.evaluate(()=>(window as any).probe.releaseStarted)).toBe(1);await page.click('#cancel');}
  else{const started=page.waitForEvent('download');await page.click('#large');const download=await started;if(failure==='abort')await page.click('#cancel');else await download.cancel();}
  await expect.poll(()=>page.evaluate(()=>(window as any).probe.releaseStarted)).toBe(1);
  await expect.poll(()=>page.evaluate(()=>(window as any).probe.status),{timeout:1000}).toMatch(/^error:/);
  expect(await page.locator('iframe').count()).toBe(0);
  const evidence=await page.evaluate(()=>(window as any).cleanupEvidence);expect(evidence.ports).toBe(failure==='small-eof'?0:1);expect(evidence.closedPorts).toBe(evidence.ports);expect(evidence.handlersCleared).toBe(evidence.ports);expect(evidence.timers).toBe(0);expect(evidence.pulses).toBe(0);expect(await page.evaluate(()=>(window as any).probeStream.locked)).toBe(false);expect(evidence.listeners).toEqual({message:0,pagehide:0,abort:0});expect(await page.evaluate(()=>(window as any).probe.released)).toBe(0);
  await page.evaluate(()=>{(window as any).rejectProbeRelease(Error('synthetic late release failure'));});
  await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,50)));
  expect(await page.evaluate(()=>(window as any).cleanupEvidence.unhandled)).toEqual([]);expect(await page.evaluate(()=>(window as any).cleanupEvidence.listeners)).toEqual({message:0,pagehide:0,abort:0});expect(await page.evaluate(()=>(window as any).probe.releaseStarted)).toBe(1);expect(await page.evaluate(()=>(window as any).probe.released)).toBe(0);
 }finally{await browser.close();await f.close();}
},30000);

// Opt-in wall-clock regression: at 3 Mbps a large download exceeds five minutes.
it.runIf(process.env.BUTLER_SLOW_DOWNLOAD_TEST==='1')('Chrome completes a slow native download beyond the service-worker five-minute event limit',async()=>{
 const baseline=process.env.BUTLER_DOWNLOAD_BASELINE_WORKER;
 const f=await fixture(baseline?await readFile(baseline,'utf8'):undefined),browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({acceptDownloads:true});await page.goto(f.url);
  await page.evaluate(()=>(window as any).probeDelayMs=210);
  const started=Date.now(),event=page.waitForEvent('download');await page.click('#large');const download=await event;
  const path=join(f.out,'slow.bin');let failure:unknown;
  try{await download.saveAs(path);}catch(error){failure=String(error);}
  const elapsedMs=Date.now()-started,result=await page.evaluate(()=>(window as any).probe);
  console.info(JSON.stringify({slowDownload:true,baseline:!!baseline,elapsedMs,result,failure}));
  expect(failure).toBeUndefined();expect(await download.failure()).toBeNull();expect(elapsedMs).toBeGreaterThan(300000);
  const hash=createHash('sha256');for await(const bytes of createReadStream(path))hash.update(bytes);
  expect(hash.digest('hex')).toBe('6928f6813359a1829125d59916ec425ead3075561d0e58737c4f38468d1738b8');
  await expect.poll(()=>page.evaluate(()=>(window as any).probe.status)).toBe('complete');
 }finally{await browser.close();await f.close();}
},450000);

for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const)it(`${name} saves large downloads from open preview alias and pinned entry after an upgrade`,async()=>{
 for(const entry of ['gateway','alias','versioned'] as const){
  const f=await fixture(undefined,entry),browser=await engine.launch(name==='Chrome'?{channel:'chrome',headless:true}:{headless:true});
  try{
   const context=await browser.newContext({acceptDownloads:true}),page=await context.newPage();await page.goto(f.url);
   // No worker is installed yet. Upgrade and prune the old UI before clicking
   // download, reproducing a user returning to an already-open file preview.
   await f.upgradePreview();
   const downloading=page.waitForEvent('download',{timeout:15000});void downloading.catch(()=>{});await page.click('#large');const download=await downloading;
   const path=join(f.out,'preview-download.bin');await download.saveAs(path);
   expect(await download.failure()).toBeNull();expect((await stat(path)).size).toBe(104857600);
   const hash=createHash('sha256');for await(const bytes of createReadStream(path))hash.update(bytes);
   expect(hash.digest('hex')).toBe('6928f6813359a1829125d59916ec425ead3075561d0e58737c4f38468d1738b8');
   await expect.poll(()=>page.evaluate(()=>(window as any).probe.status),{timeout:10000}).toBe('complete');
   expect(await page.evaluate(async()=>(await navigator.serviceWorker.getRegistrations()).map(r=>new URL(r.scope).pathname))).toEqual(['/_developer-preview/r/synthetic-probe/tools/direct-download/1/']);
   if(name==='Chrome'&&entry==='alias'){
    await page.evaluate(()=>{(window as any).probeSize=5*1024**3;(window as any).probeDelayMs=25;});
    const largeDownload=page.waitForEvent('download');await page.click('#large');const partial=await largeDownload;
    await page.click('#cancel');await partial.cancel();
    await expect.poll(()=>page.evaluate(()=>(window as any).probe.released),{timeout:10000}).toBe(1);
   }
  }finally{await browser.close();await f.close();}
 }
},120000);
