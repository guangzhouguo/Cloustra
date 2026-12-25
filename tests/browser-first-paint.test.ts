import {test,expect} from 'vitest';
import {chromium,webkit} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';

test.each(['chromium','webkit'] as const)('%s canonical handoff does not restart the entrance animation of visible streamed content',async engine=>{
 const browser=await({chromium,webkit}[engine]).launch(),page=await browser.newPage();
 try{
  const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((n,html)=>(n as HTMLIFrameElement).srcdoc=html,html);
  await page.evaluate(()=>{const c=new MessageChannel();(window as any).port=c.port1;c.port1.onmessage=e=>{if(e.data.type==='ready')(window as any).ready=true;};document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[c.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).ready)).toBe(true);
  const send=(value:unknown)=>page.evaluate(v=>(window as any).port.postMessage(v),value),frame=page.frameLocator('iframe'),snapshot={documentId:'animated',revision:0,url:'https://fixture.test/',title:'Streaming',projection:{localScroll:true,canonical:false},nodes:[{id:1,tag:'body',children:[]}]};
  await send({type:'snapshot',value:snapshot});
  await send({type:'network',documentId:'animated',events:[{kind:'html',tokens:[{kind:'style',id:'theme',url:'https://fixture.test/',text:'.entrance{animation:enter 300ms both}@keyframes enter{from{opacity:0}to{opacity:1}}'},{kind:'start',tag:'body',attrs:{}},{kind:'text',text:'\n'},{kind:'start',tag:'main',attrs:{class:'entrance'}},{kind:'text',text:'Streamed content'},{kind:'end',tag:'main'}]}]});
  const content=frame.locator('main');await expect.poll(()=>content.evaluate(n=>getComputedStyle(n).opacity)).toBe('1');
  // Start sampling before the snapshot so a short disappear/reappear cannot
  // pass merely because a polling assertion waited for the animation to end.
  await content.evaluate(n=>{const w=window as any;w.original=n;w.samples=[];w.sampling=true;const sample=()=>{w.samples.push(Number(getComputedStyle(document.querySelector('main')!).opacity));if(w.sampling)requestAnimationFrame(sample);};requestAnimationFrame(sample);});
  await send({type:'snapshot',value:{...snapshot,revision:1,projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:[{id:4,text:'\n'},{id:2,tag:'main',attrs:{class:'entrance'},children:[{id:3,text:'Canonical content'}]}]}]}});
  await expect.poll(()=>content.textContent()).toBe('Canonical content');
  const result=await content.evaluate(async n=>{await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));const w=window as any;w.sampling=false;return{same:n===w.original,min:Math.min(...w.samples)};});
  expect(result).toEqual({same:true,min:1});
  // Once claimed by a canonical id, a same-position element must not be
  // recycled for a different id. Otherwise stale cleanup removes the new page.
  await send({type:'snapshot',value:{...snapshot,revision:2,projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:[{id:4,text:'\n'},{id:5,tag:'main',attrs:{class:'entrance'},children:[{id:6,text:'Replacement content'}]}]}]}});
  await expect.poll(()=>content.textContent()).toBe('Replacement content');expect(await content.evaluate(n=>n===(window as any).original)).toBe(false);
  await send({type:'patch',value:{documentId:'animated',revision:3,ops:[{kind:'text',id:6,text:'Updated replacement'}]}});await expect.poll(()=>content.textContent()).toBe('Updated replacement');
 }finally{await browser.close();}
},15000);

