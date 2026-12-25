import {afterEach,expect,test} from 'vitest';
import {createServer,type Server,type RequestListener} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {StandaloneChromiumSource} from '../src/server/browser/standalone/source';
import {startBrowserControl,requestBrowserControl} from '../src/server/browser/standalone/runtime';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {browserCli} from '../src/server/browser/standalone/cli';
import sharp from 'sharp';
import type {DailyChromeEvent} from '../src/shared/daily-chrome';

const cleanups:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function engine(){
 const profileDir=await mkdtemp(join(tmpdir(),'butler-independent-'));cleanups.push(()=>rm(profileDir,{recursive:true,force:true}));
 const source=new StandaloneChromiumSource({profileDir,headless:true});cleanups.push(()=>source.close());await source.start();
 return {source,profileDir};
}
async function site(handler:RequestListener){
 const server:Server=createServer(handler);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cleanups.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));return `http://127.0.0.1:${(server.address() as {port:number}).port}`;
}
test('independent private-pipe Chromium sends HTML and DOM before the source load finishes',async()=>{
 let finish:()=>void=()=>{};const url=await site((_req,res)=>{res.setHeader('Content-Type','text/html');res.write('<!doctype html><title>progressive</title><body><p id="early">early usable content</p>');finish=()=>res.end('<p>finished</p>');});
 const {source}=await engine(),events:DailyChromeEvent[]=[];const {sourceId}=await source.create('phone-A');source.onEvent((id,e)=>{if(id===sourceId)events.push(e);});
 await source.call('phone-A',sourceId,{kind:'navigate',url});
 await expect.poll(()=>events.some(e=>e.kind==='source.initial'&&e.data.includes('early usable content')),{timeout:10000}).toBe(true);
 expect(events.some(e=>e.kind==='network.chunk')).toBe(true);
 expect(events.some(e=>e.kind==='source.metadata'&&e.loading)).toBe(true);
 finish();await expect.poll(()=>events.some(e=>e.kind==='source.metadata'&&!e.loading)).toBe(true);
 expect(source.status()).toMatchObject({running:true,tabs:1,transport:'pipe',engine:'chromium'});
 expect(source.status()).not.toHaveProperty('debuggingPort');
},30000);

test('owns only its pages, keeps HTTP cache, and persists its independent login profile',async()=>{
 let cssHits=0;const url=await site((req,res)=>{if(req.url==='/style.css'){cssHits++;res.writeHead(200,{'Content-Type':'text/css','Cache-Control':'public,max-age=3600'});res.end('p{color:rgb(1,2,3)}');return;}res.setHeader('Content-Type','text/html');res.end('<link rel="stylesheet" href="/style.css"><p>cached</p>');});
 const {source,profileDir}=await engine(),{sourceId}=await source.create('phone-A'),events:DailyChromeEvent[]=[];source.onEvent((_id,e)=>events.push(e));
 await expect(source.call('phone-B',sourceId,{kind:'navigate',url})).rejects.toMatchObject({status:403});
 await source.call('phone-A',sourceId,{kind:'navigate',url});await expect.poll(()=>events.some(e=>e.kind==='source.metadata'&&!e.loading&&e.url===url+'/')).toBe(true);
 await source.call('phone-A',sourceId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'localStorage.setItem("login","own-profile");true',returnByValue:true}});
 events.length=0;await source.call('phone-A',sourceId,{kind:'reload'});await expect.poll(()=>events.some(e=>e.kind==='source.metadata'&&!e.loading)).toBe(true);expect(cssHits).toBe(1);
 await source.close();expect(source.status().running).toBe(false);
 const next=new StandaloneChromiumSource({profileDir,headless:true});cleanups.push(()=>next.close());await next.start();const tab=await next.create('phone-A');await next.call('phone-A',tab.sourceId,{kind:'navigate',url});
 await expect.poll(async()=>{try{return (await next.call('phone-A',tab.sourceId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'localStorage.getItem("login")',returnByValue:true}}) as any).result.value;}catch{return null;}}).toBe('own-profile');
},30000);

