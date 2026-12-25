import {test,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';

test.each([[true,false],[false,false],[true,true],[false,true]])('reuses closed frame slots at the limit (parent first: %s, two closed: %s)',async(parentFirst,twoClosed)=>{
 const browser=await chromium.launch(),page=await browser.newPage(),ids=Array.from({length:18},()=>randomUUID()),doc=randomUUID();
 try{
  const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((node,html)=>(node as HTMLIFrameElement).srcdoc=html,html);
  const frame=page.frameLocator('iframe');await frame.locator('body').waitFor({state:'attached'});
  await page.evaluate(()=>{const channel=new MessageChannel();(window as any).port=channel.port1;channel.port1.onmessage=e=>{if(e.data.type==='ready')(window as any).ready=true;};document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[channel.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).ready)).toBe(true);
  const send=async(value:any)=>page.evaluate(v=>(window as any).port.postMessage(v),value);
  const snapshot=(id:string,text:string)=>({documentId:id,revision:0,title:'child',url:'https://example.test/',projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:[{id:2,text}]}]});
  await send({type:'snapshot',value:{...snapshot(doc,''),nodes:[{id:1,tag:'body',children:[{id:100,tag:'div',children:ids.slice(0,16).map((id,i)=>({id:i+2,tag:'iframe',attrs:{id:'child'+i},frameDocumentId:id}))}]}]}});
  for(let i=0;i<16;i++)await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[i],snapshot:snapshot(ids[i],'Child '+i)}]});
  await expect.poll(()=>frame.frameLocator('#child0').locator('body').innerText()).toBe('Child 0');
  // A renderer navigation that never acknowledges its handshake must recover
  // locally, without resending any website interaction.
  await frame.locator('#child0').evaluate(n=>(n as HTMLIFrameElement).srcdoc='<!doctype html><body></body>');
  await expect.poll(()=>frame.frameLocator('#child0').locator('body').innerText(),{timeout:3000}).toBe('Child 0');
  await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[0],closed:true}]});
  await expect.poll(()=>frame.frameLocator('#child0').locator('body').innerText()).toBe('');
  const target=twoClosed?1:0;if(twoClosed)await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[1],closed:true}]});
  const parent={type:'patch',value:{documentId:doc,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'state',id:target+2,node:{id:target+2,tag:'iframe',attrs:{id:'child'+target},frameDocumentId:ids[16]}}]}},child={type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[16],snapshot:snapshot(ids[16],'Replacement')}]};
  await send(parentFirst?parent:child);await send(parentFirst?child:parent);
  await expect.poll(()=>frame.frameLocator('#child'+target).locator('body').innerText()).toBe('Replacement');
  if(twoClosed){await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[0],snapshot:snapshot(ids[0],'Reconnected')} ]});await expect.poll(()=>frame.frameLocator('#child0').locator('body').innerText()).toBe('Reconnected');}
  await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[16],closed:true}]});
  const moved={type:'network',documentId:doc,events:[{kind:'frame',documentId:ids[17],snapshot:snapshot(ids[17],'Moved')}]};
  const replacement={type:'snapshot',value:{...snapshot(doc,''),revision:2,nodes:[{id:1,tag:'body',children:[{id:100,tag:'div',children:ids.slice(0,16).flatMap((id,i)=>i===target?[]:[{id:i+2,tag:'iframe',attrs:{id:'child'+i},frameDocumentId:id}])},{id:101,tag:'div',children:[{id:200,tag:'iframe',attrs:{id:'child'+target},frameDocumentId:ids[17]}]}]}]}};
  await send(parentFirst?replacement:moved);await send(parentFirst?moved:replacement);
  await expect.poll(()=>frame.frameLocator('#child'+target).locator('body').innerText()).toBe('Moved');
 }finally{await browser.close();}
},15000);