test.each(['chromium','webkit'] as const)('%s first paint waits for current CSS, keeps later updates visible and bounds missing styles',async engine=>{
 const browser=await({chromium,webkit}[engine]).launch(),page=await browser.newPage();
 try{
  const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((n,html)=>(n as HTMLIFrameElement).srcdoc=html,html);
  await page.evaluate(()=>{const c=new MessageChannel();(window as any).port=c.port1;c.port1.onmessage=e=>{if(e.data.type==='ready')(window as any).ready=true;};document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[c.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).ready)).toBe(true);
  const send=(value:unknown)=>page.evaluate(v=>(window as any).port.postMessage(v),value),frame=page.frameLocator('iframe'),opacity=()=>frame.locator('html').evaluate(n=>getComputedStyle(n).opacity),snapshot=(documentId:string,styleSequence?:number)=>({documentId,revision:0,url:'https://fixture.test/',title:'First paint',projection:{localScroll:true,canonical:true,styleSequence},nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',children:[{id:3,text:'Content'}]}]}]});
  await send({type:'snapshot',value:snapshot('current',7)});await expect.poll(opacity).toBe('0');
  await send({type:'network',documentId:'current',events:[{kind:'inline-styles',sequence:6,manifest:true,styles:[{id:'old',url:'https://fixture.test/',text:'p{color:red}'}]}]});expect(await opacity()).toBe('0');
  const url='https://fixture.test/theme.css',css='p{color:rgb(17,34,51)}';await send({type:'network',documentId:'current',events:[{kind:'inline-styles',sequence:7,manifest:true,styles:[{id:'current',url,href:url,text:''}]}]});expect(await opacity()).toBe('0');
  const resource={kind:'resource',id:'css',url,mime:'text/css',size:css.length};await send({type:'network',documentId:'current',events:[{...resource,offset:0,data:Buffer.from(css.slice(0,10)).toString('base64')}]});expect(await opacity()).toBe('0');
  await send({type:'network',documentId:'current',events:[{...resource,offset:10,data:Buffer.from(css.slice(10)).toString('base64')}]});await expect.poll(opacity).toBe('1');expect(await frame.locator('p').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');
  await send({type:'snapshot',value:{...snapshot('current',8),revision:1}});expect(await opacity()).toBe('1');
  await send({type:'snapshot',value:snapshot('legacy')});await expect.poll(opacity).toBe('1');
  await send({type:'snapshot',value:snapshot('missing',1)});await expect.poll(opacity).toBe('0');await expect.poll(opacity,{timeout:6500}).toBe('1');
 }finally{await browser.close();}
},15000);

test.each(['chromium','webkit'] as const)('%s a streamed page never disappears when its canonical snapshot follows visible content',async engine=>{
 const browser=await({chromium,webkit}[engine]).launch(),page=await browser.newPage();
 try{const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((n,html)=>(n as HTMLIFrameElement).srcdoc=html,html);
  await page.evaluate(()=>{const c=new MessageChannel();(window as any).port=c.port1;c.port1.onmessage=e=>{if(e.data.type==='ready')(window as any).ready=true;};document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[c.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).ready)).toBe(true);
  const send=(value:unknown)=>page.evaluate(v=>(window as any).port.postMessage(v),value),frame=page.frameLocator('iframe'),snapshot={documentId:'streamed',revision:0,url:'https://fixture.test/',title:'Streaming',projection:{localScroll:true,canonical:false},nodes:[{id:1,tag:'body',children:[]}]};
  await send({type:'snapshot',value:snapshot});await send({type:'network',documentId:'streamed',events:[{kind:'html',tokens:[{kind:'start',tag:'body',attrs:{}},{kind:'start',tag:'p',attrs:{id:'early'}},{kind:'text',text:'Already visible'},{kind:'end',tag:'p'}]}]});
  await expect.poll(()=>frame.locator('#early').textContent()).toBe('Already visible');await frame.locator('#early').evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await send({type:'snapshot',value:{...snapshot,revision:1,projection:{localScroll:true,canonical:true,styleSequence:3},nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',attrs:{id:'early'},children:[{id:3,text:'Already visible'}]}]}]}});
  expect(await frame.locator('html').evaluate(n=>getComputedStyle(n).opacity)).toBe('1');
  await send({type:'network',documentId:'streamed',events:[{kind:'inline-styles',sequence:3,manifest:true,styles:[{id:'theme',url:'https://fixture.test/',text:'p{color:rgb(17,34,51)}'}]}]});await expect.poll(()=>frame.locator('#early').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(17, 34, 51)');
  // A new document resets presentation state. Receiving only an empty body
  // must not disable its first-paint CSS barrier.
  await send({type:'snapshot',value:{...snapshot,documentId:'next',projection:{localScroll:true,canonical:true}}});await frame.locator('body').evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  await send({type:'snapshot',value:{...snapshot,documentId:'next',revision:1,projection:{localScroll:true,canonical:true,styleSequence:4},nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',children:[{id:3,text:'Next document'}]}]}]}});await expect.poll(()=>frame.locator('html').evaluate(n=>getComputedStyle(n).opacity)).toBe('0');
  await send({type:'network',documentId:'next',events:[{kind:'inline-styles',sequence:4,manifest:true,styles:[]}]});await expect.poll(()=>frame.locator('html').evaluate(n=>getComputedStyle(n).opacity)).toBe('1');
 }finally{await browser.close();}
},15000);
