import {test,expect} from 'vitest';
import {chromium,webkit} from 'playwright-core';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {CHROME_SURFACE_PATH} from '../src/shared/chrome-surface-asset';

// Ordinary synthetic content: preserve a frame when a document update puts it
// in the sibling position it already occupies. No external verification is used.
test.each(['chromium','webkit']as const)('%s redundant parent ordering cannot restart an embedded document',async engine=>{
 const browser=await({chromium,webkit}[engine]).launch(),page=await browser.newPage(),doc=randomUUID(),child=randomUUID();
 try{
  const html=await readFile('public'+CHROME_SURFACE_PATH,'utf8');await page.setContent('<iframe sandbox="allow-scripts"></iframe>');await page.locator('iframe').evaluate((node,html)=>(node as HTMLIFrameElement).srcdoc=html,html);const top=page.frameLocator('iframe');
  await page.evaluate(()=>{const channel=new MessageChannel();(window as any).port=channel.port1;channel.port1.onmessage=e=>{if(e.data.type==='ready')(window as any).ready=true;};document.querySelector('iframe')!.contentWindow!.postMessage({type:'chrome-handshake'},'*',[channel.port2]);});await expect.poll(()=>page.evaluate(()=>(window as any).ready)).toBe(true);
  const send=(value:unknown)=>page.evaluate(value=>(window as any).port.postMessage(value),value),snapshot=(id:string,nodes:unknown[])=>({documentId:id,revision:0,title:'Ordinary frame',url:'https://fixture.test/',projection:{localScroll:true,canonical:true},nodes:[{id:1,tag:'body',children:nodes}]});
  await send({type:'snapshot',value:snapshot(doc,[{id:2,tag:'iframe',attrs:{id:'panel'},frameDocumentId:child},{id:3,tag:'div'}])});await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:child,snapshot:snapshot(child,[{id:2,tag:'p',children:[{id:3,text:'Continuous panel'}]},{id:4,tag:'img',attrs:{id:'picture'}}])}]});
  const panel=top.frameLocator('#panel');await expect.poll(()=>panel.locator('p').textContent(),{timeout:4000}).toBe('Continuous panel');await panel.locator('body').evaluate(()=>{(window as any).continuityMarker='same-document';});
  let previousImage='';
  const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jrXcAAAAASUVORK5CYII=','base64');
  for(let revision=1;revision<=8;revision++){
   await send({type:'patch',value:{documentId:doc,revision,appliedLeaseId:null,appliedSeq:0,ops:[...(revision>1?[{kind:'remove',id:revision+2}]:[]),{kind:'insert',parent:1,before:3,node:{id:revision+3,tag:'div'}},{kind:'move',id:2,parent:1,before:revision+3}]}});
   await expect.poll(()=>panel.locator('body').evaluate(()=>(window as any).continuityMarker),{timeout:1500}).toBe('same-document');
   const url='https://fixture.test/image-'+revision+'.png';await send({type:'network',documentId:doc,events:[{kind:'frame',documentId:child,delta:{documentId:child,revision,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:3,text:'Refresh '+revision},{kind:'state',id:4,node:{id:4,tag:'img',attrs:{id:'picture'},resourceUrl:url}}]}},{kind:'resource',id:'image-'+revision,url,mime:'image/png',offset:0,size:image.length,data:image.toString('base64')}]});
   await expect.poll(()=>panel.locator('p').textContent()).toBe('Refresh '+revision);await expect.poll(()=>panel.locator('#picture').evaluate((node:HTMLImageElement)=>node.naturalWidth)).toBe(1);const loaded=await panel.locator('#picture').getAttribute('src');expect(loaded).toMatch(/^blob:/);expect(loaded).not.toBe(previousImage);previousImage=loaded!;
  }
 }finally{await browser.close();}
},15000);