test('real source input and Enter submit once; repeated request IDs never replay the edit',async()=>{
 const url=await site((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<form onsubmit="event.preventDefault();window.count=(window.count||0)+1;document.querySelector(\'output\').textContent=document.querySelector(\'input\').value"><input id="query"><button>search</button><output></output></form>');});
 const {source}=await engine(),{sourceId}=await source.create('phone-A');await source.call('phone-A',sourceId,{kind:'navigate',url});
 const read=async(expression:string)=>(await source.call('phone-A',sourceId,{kind:'protocol',method:'Runtime.evaluate',params:{expression,returnByValue:true}}) as any).result.value;
 await expect.poll(()=>read('!!window.__butlerChromeCollector?.active')).toBe(true);
 const nodeId=await read('(()=>{const find=nodes=>{for(const n of nodes){if(n.tag==="input")return n.id;const child=find(n.children||[]);if(child)return child;}};return find(window.__butlerChromeCollector.snapshot());})()'),documentId=await read('window.__butlerChromeCollector.documentId'),leaseId=randomUUID(),requestId=randomUUID();
 const edit={kind:'feedback' as const,documentId,leaseId,seq:1,action:{kind:'edit' as const,nodeId,value:'本地输入'}};
 await source.call('phone-A',sourceId,edit,{requestId});await source.call('phone-A',sourceId,edit,{requestId});
 await source.call('phone-A',sourceId,{kind:'feedback',documentId,leaseId,seq:2,action:{kind:'key',nodeId,key:'Enter'}},{requestId:randomUUID()});
 expect(await read('document.querySelector("output").textContent')).toBe('本地输入');expect(await read('window.count')).toBe(1);
},30000);

test('a phone link creates an attributable owned child and can be adopted without importing other tabs',async()=>{
 const url=await site((req,res)=>{res.setHeader('Content-Type','text/html');res.end(req.url==='/child'?'<h1>child content</h1>':'<a target="_blank" href="/child">Open child</a>');});
 const {source}=await engine(),{sourceId}=await source.create('phone-A'),events:DailyChromeEvent[]=[];source.onEvent((_id,e)=>events.push(e));await source.call('phone-A',sourceId,{kind:'navigate',url});
 const read=async(expression:string)=>(await source.call('phone-A',sourceId,{kind:'protocol',method:'Runtime.evaluate',params:{expression,returnByValue:true}}) as any).result.value;
 await expect.poll(()=>read('!!window.__butlerChromeCollector?.active')).toBe(true);
 const nodeId=await read('window.__butlerChromeCollector.snapshot()[0].children.find(n=>n.tag==="a").id'),documentId=await read('window.__butlerChromeCollector.documentId');
 await source.call('phone-A',sourceId,{kind:'feedback',documentId,leaseId:randomUUID(),seq:1,action:{kind:'click',nodeId}},{requestId:randomUUID()});
 await expect.poll(()=>events.some(e=>e.kind==='source.child')).toBe(true);
 const child=events.find(e=>e.kind==='source.child') as Extract<DailyChromeEvent,{kind:'source.child'}>;
 expect(child.proven).toBe(true);expect(()=>source.adopt('phone-B',sourceId,child.childId)).toThrow();source.adopt('phone-A',sourceId,child.childId);
 await source.call('phone-A',child.childId,{kind:'resync'});await expect.poll(()=>events.some(e=>e.kind==='source.initial'&&e.data.includes('child content'))).toBe(true);
 expect(source.status().tabs).toBe(2);
},30000);

test('CLI lifecycle status is passive; start and stop only affect the independent process',async()=>{
 const dataDir=await mkdtemp(join(tmpdir(),'butler-cli-'));cleanups.push(()=>rm(dataDir,{recursive:true,force:true}));
 const source=new StandaloneChromiumSource({profileDir:join(dataDir,'profile'),headless:true});cleanups.push(()=>source.close());
 const control=await startBrowserControl(dataDir,source);cleanups.push(()=>control.close());
 expect(await requestBrowserControl(dataDir,'status')).toMatchObject({running:false,engine:'chromium'});
 expect(await requestBrowserControl(dataDir,'start')).toMatchObject({running:true,transport:'pipe'});
 expect(await requestBrowserControl(dataDir,'stop')).toMatchObject({running:false});
 const previous=process.env.MAC_BUTLER_DATA_DIR;process.env.MAC_BUTLER_DATA_DIR=dataDir;
 try{expect(await browserCli(['status'])).toMatchObject({running:false});}finally{if(previous===undefined)delete process.env.MAC_BUTLER_DATA_DIR;else process.env.MAC_BUTLER_DATA_DIR=previous;}
},30000);

test('backend advertises its own browser and lazily starts without asking to install a Chrome extension',async()=>{
 const profileDir=await mkdtemp(join(tmpdir(),'butler-lazy-'));cleanups.push(()=>rm(profileDir,{recursive:true,force:true}));
 const service=new StandaloneBrowserService({profileDir});cleanups.push(()=>service.close());
 expect(service.list({kind:'local'})).toMatchObject({source:'standalone-chromium',setupRequired:false,connected:false});
 expect(service.source.status().running).toBe(false);
 const page=await service.open({kind:'local'},{requestId:randomUUID()});expect(page.leaseId).toBeTruthy();
 expect(service.list({kind:'local'})).toMatchObject({connected:true,source:'standalone-chromium'});
},30000);

test('a normal PDF becomes an owned local-view asset with exact bytes, without projecting the browser PDF viewer UI',async()=>{
 const stream='BT /F1 16 Tf 20 350 Td (Independent PDF) Tj ET',objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];let pdf='%PDF-1.4\n';const offsets=[0];for(const [i,object] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${object}\nendobj\n`;}const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
 const bytes=Buffer.from(pdf),url=await site((_req,res)=>{res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':bytes.length});res.end(bytes);}),profileDir=await mkdtemp(join(tmpdir(),'butler-pdf-'));cleanups.push(()=>rm(profileDir,{recursive:true,force:true}));
 const service=new StandaloneBrowserService({profileDir});cleanups.push(()=>service.close());const opened=await service.open({kind:'local'},{requestId:randomUUID(),url});
 let asset:any;await expect.poll(()=>{const current=service.list({kind:'local'}).tabs[0];asset=service.stream({kind:'local'},{tabId:current.tabId,documentId:current.documentId,leaseId:current.leaseId!}).read(0,0).snapshot?.asset;return asset?.kind;},{timeout:15000}).toBe('pdf');
 const current=service.list({kind:'local'}).tabs[0],reader=service.stream({kind:'local'},{tabId:opened.tabId,documentId:current.documentId,leaseId:current.leaseId!});
 expect(Buffer.concat([...reader.resource!(asset.id)].map(part=>Buffer.from(part.data,'base64')))).toEqual(bytes);expect(asset.size).toBe(bytes.length);
},30000);

test('optional complete display continues after a source paint instead of freezing its first screenshot',async()=>{
 const url=await site((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<body style="background:red"><h1>paint changes</h1>');}),profileDir=await mkdtemp(join(tmpdir(),'butler-paint-'));cleanups.push(()=>rm(profileDir,{recursive:true,force:true}));
 const service=new StandaloneBrowserService({profileDir});cleanups.push(()=>service.close());const tab=await service.open({kind:'local'},{requestId:randomUUID(),url});
 const paints:unknown[]=[];service.source.onEvent((_id,event)=>{if(event.kind==='protocol'&&event.method==='Page.screencastFrame')paints.push({viewport:event.params.sourceViewport,metadata:event.params.metadata,length:String(event.params.data).length});});
 await expect.poll(async()=>((await service.source.call('local',tab.tabId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'!!window.__butlerChromeCollector?.active',returnByValue:true}})) as any).result.value).toBe(true);
 const current=service.list({kind:'local'}).tabs[0],view=await service.renderMode({kind:'local'},{tabId:tab.tabId,documentId:current.documentId,leaseId:current.leaseId!,viewId:current.view!.viewId,requestId:randomUUID(),mode:'full',width:390,height:640}),scope={tabId:tab.tabId,documentId:current.documentId,leaseId:current.leaseId!,viewId:view.viewId};
 const first=await service.renderNext({kind:'local'},{...scope,waitMs:1000},new AbortController().signal);expect(first).toBeTruthy();await service.renderPresented({kind:'local'},{...scope,frameId:first!.frameId});
 await service.source.call('local',tab.tabId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'document.body.style.background="blue"'}});
 let after=first!.frameId,blue=false;const deadline=Date.now()+5000;
 while(Date.now()<deadline&&!blue){const next=await service.renderNext({kind:'local'},{...scope,afterFrameId:after,waitMs:1000},new AbortController().signal);if(!next)continue;const pieces:Buffer[]=[];let offset=0;for(;;){const part=await service.renderFrame({kind:'local'},{...scope,frameId:next.frameId,offset});pieces.push(Buffer.from(part.data,'base64'));if(part.nextOffset===undefined)break;offset=part.nextOffset;}const color=await sharp(Buffer.concat(pieces)).extract({left:2,top:2,width:1,height:1}).removeAlpha().raw().toBuffer();blue=color[2]>200&&color[0]<50;await service.renderPresented({kind:'local'},{...scope,frameId:next.frameId});after=next.frameId;}
 const state=await service.source.call('local',tab.tabId,{kind:'protocol',method:'Runtime.evaluate',params:{expression:'({href:location.href,text:document.body.innerText,color:getComputedStyle(document.body).backgroundColor,visibility:document.visibilityState,ready:document.readyState})',returnByValue:true}}) as any;
 const shot=await service.source.call('local',tab.tabId,{kind:'protocol',method:'Page.captureScreenshot',params:{format:'jpeg',quality:70,fromSurface:true,captureBeyondViewport:false}}) as any,pixel=await sharp(Buffer.from(shot.data,'base64')).extract({left:2,top:2,width:1,height:1}).removeAlpha().raw().toBuffer();
 expect(blue,JSON.stringify({paints,state:state.result.value,pixel:[...pixel]})).toBe(true);
},30000);

test('phone CSS viewport is set before navigation without forwarding local scrolling or zoom',async()=>{
 const url=await site((_req,res)=>res.end('<body><script>window.firstWidth=innerWidth</script><div style="height:3000px">phone layout</div>'));
 const {source}=await engine(),{sourceId}=await source.create('phone',{viewport:{width:390,height:700}});
 await source.call('phone',sourceId,{kind:'navigate',url});const read=async(expression:string)=>(await source.call('phone',sourceId,{kind:'protocol',method:'Runtime.evaluate',params:{expression,returnByValue:true}}) as any).result.value;
 await expect.poll(()=>read('window.firstWidth')).toBe(390);expect(await read('scrollY')).toBe(0);
},30000);
