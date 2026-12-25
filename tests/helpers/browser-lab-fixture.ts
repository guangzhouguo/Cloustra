import {createUpstreamAuth} from '../../src/server/browser-lab/upstream-auth';
import {chromium,webkit,type Page,type FrameLocator,type BrowserContext,type Browser} from 'playwright-core';
import {spawn,type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import type {RuntimeManifest} from '../../src/server/browser-lab/types';
import type {WebSocketRoute} from 'playwright-core';

type Options={viewerEngine:'chromium'|'webkit';viewport:{width:number;height:number};delayMs?:number;withCrossFrame?:boolean};
export type BrowserLabFixture={source:Page;viewer:Page;surface:FrameLocator;commands:Array<{t:string;[key:string]:unknown}>;deliverDown(message:unknown):void;disconnect():Promise<void>;reconnect():Promise<void>;close():Promise<void>};
export async function createBrowserLabFixture(options:Options):Promise<BrowserLabFixture>{
 const runtimeRoot=resolve(process.env.BUTLER_BROWSER_LAB_ROOT??'.local/development/browser-lab');
 const root=await mkdtemp(join(tmpdir(),'butler-dom-lab-')),manifest:RuntimeManifest=JSON.parse(await readFile(join(runtimeRoot,'manifest.json'),'utf8'));
 let sourceContext:BrowserContext|undefined,viewerBrowser:Browser|undefined,gateway:ChildProcess|undefined,closed=false,blocked=false;
 const timers=new Set<ReturnType<typeof setTimeout>>(),routes=new Set<WebSocketRoute>(),commands:BrowserLabFixture['commands']=[];
 const html=await readFile(new URL('../fixtures/browser-lab/page.html',import.meta.url));
 const site=createServer((req,res)=>{
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
  if(req.url==='/frame.html'){res.end('<!doctype html><meta charset="utf-8"><div style="height:700px">Cross-origin frame</div><button id="frameTarget">Frame target</button><output id="frameResult">none</output><div style="height:500px"></div><script>document.getElementById("frameTarget").onclick=()=>{document.getElementById("frameResult").textContent="clicked";};</script>');return;}
  const content=options.withCrossFrame?html.toString().replace('<div id="tail">',`<iframe id="child-frame" style="width:300px;height:220px;border:6px solid #357;margin:20px" src="http://localhost:${(site.address() as {port:number}).port}/frame.html"></iframe><div id="tail">`):html;
  res.end(content);
 });
 const reserve=createServer();let gatewayLog='';
 async function close(){
  if(closed)return;closed=true;for(const timer of timers)clearTimeout(timer);for(const route of routes)route.close({code:1001});
  await viewerBrowser?.close().catch(()=>{});
  if(gateway&&gateway.exitCode===null&&gateway.signalCode===null){gateway.kill('SIGTERM');await new Promise<void>(resolve=>{const timer=setTimeout(()=>{gateway!.kill('SIGKILL');resolve();},3000);gateway!.once('exit',()=>{clearTimeout(timer);resolve();});});}
  await sourceContext?.close().catch(()=>{});site.closeAllConnections();await new Promise<void>(resolve=>site.close(()=>resolve()));await new Promise<void>(resolve=>reserve.close(()=>resolve()));await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
 try{
  await new Promise<void>(resolve=>site.listen(0,'127.0.0.1',resolve));await new Promise<void>(resolve=>reserve.listen(0,'127.0.0.1',resolve));const port=(reserve.address() as {port:number}).port;await new Promise<void>(resolve=>reserve.close(()=>resolve()));
  sourceContext=await chromium.launchPersistentContext(join(root,'profile'),{channel:'chrome',headless:true,viewport:options.viewport,args:['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1']});
  const source=sourceContext.pages()[0]??await sourceContext.newPage();
  const devtools=(await readFile(join(root,'profile/DevToolsActivePort'),'utf8')).split('\n');
  const cdpUrl=`http://127.0.0.1:${Number(devtools[0])}`,gatewayUrl=`http://127.0.0.1:${port}`;
  gateway=spawn(manifest.nodePath,[manifest.gatewayEntry],{cwd:join(runtimeRoot,'source'),env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME,TMPDIR:root,GATEWAY_HOST:'127.0.0.1',GATEWAY_PORT:String(port),BROWSER_CDP_URL:cdpUrl,CHROME_USER_DATA_DIR:join(root,'gateway'),VIEWER_DIST_ROOT:manifest.viewerRoot,MIRROR_E2E:'1'},stdio:['ignore','pipe','pipe']});
  gateway.stdout?.on('data',part=>{gatewayLog+=part.toString();});gateway.stderr?.on('data',part=>{gatewayLog+=part.toString();});
  gateway.on('error',error=>{gatewayLog+=error.message;});
  const deadline=Date.now()+20_000;let ready=false;
  while(Date.now()<deadline){if(gateway.exitCode!==null)throw Error(`Trial test gateway exited: ${gatewayLog.slice(-2000)}`);try{const r=await fetch(gatewayUrl+'/__e2e/probe',{signal:AbortSignal.timeout(500)});await r.body?.cancel();if(r.ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
  if(!ready)throw Error(`Trial test gateway timeout: ${gatewayLog.slice(-2000)}`);
  // The HTTP probe and tab can exist before frame injection finishes. Wait
  // for the initial document before navigation, and its replacement before viewing.
  const tab=async()=>{
   const response=await fetch(gatewayUrl+'/__e2e/state',{signal:AbortSignal.timeout(1500)});
   if(!response.ok)throw Error('Cannot inspect the test gateway tab');
   return (await response.json() as {tabs:{url:string;docId:number;seq:number}[]}).tabs[0];
  };
  let initial=await tab();
  while(!initial?.docId&&Date.now()<deadline){await source.waitForTimeout(50);initial=await tab();}
  if(!initial?.docId)throw Error('Test gateway did not attach to the initial document: '+JSON.stringify(initial));
  await source.goto(`http://127.0.0.1:${(site.address() as {port:number}).port}/page.html`);
  const readyBy=Date.now()+5000;
  let current=await tab();
  while((!current?.docId||current.docId===initial.docId||current.url!==source.url())&&Date.now()<readyBy){
   await source.waitForTimeout(50);current=await tab();
  }
  if(!current?.docId||current.docId===initial.docId||current.url!==source.url()){
   throw Error('Missing test document at gateway: '+JSON.stringify({initial,current}));
  }
  viewerBrowser=await(options.viewerEngine==='webkit'?webkit.launch({headless:true}):chromium.launch({channel:'chrome',headless:true}));
  const viewer=await viewerBrowser.newPage({viewport:options.viewport,isMobile:options.viewerEngine==='webkit',hasTouch:true});
  // E2E bypasses the global gate, while asset routes correctly retain the
  // session guard. Supply the test-only authenticated jar server-side because
  // Secure cookies are not reliably sent on this loopback HTTP fixture.
  const fixtureAuth=createUpstreamAuth(new URL(gatewayUrl),'e2e-test-only'),assetCookie=await fixtureAuth.cookie();
  await viewer.route(`${gatewayUrl}/s/**`,async route=>{
    const response=await route.fetch({headers:{...route.request().headers(),cookie:assetCookie}});
    const headers={...response.headers()};delete headers['set-cookie'];
    await route.fulfill({response,headers});
  });

  const later=(fn:()=>void)=>{if(!options.delayMs){if(!closed&&!blocked)fn();return;}const timer=setTimeout(()=>{timers.delete(timer);if(!closed&&!blocked)fn();},options.delayMs);timers.add(timer);};
  await viewer.routeWebSocket(`${gatewayUrl.replace('http:','ws:')}/ws`,route=>{
   if(blocked){route.close({code:1001});return;}routes.add(route);const server=route.connectToServer();let live=true;
   route.onMessage(data=>{try{const msg=JSON.parse(typeof data==='string'?data:data.toString()) as {t:string;[key:string]:unknown};commands.push(msg);}catch{}later(()=>{if(live)server.send(data);});});
   server.onMessage(data=>later(()=>{if(live)route.send(data);}));route.onClose(()=>{live=false;routes.delete(route);server.close();});
  });
  await viewer.goto(gatewayUrl);const surface=viewer.frameLocator('#mirror-host iframe').first();await surface.locator('#editor').waitFor({timeout:20_000});
  await viewer.waitForTimeout((options.delayMs??0)*2+500);
  if(!commands.some(message=>message.t==='view'))throw Error('The fixture did not observe the real viewer viewport handshake');
  return {source,viewer,surface,commands,deliverDown(message){for(const route of routes)route.send(JSON.stringify(message));},async disconnect(){blocked=true;for(const route of routes)route.close({code:1001});},async reconnect(){blocked=false;},close};
 }catch(error){await writeFile(join(root,'failure.log'),gatewayLog).catch(()=>{});await close();throw error;}
}
