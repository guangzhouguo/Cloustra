import {it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {ChromeCapture} from '../src/server/browser/chrome/capture.js';
import type {ChromeDelta,ChromeNode} from '../src/shared/chrome-browser.js';
import {vi} from 'vitest';
import sharp from 'sharp';
import {readFile} from 'node:fs/promises';
const flatten=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flatten(n.children??[])]);
it('retains a selected hidden option because it supplies the native select display value',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<select><option style="display:none" selected value="placeholder">请选择国家</option><option value="cn">中国</option></select>');capture=await ChromeCapture.attach(page,{documentId:'placeholder-option',onChange:()=>{}});const nodes=flatten(await capture.snapshot());expect(nodes.find(n=>n.tag==='select')?.value).toBe('placeholder');const option=nodes.find(n=>n.tag==='option'&&n.attrs?.value==='placeholder');expect(option).toBeDefined();expect(option!.children?.[0].text).toBe('请选择国家');
 }finally{await capture?.dispose();await browser.close();}
},10000);
it('collects the initial document once before making the replica available',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<main>'+'<p>initial content</p>'.repeat(500)+'</main>');await page.evaluate(()=>{const original=window.getComputedStyle;(window as any).styleReads=0;window.getComputedStyle=(...args)=>{(window as any).styleReads++;return original(...args);};});capture=await ChromeCapture.attach(page,{documentId:'one-pass',onChange:()=>{}});expect(await page.evaluate(()=>(window as any).styleReads)).toBeLessThan(600);
 }finally{await capture?.dispose();await browser.close();}
},10000);
it('does not count non-rendered subtrees against the live page limit and discovers them when shown',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<h1>First content</h1><section hidden id="hidden"></section>');await page.locator('#hidden').evaluate(n=>{n.innerHTML='<span>hidden</span>'.repeat(22000);});capture=await ChromeCapture.attach(page,{documentId:'hidden',onChange:()=>{}});expect(flatten(await capture.snapshot()).length).toBeLessThan(10);await page.locator('#hidden').evaluate(n=>{n.innerHTML='<p>now visible</p>';n.removeAttribute('hidden');});await expect.poll(async()=>JSON.stringify(await capture!.snapshot())).toContain('now visible');
 }finally{await capture?.dispose();await browser.close();}
},10000);

