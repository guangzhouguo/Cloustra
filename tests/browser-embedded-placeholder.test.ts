import {test,expect} from 'vitest';
import {chromium,webkit} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';

test.each(['chromium','webkit'] as const)('%s snapshot upgrades an early iframe placeholder without a resync loop',async engine=>{
 const browser=await({chromium,webkit}[engine]).launch(),page=await browser.newPage(),doc=randomUUID(),child=randomUUID();
 try{
  const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((node,html)=>(node as HTMLIFrameElement).srcdoc=html,html);const top=page.frameLocator('iframe');await top.locator('body').waitFor({state:'attached'});
  await page.evaluate(()=>{const channel=new MessageChannel();(window as any).port=channel.port1;(window as any).messages=[];channel.port1.onmessage=e=>(window as any).messages.push(e.data.type);document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[channel.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).messages.includes('ready'))).toBe(true);
  const send=async(value:any)=>page.evaluate(v=>(window as any).port.postMessage(v),value);
  const snapshot=(nodes:any[],revision=0)=>({documentId:doc,revision,title:'test',url:'https://example.test/',projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:nodes}]});
  await send({type:'snapshot',value:snapshot([{id:2,tag:'div',attrs:{id:'child'},unsupported:'iframe'}])});await top.locator('[data-chrome-unsupported]').waitFor();
  const label=top.locator('[data-chrome-unsupported]');
  expect(await label.textContent()).toBe('此嵌入内容暂未支持');
  await send({type:'ui-language',language:'en'});
  await expect.poll(()=>label.textContent()).toBe('This embedded content isn’t supported yet.');
  await send({type:'ui-language',language:'zh-CN'});
  await expect.poll(()=>label.textContent()).toBe('此嵌入内容暂未支持');
  // A cache replay can skip the intermediate state delta. The next same-document
  // snapshot legitimately changes the inert placeholder into an owned iframe.
  await send({type:'snapshot',value:snapshot([{id:2,tag:'iframe',attrs:{id:'child'},frameDocumentId:child}],1)});
  await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:child,snapshot:{...snapshot([{id:2,tag:'button',children:[{id:3,text:'Ordinary embedded control'}]}]),documentId:child}}]});
  await expect.poll(()=>top.frameLocator('iframe#child').locator('button').count(),{timeout:3000}).toBe(1);
  const delta={documentId:child,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:3,text:'Updated embedded control'}]};
  const update={type:'network',documentId:doc,events:[{kind:'frame',documentId:child,delta}]};
  await send(update);await expect.poll(()=>top.frameLocator('iframe#child').locator('button').textContent()).toBe('Updated embedded control');
  // A newly connected descendant receives the latest snapshot before replay
  // catches up. Older initial/delta packets must not roll it back or loop.
  await send(update);
  await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:child,snapshot:{...snapshot([{id:2,tag:'button',children:[{id:3,text:'Old replay'}]}]),documentId:child}}]});
  await expect.poll(()=>top.frameLocator('iframe#child').locator('button').textContent()).toBe('Updated embedded control');
  // Widgets may replace document.body after the initial empty body was sent.
  await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:child,delta:{documentId:child,revision:2,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'remove',id:1},{kind:'insert',parent:0,before:null,node:{id:4,tag:'body',children:[{id:5,tag:'button',children:[{id:6,text:'Replacement body control'}]}]}}]}}]});
  await expect.poll(()=>top.frameLocator('iframe#child').locator('button').textContent()).toBe('Replacement body control');
  expect(await page.evaluate(()=>(window as any).messages.filter((t:string)=>t==='resync'))).toEqual([]);
 }finally{await browser.close();}
},15000);
