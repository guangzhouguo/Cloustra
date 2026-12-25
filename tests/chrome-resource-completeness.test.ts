import {expect,it} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import sharp from 'sharp';
import {ChromeCapture} from '../src/server/browser/chrome/capture';
import type {ChromeNode} from '../src/shared/chrome-browser';
const flat=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';

it('gives already decoded images beyond the first 128 visual nodes a bounded capture opportunity',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent(Array.from({length:150},(_,n)=>`<img id="image-${n}" src="${png}">`).join(''));await page.locator('#image-149').evaluate((img:HTMLImageElement)=>img.decode());
  capture=await ChromeCapture.attach(page,{documentId:'long-image-page',onChange:()=>{}});
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).filter(n=>n.tag==='img'&&n.resourceId).length,{timeout:4000}).toBe(150);
 }finally{await capture?.dispose();await browser.close();}
},15000);

it('downsamples an already decoded 2MP image to a bounded PNG while keeping its source display dimensions',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<img id="large-decoded" style="width:200px;height:100px">');await page.locator('img').evaluate(async(img:HTMLImageElement)=>{const canvas=document.createElement('canvas');canvas.width=2000;canvas.height=1000;const ctx=canvas.getContext('2d')!;ctx.fillStyle='#00cc44';ctx.fillRect(0,0,2000,1000);img.src=canvas.toDataURL();await img.decode();});
  capture=await ChromeCapture.attach(page,{documentId:'large-decoded',onChange:()=>{}});
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='large-decoded')?.resourceId,{timeout:3000}).toBeTruthy();
  const node=flat((await capture.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='large-decoded')!,resource=capture.resources.get('large-decoded',node.resourceId!)!;const info=await sharp(resource.bytes).metadata();
  expect(info.width!*info.height!).toBeLessThanOrEqual(1000000);expect(info.width).toBeGreaterThan(1000);expect(node.style?.width).toBe('200px');expect(node.style?.height).toBe('100px');expect((await sharp(resource.bytes).stats()).channels[1].mean).toBeGreaterThan(180);
 }finally{await capture?.dispose();await browser.close();}
},15000);

it('keeps a resource identity for identical bytes but replaces and releases genuinely changed content',async()=>{
 const red=await sharp({create:{width:10,height:10,channels:3,background:'#ff0000'}}).png().toBuffer(),blue=await sharp({create:{width:10,height:10,channels:3,background:'#0000ff'}}).png().toBuffer();let image=red;
 const site=createServer((q,r)=>{if(q.url==='/image.png'){r.writeHead(200,{'content-type':'image/png','content-length':image.length,'cache-control':'no-store'});r.end(image);}else{r.setHeader('content-type','text/html');r.end('<main>resource identity</main>');}});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(site.address() as {port:number}).port,browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto(origin);capture=await ChromeCapture.attach(page,{documentId:'same-bytes',onChange:()=>{}});const load=()=>page.evaluate(()=>fetch('/image.png',{cache:'no-store'}).then(r=>r.arrayBuffer()).then(()=>{}));
  await load();await expect.poll(()=>capture!.resources.mapping()[origin+'/image.png']).toBeTruthy();const first=capture.resources.mapping()[origin+'/image.png'];
  await load();await page.waitForTimeout(200);expect(capture.resources.mapping()[origin+'/image.png']).toBe(first);
  image=blue;await load();await expect.poll(()=>capture!.resources.mapping()[origin+'/image.png']).not.toBe(first);expect(capture.resources.get('same-bytes',first)).toBeNull();
 }finally{await capture?.dispose();await browser.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},15000);

it('keeps the canvas pixel allocation within budget even for source-controlled extreme image geometry',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent(`<img src="${png}">`);await page.locator('img').evaluate(async(img:HTMLImageElement)=>{await img.decode();Object.defineProperties(img,{naturalWidth:{get:()=>1},naturalHeight:{get:()=>2000000}});const create=document.createElement.bind(document);(window as any).maxCanvasPixels=0;document.createElement=((...args:any[])=>{const node=(create as any)(...args);if(node instanceof HTMLCanvasElement){const get=node.getContext.bind(node);node.getContext=((...values:any[])=>{(window as any).maxCanvasPixels=Math.max((window as any).maxCanvasPixels,node.width*node.height);return(get as any)(...values);}) as any;}return node;}) as any;});
  capture=await ChromeCapture.attach(page,{documentId:'bounded-geometry',onChange:()=>{}});await capture.resources.prime();expect(await page.evaluate(()=>(window as any).maxCanvasPixels)).toBeGreaterThan(0);expect(await page.evaluate(()=>(window as any).maxCanvasPixels)).toBeLessThanOrEqual(1000000);
 }finally{await capture?.dispose();await browser.close();}
},15000);
