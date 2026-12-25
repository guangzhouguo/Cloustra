import {expect,it} from 'vitest';import {chromium} from 'playwright-core';import {createServer} from 'node:http';import sharp from 'sharp';
import {ChromeCapture} from '../src/server/browser/chrome/capture';import type {ChromeNode} from '../src/shared/chrome-browser';
const flat=(nodes:ChromeNode[]):any[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);
it('projects delayed background layers as document resource ids and refreshes them without a full style scan',async()=>{
 const red=await sharp({create:{width:8,height:8,channels:3,background:'red'}}).png().toBuffer(),blue=await sharp({create:{width:8,height:8,channels:3,background:'blue'}}).png().toBuffer();let bytes=red,release=()=>{};const gate=new Promise<void>(r=>release=r);
 const site=createServer(async(q,r)=>{if(q.url==='/texture.png'){await gate;r.writeHead(200,{'content-type':'image/png','content-length':bytes.length,'cache-control':'no-store'});r.end(bytes);}else{r.setHeader('content-type','text/html');r.end('<div id="background" style="width:40px;height:40px"></div>'+ '<p>plain paragraph</p>'.repeat(500));}});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(site.address() as {port:number}).port,browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto(origin);capture=await ChromeCapture.attach(page,{documentId:'background',onChange:()=>{}});await page.locator('#background').evaluate(el=>{(el as HTMLElement).style.backgroundImage='linear-gradient(transparent, transparent), url(/texture.png)';});
  const node=async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='background');
  await expect.poll(async()=>(await node()).backgroundImages?.length).toBe(2);expect((await node()).backgroundImages[1]).toEqual({css:'none'});expect(JSON.stringify(await node())).not.toContain('/texture.png');
  release();await expect.poll(async()=>(await node()).backgroundImages?.[1]?.resourceId,{timeout:4000}).toBeTruthy();const first=(await node()).backgroundImages[1].resourceId;expect(capture.resources.get('background',first)).toBeTruthy();
  await page.evaluate(()=>{const original=getComputedStyle;(window as any).reads=0;window.getComputedStyle=(...args)=>{(window as any).reads++;return original(...args);};});bytes=blue;await page.evaluate(()=>fetch('/texture.png',{cache:'no-store'}).then(r=>r.arrayBuffer()).then(()=>{}));
  await expect.poll(async()=>(await node()).backgroundImages[1].resourceId).not.toBe(first);expect(await page.evaluate(()=>(window as any).reads)).toBe(0);
  await page.locator('#background').evaluate(el=>{(el as HTMLElement).style.backgroundImage='none';});await expect.poll(async()=>(await node()).backgroundImages).toBeUndefined();
 }finally{release();await capture?.dispose();await browser.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},15000);

it('recovers a background loaded before attachment from the source cache without another website request',async()=>{
 const png=await sharp({create:{width:20,height:20,channels:3,background:'#00cc44'}}).png().toBuffer();let requests=0;
 const site=createServer((q,r)=>{if(q.url==='/loaded.png'){requests++;r.writeHead(200,{'content-type':'image/png','cache-control':'no-store'});r.write(png);r.end();}else{r.setHeader('content-type','text/html');r.end('<div id="preloaded" style="width:40px;height:40px;background-image:url(/loaded.png)"></div>');}});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto('http://127.0.0.1:'+(site.address() as {port:number}).port);expect(requests).toBe(1);capture=await ChromeCapture.attach(page,{documentId:'preloaded-background',onChange:()=>{}});
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='preloaded')?.backgroundImages?.[0]?.resourceId,{timeout:3000}).toBeTruthy();expect(requests).toBe(1);
 }finally{await capture?.dispose();await browser.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},10000);

it('advances past 128 unsupported cached backgrounds to a later valid image',async()=>{
 const png=await sharp({create:{width:20,height:20,channels:3,background:'#00cc44'}}).png().toBuffer(),site=createServer((q,r)=>{if(q.url==='/valid.png'){r.setHeader('content-type','image/png');r.end(png);}else if(q.url?.startsWith('/unsupported')){r.setHeader('content-type','image/svg+xml');r.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');}else{r.setHeader('content-type','text/html');r.end(Array.from({length:128},(_,n)=>`<div style="width:1px;height:1px;background-image:url(/unsupported-${n}.svg)"></div>`).join('')+'<div id="valid-after-unsupported" style="width:20px;height:20px;background-image:url(/valid.png)"></div>');}});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto('http://127.0.0.1:'+(site.address() as {port:number}).port);capture=await ChromeCapture.attach(page,{documentId:'background-queue',onChange:()=>{}});
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='valid-after-unsupported')?.backgroundImages?.[0]?.resourceId,{timeout:4000}).toBeTruthy();
 }finally{await capture?.dispose();await browser.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},15000);
