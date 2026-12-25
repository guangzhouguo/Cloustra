import {expect,it} from 'vitest';import {createBrowserLabFixture} from './helpers/browser-lab-fixture';
for(const engine of ['chromium','webkit'] as const)it(engine+': reuses an already loaded image after its original object URL is revoked',async()=>{
 const f=await createBrowserLabFixture({viewerEngine:engine,viewport:{width:820,height:1180},delayMs:150});
 try{await f.source.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=40;canvas.height=40;canvas.getContext('2d')!.fillRect(0,0,40,40);const blob=await new Promise<Blob>(r=>canvas.toBlob(b=>r(b!))),url=URL.createObjectURL(blob),img=document.createElement('img');img.id='once-loaded';img.src=url;document.body.prepend(img);await img.decode();URL.revokeObjectURL(url);});
  expect(await f.source.locator('#once-loaded').evaluate((i:HTMLImageElement)=>i.naturalWidth)).toBe(40);
  await expect.poll(()=>f.surface.locator('#once-loaded').evaluate((i:HTMLImageElement)=>i.naturalWidth),{timeout:7000}).toBe(40);
 }finally{await f.close();}
},30000);
