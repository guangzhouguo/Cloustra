import {expect,it,vi} from 'vitest';
import {chromium} from 'playwright-core';
import {ChromeCapture} from '../src/server/browser/chrome/capture.js';
import type {ChromeNode} from '../src/shared/chrome-browser.js';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';

const flat=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flat(n.children??[])]);
it('delivers a decoded image while source mutations keep arriving instead of waiting for a quiet page',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<main><output>idle</output></main>');capture=await ChromeCapture.attach(page,{documentId:'continuous-resources',onChange:()=>{}});await capture.resources.prime();await page.waitForTimeout(200);
  await page.evaluate(()=>{const image=document.createElement('img');image.id='decoded';image.src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';document.querySelector('main')!.append(image);let n=0;(window as any).activity=setInterval(()=>{document.querySelector('output')!.textContent=String(++n);},16);});
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='decoded')?.resourceId,{timeout:1200}).toBeTruthy();
  const image=flat((await capture.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='decoded')!;expect(capture.resources.get('continuous-resources',image.resourceId!)?.mime).toBe('image/png');expect(await page.locator('output').innerText()).not.toBe('idle');
 }finally{await page.evaluate(()=>clearInterval((window as any).activity)).catch(()=>{});await capture?.dispose();await browser.close();}
},10000);

it('refreshes source dimensions when a late web font changes layout without DOM mutations',async()=>{
 const bytes=await readFile('tests/fixtures/fonts/IBMPlexSans-Regular.woff2'),site=createServer((q,r)=>{if(q.url==='/font.woff2'){r.writeHead(200,{'Content-Type':'font/woff2','Content-Length':bytes.length});r.end(bytes);return;}r.setHeader('Content-Type','text/html');r.end('<style>#text{display:inline-block;font-family:"Late Font",monospace;font-size:32px}</style><span id="text">iiiiiiiiiiiiWWWW</span>');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto('http://127.0.0.1:'+(site.address() as {port:number}).port);capture=await ChromeCapture.attach(page,{documentId:'late-font-layout',onChange:()=>{}});await page.waitForTimeout(300);const before=flat((await capture.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='text')!.style!.width;
  await page.evaluate(async()=>{const face=new FontFace('Late Font','url(/font.woff2)');document.fonts.add(face);await face.load();});const actual=await page.locator('#text').evaluate(n=>getComputedStyle(n).width);expect(actual).not.toBe(before);
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='text')!.style!.width).toBe(actual);expect((await capture.snapshotState({progressive:true})).nodes[0].fonts?.some(f=>f.family==='Late Font')).toBe(true);
 }finally{await capture?.dispose();await browser.close();site.closeAllConnections();await new Promise<void>(r=>site.close(()=>r()));}
},10000);

it('keeps a resource request made during an in-flight scan for a serialized follow-up',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined,release=()=>{},blocked=false;const gate=new Promise<void>(r=>release=r),evaluate=page.evaluate.bind(page);
 try{await page.setContent('<main></main>');capture=await ChromeCapture.attach(page,{documentId:'follow-up-resource',onChange:()=>{}});await capture.resources.prime();await page.waitForTimeout(200);
  const spy=vi.spyOn(page,'evaluate').mockImplementation(async(...args:any[])=>{const value=await (evaluate as any)(...args);if(!blocked){blocked=true;await gate;}return value;});
  const scanning=capture.resources.prime();await expect.poll(()=>blocked).toBe(true);
  await evaluate(()=>{const image=document.createElement('img');image.id='late';image.src='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';document.querySelector('main')!.append(image);});
  await page.waitForTimeout(250);release();await scanning;
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='late')?.resourceId,{timeout:1200}).toBeTruthy();spy.mockRestore();
 }finally{release();await capture?.dispose();await browser.close();}
},10000);

it('publishes resource-only changes without rereading every node style',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;const changes:any[]=[];
 try{await page.setContent('<main>'+'<p>unchanged text</p>'.repeat(500)+'<img id="image"></main>');capture=await ChromeCapture.attach(page,{documentId:'resource-lane',onChange:d=>changes.push(d)});await capture.resources.prime();await page.waitForTimeout(250);const before=flat((await capture.snapshotState({progressive:true})).nodes).find(n=>n.attrs?.id==='image')!;
  await page.evaluate(()=>{const original=window.getComputedStyle;(window as any).styleReads=0;window.getComputedStyle=(...args)=>{(window as any).styleReads++;return original(...args);};const c=(window as any).__butlerChromeCollector,image=document.querySelector('#image')!;c.resources({[c.resourceKey(image)]:'validated-image-resource'},[]);});
  await expect.poll(async()=>flat((await capture!.snapshotState({progressive:true})).nodes).find(n=>n.id===before.id)?.resourceId).toBe('validated-image-resource');expect(await page.evaluate(()=>(window as any).styleReads)).toBe(0);expect(changes.at(-1).ops).toHaveLength(1);
 }finally{await capture?.dispose();await browser.close();}
},10000);
