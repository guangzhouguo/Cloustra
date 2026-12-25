import {test,expect} from 'vitest';
import {chromium,webkit} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';

test.each(['chromium','webkit'] as const)('%s retained embedded page ignores replayed styles and obsolete close events',async engine=>{
 const browser=await({chromium,webkit}[engine]).launch(),page=await browser.newPage(),doc=randomUUID(),child=randomUUID();
 try{
  const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((n,html)=>(n as HTMLIFrameElement).srcdoc=html,html);
  await page.evaluate(()=>{const c=new MessageChannel();(window as any).port=c.port1;c.port1.onmessage=e=>{if(e.data.type==='ready')(window as any).ready=true;};document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[c.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).ready)).toBe(true);
  const send=(value:unknown)=>page.evaluate(v=>(window as any).port.postMessage(v),value),snapshot=(id:string,text:string)=>({documentId:id,revision:0,title:'Panel',url:'https://fixture.test/',projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:[{id:2,tag:'p',children:[{id:3,text}]}]}]}),styles=(color:string)=>[{id:'theme',url:'https://fixture.test/',text:'p{color:'+color+'}'}];
  await send({type:'snapshot',value:{...snapshot(doc,''),nodes:[{id:1,tag:'body',children:[{id:2,tag:'iframe',attrs:{id:'panel'},frameDocumentId:child}]}]}});
  const history=[{kind:'frame',sequence:1,documentId:child,snapshot:snapshot(child,'Old content'),styles:styles('red')},{kind:'frame',sequence:2,documentId:child,styles:styles('blue')},{kind:'frame',sequence:3,documentId:child,closed:true}];
  await send({type:'network',documentId:doc,events:[...history,{kind:'frame',sequence:4,documentId:child,snapshot:snapshot(child,'Current content'),styles:styles('green')}]});
  const panel=page.frameLocator('iframe').frameLocator('#panel');await expect.poll(()=>panel.locator('p').textContent()).toBe('Current content');await expect.poll(()=>panel.locator('p').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(0, 128, 0)');
  for(const event of history){await send({type:'network',documentId:doc,events:[event]});await page.waitForTimeout(50);expect(await panel.locator('p').count()).toBe(1);expect(await panel.locator('p').textContent()).toBe('Current content');expect(await panel.locator('p').evaluate(n=>getComputedStyle(n).color)).toBe('rgb(0, 128, 0)');}
  await send({type:'network',documentId:doc,events:[{kind:'frame',sequence:5,documentId:child,delta:{documentId:child,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:3,text:'New update'}]}}]});await expect.poll(()=>panel.locator('p').textContent()).toBe('New update');
 }finally{await browser.close();}
},15000);
