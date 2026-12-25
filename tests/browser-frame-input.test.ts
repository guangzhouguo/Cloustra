import {expect,test} from 'vitest';
import {chromium} from 'playwright-core';
import {framePointMapper} from '../src/server/browser/standalone/frame-input';

test('frame input maps nested scaling and refuses covered or rotated owners before dispatch',async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:40px;top:30px;width:300px;height:200px;border:4px solid;transform:scale(1.2);transform-origin:top left}</style><iframe srcdoc="<button>ordinary control</button>"></iframe>');
  const owner=page.locator('iframe'),child=await (await owner.elementHandle())!.contentFrame();
  const mapped=await framePointMapper(child!)({x:20,y:20});
  expect(mapped.x).toBeCloseTo(68.8,1);expect(mapped.y).toBeCloseTo(58.8,1);
  await owner.evaluate(n=>n.style.transform='rotate(5deg)');
  await expect(framePointMapper(child!)({x:20,y:20})).rejects.toMatchObject({status:409});
  await owner.evaluate(n=>{n.style.transform='none';n.style.rotate='180deg';});
  await expect(framePointMapper(child!)({x:20,y:20})).rejects.toMatchObject({status:409});
  await owner.evaluate(n=>{n.style.rotate='none';n.style.scale='-1 1';});
  await expect(framePointMapper(child!)({x:20,y:20})).rejects.toMatchObject({status:409});
  await owner.evaluate(n=>n.style.scale='none');
  await owner.evaluate(n=>n.style.transform='scale(1.2)');
  await page.evaluate(()=>{const cover=document.createElement('div');cover.style.cssText='position:fixed;inset:0;background:white';document.body.append(cover);});
  await expect(framePointMapper(child!)({x:20,y:20})).rejects.toMatchObject({status:409});
 }finally{await browser.close();}
},15000);
