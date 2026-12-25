import {it,expect} from 'vitest';
import {chromium,type Browser,type Page} from 'playwright-core';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {ChromeRenderCapture} from '../src/server/browser/chrome/render-capture.js';
import type {ChromeRenderFrame} from '../src/shared/chrome-render.js';
type Captured={frame:ChromeRenderFrame;bytes:Buffer};
async function colors(decoder:Page,value:Captured){return decoder.evaluate(async data=>{const image=new Image();image.src='data:image/jpeg;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;const ctx=canvas.getContext('2d')!;ctx.drawImage(image,0,0);return [20,90,160,230].map(x=>Array.from(ctx.getImageData(x,20,1,1).data).slice(0,3));},value.bytes.toString('base64'));}
const closeTo=(actual:number[],expected:number[])=>actual.every((n,i)=>Math.abs(n-expected[i])<25);
it('streams actual Canvas, SVG and cross-origin pixels, suppresses duplicate rasters and invalidates resized coordinates',async()=>{
 const child=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<body style="margin:0;background:#0000ff">');});await new Promise<void>(r=>child.listen(0,'127.0.0.1',r));
 const childOrigin='http://127.0.0.1:'+(child.address() as {port:number}).port,html=(await readFile('tests/fixtures/chrome-render-source.html','utf8')).replace('FRAME_ORIGIN',childOrigin);
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end(html);});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 let browser:Browser|undefined,capture:ChromeRenderCapture|undefined;const seen:Captured[]=[],invalidated:string[]=[],errors:Error[]=[];
 try{browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage({viewport:{width:320,height:480}}),decoder=await browser.newPage();await decoder.goto('about:blank');await page.goto('http://127.0.0.1:'+(site.address() as {port:number}).port);
  capture=await ChromeRenderCapture.attach(page,{width:320,height:480,onFrame:(frame,bytes)=>seen.push({frame,bytes:Buffer.from(bytes)}),onInvalidated:id=>invalidated.push(id),onError:e=>errors.push(e)});
  await expect.poll(async()=>seen.length>0&&(await colors(decoder,seen.at(-1)!)).slice(0,3).every((pixel,i)=>closeTo(pixel,[[255,0,0],[0,255,0],[0,0,255]][i])),{timeout:6000}).toBe(true);
  const first=seen.at(-1)!,size=seen.length;await new Promise(r=>setTimeout(r,250));expect(seen).toHaveLength(size);
  await page.getByRole('button',{name:'Menu'}).click();await expect.poll(async()=>seen.length>size&&closeTo((await colors(decoder,seen.at(-1)!))[3],[255,128,0]),{timeout:5000}).toBe(true);
  await capture.resize(280,360);await expect.poll(()=>seen.at(-1)?.frame.width===280&&seen.at(-1)?.frame.height===360).toBe(true);
  expect(seen.at(-1)!.frame.viewportId).not.toBe(first.frame.viewportId);expect(invalidated.length).toBeGreaterThan(0);expect(errors).toEqual([]);
  await capture.resize(480,600);await expect.poll(()=>seen.at(-1)?.frame.width===480&&seen.at(-1)?.frame.height===600).toBe(true);const larger=seen.length;
  await page.evaluate(()=>document.querySelector('#menu')!.setAttribute('style','display:block;background:#ff00ff'));
  await expect.poll(async()=>seen.length>larger&&closeTo((await colors(decoder,seen.at(-1)!))[3],[255,0,255]),{timeout:5000}).toBe(true);
  await capture.dispose();capture=undefined;const count=seen.length;await page.evaluate(()=>document.body.style.background='black');await new Promise(r=>setTimeout(r,150));expect(seen).toHaveLength(count);
 }finally{await capture?.dispose();await browser?.close();site.closeAllConnections();child.closeAllConnections();await Promise.all([new Promise<void>(r=>site.close(()=>r())),new Promise<void>(r=>child.close(()=>r()))]);}
},20000);