it('captures scroll changes without recomputing the styles of every page element',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;const changes:ChromeDelta[]=[];
 try{await page.setContent('<main>'+ '<p>content</p>'.repeat(500)+'</main>');capture=await ChromeCapture.attach(page,{documentId:'scroll',onChange:d=>changes.push(d)});await page.waitForTimeout(200);await page.evaluate(()=>{const original=window.getComputedStyle;(window as any).styleReads=0;window.getComputedStyle=(...args)=>{(window as any).styleReads++;return original(...args);};scrollTo(0,400);});await expect.poll(()=>changes.some(d=>d.ops.some(op=>op.kind==='state'&&op.node.scrollTop===400))).toBe(true);expect(await page.evaluate(()=>(window as any).styleReads)).toBeLessThan(10);
 }finally{await capture?.dispose();await browser.close();}
},10000);
it('finishes an in-flight preview capture before completing disposal for a mode switch',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let release=()=>{},started=()=>{},capture:ChromeCapture|undefined;const original=page.screenshot.bind(page),waiting=new Promise<void>(r=>started=r);
 try{await page.setContent('<svg width="30" height="20"><rect width="30" height="20" fill="red"/></svg>');vi.spyOn(page,'screenshot').mockImplementation(async options=>{started();await new Promise<void>(r=>release=r);return original(options as any);});capture=await ChromeCapture.attach(page,{documentId:'dispose',onChange:()=>{}});await waiting;let disposed=false;const closing=capture.dispose().then(()=>{disposed=true;});await page.waitForTimeout(60);expect(disposed).toBe(false);release();await closing;expect(capture.resources.mapping()).toEqual({});
 }finally{release();await capture?.dispose();await browser.close();}
},10000);
it('recovers already-loaded web fonts through document-scoped bounded resources',async()=>{
 const bytes=await readFile('tests/fixtures/fonts/IBMPlexSans-Regular.woff2'),server=createServer((q,r)=>{if(q.url==='/font.woff2'){r.writeHead(200,{'Content-Type':'font/woff2'});r.write(bytes);r.end();return;}r.setHeader('Content-Type','text/html');r.end('<style>@font-face{font-family:"Projection Test";src:url(/font.woff2)}p{font-family:"Projection Test"}</style><p>Font projection</p>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);await page.evaluate(()=>document.fonts.ready);capture=await ChromeCapture.attach(page,{documentId:'web-font',onChange:()=>{}});await expect.poll(async()=>(await capture!.snapshot())[0].fonts?.some(f=>f.family==='Projection Test'),{timeout:4000}).toBe(true);const font=(await capture.snapshot())[0].fonts!.find(f=>f.family==='Projection Test')!,resource=capture.resources.get('web-font',font.resourceId);expect(resource?.mime).toBe('font/woff2');expect(resource?.bytes.length).toBe(bytes.length);expect(capture.resources.get('other',font.resourceId)).toBeNull();
 }finally{await capture?.dispose();await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
},10000);
it('refreshes inline SVG pixels after a drawing mutation',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<svg id="drawing" width="30" height="20"><rect width="30" height="20" fill="red"/></svg>');capture=await ChromeCapture.attach(page,{documentId:'drawing',onChange:()=>{}});await expect.poll(async()=>flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='drawing')?.resourceId).toBeTruthy();const old=flatten(await capture.snapshot()).find(n=>n.attrs?.id==='drawing')!.resourceId;await page.locator('rect').evaluate(n=>n.setAttribute('fill','blue'));await expect.poll(async()=>{const id=flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='drawing')?.resourceId;return !!id&&id!==old;}).toBe(true);const id=flatten(await capture.snapshot()).find(n=>n.attrs?.id==='drawing')!.resourceId!;await expect.poll(()=>capture!.resources.get('drawing',id)).toBeTruthy();const stats=await sharp(capture.resources.get('drawing',id)!.bytes).stats();expect(stats.channels[2].mean).toBeGreaterThan(230);expect(capture.resources.get('drawing',old!)).toBeNull();
 }finally{await capture?.dispose();await browser.close();}
},10000);
it('refreshes an iframe preview after its delayed new document finishes loading',async()=>{
 const server=createServer((q,r)=>{r.setHeader('Content-Type','text/html');if(q.url==='/blue'){setTimeout(()=>r.end('<style>html,body{margin:0;background:blue}</style>'),500);return;}r.end('<style>html,body{margin:0;background:red}</style>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent(`<iframe id="embedded" style="border:0;width:80px;height:50px" src="${origin}/red"></iframe>`);capture=await ChromeCapture.attach(page,{documentId:'embed',onChange:()=>{}});await expect.poll(async()=>flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='embedded')?.resourceId).toBeTruthy();await page.locator('iframe').evaluate((n,url)=>n.setAttribute('src',url),origin+'/blue');await page.waitForTimeout(250);await capture.resources.prime();await page.frameLocator('iframe').locator('body').evaluate(()=>document.readyState==='complete');await expect.poll(async()=>{const id=flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='embedded')?.resourceId,r=id?capture!.resources.get('embed',id):null;if(!r)return false;return (await sharp(r.bytes).stats()).channels[2].mean>230;},{timeout:4000}).toBe(true);
 }finally{await capture?.dispose();await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
},10000);
it('retries a visual preview after reflow instead of publishing pixels from old coordinates',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined,release=()=>{};const original=page.screenshot.bind(page);let started=()=>{},first=true;const waiting=new Promise<void>(r=>started=r);
 try{await page.setContent('<svg id="moving" style="margin-left:50vw" width="30" height="20"><rect width="30" height="20" fill="blue"/></svg>');vi.spyOn(page,'screenshot').mockImplementation(async options=>{if(first){first=false;started();await new Promise<void>(r=>release=r);}return original(options as any);});capture=await ChromeCapture.attach(page,{documentId:'moving',onChange:()=>{}});await waiting;await page.setViewportSize({width:800,height:600});release();await expect.poll(async()=>flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='moving')?.resourceId,{timeout:4000}).toBeTruthy();const node=flatten(await capture.snapshot()).find(n=>n.attrs?.id==='moving')!,bytes=capture.resources.get('moving',node.resourceId!)!.bytes,stats=await sharp(bytes).stats();expect(stats.channels[2].mean).toBeGreaterThan(230);expect(stats.channels[0].mean).toBeLessThan(25);
 }finally{release();await capture?.dispose();await browser.close();}
},10000);
it('projects already loaded SVG and chunked images as inert raster resources',async()=>{
 const server=createServer((q,r)=>{if(q.url==='/logo.svg'){r.writeHead(200,{'Content-Type':'image/svg+xml'});r.write('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="20"><rect width="60" height="20" fill="red"/></svg>');r.end();}else {r.setHeader('Content-Type','text/html');r.end('<img id="logo" src="/logo.svg"><svg id="inline" width="30" height="20"><rect width="30" height="20" fill="blue"/></svg>');}});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);capture=await ChromeCapture.attach(page,{documentId:'svg',onChange:()=>{}});
 await expect.poll(async()=>flatten(await capture!.snapshot()).filter(n=>['logo','inline'].includes(n.attrs?.id??'')&&n.resourceId).length,{timeout:5000}).toBe(2);
 for(const node of flatten(await capture.snapshot()).filter(n=>['logo','inline'].includes(n.attrs?.id??''))){const resource=capture.resources.get('svg',node.resourceId!);expect(node.tag).toBe('img');expect(resource?.mime).toBe('image/png');expect(resource!.bytes.length).toBeGreaterThan(10);}
 }finally{await capture?.dispose();await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
},12000);
it('reports incremental website changes and direct control-property writes while idle pages stay silent',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.setContent('<style>.red{color:rgb(255,0,0)}</style><main><p id="result">before</p><input id="edit"><input type="password" value="private-secret"><input type="hidden" value="hidden-token"></main>');const changes:ChromeDelta[]=[];
 capture=await ChromeCapture.attach(page,{documentId:'doc',onChange:d=>changes.push(d)});const initial=await capture.snapshot();expect(JSON.stringify(initial)).not.toContain('private-secret');expect(JSON.stringify(initial)).not.toContain('hidden-token');expect(flatten(initial).find(n=>n.attrs?.id==='edit')).toBeDefined();
 await page.evaluate(()=>{document.querySelector('#result')!.textContent='after';document.querySelector('#result')!.className='red';(document.querySelector('#edit') as HTMLInputElement).value='from script';history.pushState(null,'','#changed');document.title='Updated';});
 await expect.poll(()=>JSON.stringify(changes)).toContain('from script');expect(JSON.stringify(changes)).toContain('after');expect(JSON.stringify(changes)).toContain('255, 0, 0');expect(JSON.stringify(changes)).toContain('Updated');
 const count=changes.length;await new Promise(r=>setTimeout(r,2000));expect(changes).toHaveLength(count);
 }finally{await capture?.dispose();await browser.close();}
},15000);
it('rejects oversized and deeply nested documents instead of returning an operable partial tree',async()=>{
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();
 try{await page.setContent('<main></main>');await page.evaluate(()=>{let n=document.querySelector('main')!;for(let i=0;i<130;i++)n=n.appendChild(document.createElement('div'));});await expect(ChromeCapture.attach(page,{documentId:'depth',onChange:()=>{}})).rejects.toThrow(/页面|范围/);
 await page.setContent('<main></main>');await page.evaluate(()=>{document.querySelector('main')!.append(...Array.from({length:20001},()=>document.createElement('span')));});await expect(ChromeCapture.attach(page,{documentId:'count',onChange:()=>{}})).rejects.toThrow(/页面|范围/);
 }finally{await browser.close();}
},15000);
it('maps newly loaded validated images and refuses oversized resource bodies',async()=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
 const server=createServer((q,r)=>{if(q.url==='/'){r.setHeader('Content-Type','text/html');r.end('<main></main>');return;}const bytes=q.url==='/large'?Buffer.alloc(4*1024*1024+1):png;r.setHeader('Content-Type','image/png');r.setHeader('Content-Length',bytes.length);r.end(bytes);});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const browser=await chromium.launch({channel:'chrome'}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{await page.goto(origin);await page.setContent('<main id="root"></main>');capture=await ChromeCapture.attach(page,{documentId:'images',onChange:()=>{}});await page.evaluate(origin=>{for(const path of ['/small','/large']){const img=document.createElement('img');img.src=origin+path;img.id=path.slice(1);document.querySelector('main')!.append(img);}},origin);
 await expect.poll(async()=>flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='small')?.resourceId,{timeout:1500}).toBeTruthy();const nodes=flatten(await capture.snapshot()),image=nodes.find(n=>n.attrs?.id==='small')!;expect(capture.resources.get('images',image.resourceId!)?.mime).toBe('image/png');expect(nodes.find(n=>n.attrs?.id==='large')?.resourceId).toBeUndefined();expect(capture.resources.get('other',image.resourceId!)).toBeNull();
 }finally{await capture?.dispose();await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
},15000);
it('preserves combobox Enter semantics without changing ordinary multiline textareas',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage();let capture:ChromeCapture|undefined;
 try{
  await page.setContent('<textarea id="search" role="combobox" rows="2"></textarea><textarea id="notes" rows="3"></textarea>');capture=await ChromeCapture.attach(page,{documentId:'search-semantics',onChange:()=>{}});
  const nodes=flatten(await capture.snapshot());expect(nodes.find(n=>n.attrs?.id==='search')?.remoteEnter).toBe(true);expect(nodes.find(n=>n.attrs?.id==='notes')?.remoteEnter).toBe(false);
  await page.locator('#search').evaluate(n=>n.removeAttribute('role'));await expect.poll(async()=>flatten(await capture!.snapshot()).find(n=>n.attrs?.id==='search')?.remoteEnter).toBe(false);
 }finally{await capture?.dispose();await browser.close();}
},10000);
