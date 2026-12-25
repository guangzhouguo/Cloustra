import {it,expect} from 'vitest';
import {build} from 'vite';
import {createServer} from 'node:http';
import {chromium,webkit} from 'playwright-core';
async function bundle(entry:string,name:string){const result=await build({configFile:false,publicDir:false,logLevel:'silent',build:{write:false,target:'es2022',lib:{entry,name,formats:['iife']}}}),output=Array.isArray(result)?result[0]:result,chunk=('output'in output?output.output:[]).find(v=>v.type==='chunk');if(!chunk||chunk.type!=='chunk')throw Error('missing bundle');return chunk.code;}
it('preserves a complete large stylesheet and later sheets in bounded rule chunks',async()=>{
 const script=await bundle('extensions/daily-chrome/styles.ts','SourceStyles'),css=Array.from({length:55000},(_,n)=>`.unused${n}{padding:0;margin:0}`).join('')+'h1{color:rgb(12,34,56)}';
 const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/large.css'?'text/css':'text/html');res.end(req.url==='/large.css'?css:'<link rel="stylesheet" href="/large.css"><style>p{color:red}</style><h1>NBA</h1><p>Later sheet</p>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+(server.address() as {port:number}).port,browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto(origin);await page.addScriptTag({content:script});await page.evaluate(()=>{(window as any).events=[];(window as any).SourceStyles.observeDailyStyles('document',(v:unknown)=>(window as any).events.push(v));});
  const initial=await page.evaluate(()=>(window as any).events.at(-1));
  expect(initial.styles.map((s:any)=>s.text).join('')).toContain('color: rgb(12, 34, 56)');
  expect(initial.styles.some((s:any)=>s.text.includes('color: red'))).toBe(true);
  expect(initial.styles.every((s:any)=>s.text.length<=1048576)).toBe(true);
  await page.evaluate(()=>document.styleSheets[0].insertRule('h1{color:blue}',document.styleSheets[0].cssRules.length));await expect.poll(()=>page.evaluate(()=>(window as any).events.length)).toBeGreaterThan(1);
  const updated=await page.evaluate(()=>(window as any).events.at(-1));expect(updated.styles.map((s:any)=>s.text).join('')).toContain('color: blue');expect(updated.styles.every((s:any)=>s.text.length<=1048576)).toBe(true);
 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
},20000);
it('captures linked CSSOM edits made before the observer is first attached',async()=>{
 const script=await bundle('extensions/daily-chrome/styles.ts','SourceStyles'),server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/style.css'?'text/css':'text/html');res.end(req.url==='/style.css'?'h1{color:red}':'<link rel="stylesheet" href="/style.css"><h1>Source</h1>');});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.goto('http://127.0.0.1:'+(server.address() as {port:number}).port);await page.evaluate(()=>document.styleSheets[0].insertRule('h1{color:blue}',1));await page.addScriptTag({content:script});const manifest=await page.evaluate(()=>{let manifest:any;(window as any).SourceStyles.observeDailyStyles('document',(v:unknown)=>manifest=v);return manifest;});expect(manifest.styles.map((s:any)=>s.text).join('')).toContain('color: blue');
 }finally{await browser.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
},10000);
it('retains in-place declaration edits when a later style metadata change flushes the cascade',async()=>{
 const script=await bundle('extensions/daily-chrome/styles.ts','SourceStyles'),browser=await chromium.launch({channel:'chrome'});
 try{const page=await browser.newPage();await page.setContent('<style>h1{color:red}</style><h1>Source</h1>');await page.addScriptTag({content:script});await page.evaluate(()=>{(window as any).events=[];(window as any).SourceStyles.observeDailyStyles('document',(v:unknown)=>(window as any).events.push(v));(document.styleSheets[0].cssRules[0] as CSSStyleRule).style.color='blue';document.styleSheets[0].media.mediaText='all';});await expect.poll(()=>page.evaluate(()=>(window as any).events.length)).toBeGreaterThan(1);const manifest=await page.evaluate(()=>(window as any).events.at(-1));expect(manifest.styles.map((s:any)=>s.text).join('')).toContain('color: blue');
 }finally{await browser.close();}
},10000);
it.each(['chrome','webkit'] as const)('keeps a disabled sheet disabled after cascade reordering in %s',async engine=>{
 const script=await bundle('src/client/chrome-browser/network-preview.ts','ReceiverStyles'),browser=await(engine==='chrome'?chromium.launch({channel:'chrome'}):webkit.launch());
 try{const page=await browser.newPage();await page.setContent('<h1>Source</h1>');await page.addScriptTag({content:script});await page.evaluate(()=>{const view=(window as any).view=(window as any).ReceiverStyles.createNetworkPreview(),a={id:'a',url:'https://site.test/',text:'h1{color:red}'},b={id:'b',url:'https://site.test/',text:'h1{color:blue!important}',disabled:true};(window as any).sheets=[a,b];view.apply({kind:'inline-styles',manifest:true,styles:[a,b]});});expect(await page.locator('h1').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(255, 0, 0)');await page.evaluate(()=>{const [a,b]=(window as any).sheets;(window as any).view.apply({kind:'inline-styles',manifest:true,styles:[b,a]});});expect(await page.locator('h1').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(255, 0, 0)');
 }finally{await browser.close();}
},10000);
it.each(['chrome','webkit'] as const)('renders a large cached sheet and retains unchanged style nodes in %s',async engine=>{
 const script=await bundle('src/client/chrome-browser/network-preview.ts','ReceiverStyles'),browser=await(engine==='chrome'?chromium.launch({channel:'chrome'}):webkit.launch());
 try{const page=await browser.newPage();await page.setContent('<h1>Readable NBA</h1>');await page.addScriptTag({content:script});
  await page.evaluate(()=>{const view=(window as any).view=(window as any).ReceiverStyles.createNetworkPreview(),url='https://source.test/large.css',text='/*'+'x'.repeat(1100000)+'*/h1{color:rgb(12,34,56);font-size:24px}',bytes=new TextEncoder().encode(text),sheet={id:'external',url,href:url,text:''};(window as any).manifest={kind:'inline-styles',manifest:true,styles:[sheet]};view.apply((window as any).manifest);for(let offset=0;offset<bytes.length;offset+=65536){const data=String.fromCharCode(...bytes.subarray(offset,offset+65536));view.apply({kind:'resource',id:'large',url,mime:'text/css',size:bytes.length,offset,data:btoa(data)});}});
  expect(await page.locator('h1').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(12, 34, 56)');
  const mutations=await page.evaluate(async()=>{let mutations=0;const observer=new MutationObserver(records=>mutations+=records.length);observer.observe(document.head,{subtree:true,childList:true,characterData:true,attributes:true});(window as any).view.apply((window as any).manifest);await new Promise(r=>setTimeout(r,0));observer.disconnect();return mutations;});expect(mutations).toBe(0);
 }finally{await browser.close();}
},15000);

it('preserves the large inline application sheet between small header and footer sheets',async()=>{
 const script=await bundle('extensions/daily-chrome/styles.ts','SourceStyles');
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage();
  await page.setContent('<style>header{color:red}</style><style></style><style>footer{color:blue}</style>');
  await page.addScriptTag({content:script});
  const result=await page.evaluate(()=>{
   const style=document.querySelectorAll('style')[1];
   style.textContent='.icon{--huge:'+ 'a'.repeat(1048577)+'}@media screen{'+Array.from({length:96000},(_,i)=>'.u'+i+'{padding:0;margin:0;color:blue}').join('')+'.mail{display:grid}}';
   let capture:any;
   (window as any).SourceStyles.observeDailyStyles('doc',(event:any)=>capture=event);
   const css=capture.styles.map((s:any)=>s.text).join('');
   if(!capture.styles.filter((s:any)=>s.text.includes('.mail')).every((s:any)=>s.text.startsWith('@media screen{')))throw Error('Lost media condition');
   return [css.includes('color: red'),css.includes('display: grid'),css.includes('color: blue'),css.length>4194304];
  });
  expect(result).toEqual([true,true,true,true]);
 }finally{await browser.close();}
},60000);
