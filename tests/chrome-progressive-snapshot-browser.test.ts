import {expect,test} from 'vitest';
import {chromium} from 'playwright-core';
import {dailyChromeBootstrap} from '../src/server/browser/chrome/source-bootstrap';
import {ChromeCollectorModel} from '../src/server/browser/chrome/collector-model';
import {unpackChromeWire} from '../src/shared/chrome-wire';

test('rebootstrapping during progressive collection snapshots only the published revision',async()=>{
 const browser=await chromium.launch(),page=await browser.newPage(),errors:string[]=[];let model:ChromeCollectorModel|undefined,ready=false;
 try{
  await page.exposeFunction('__butlerDailyNativeEmit',(raw:string)=>{const event=JSON.parse(raw);try{if(event.kind==='navigation')model??=new ChromeCollectorModel(event.documentId);else if(event.kind==='initial')model!.install(event.data);else if(event.kind==='delta'){model!.receive(event.data);if((unpackChromeWire(JSON.parse(event.data)) as any).ready)ready=true;}}catch(e){errors.push((e as Error).message);}});
  await page.setContent('<!doctype html><body>'+Array.from({length:400},(_,i)=>`<div><button>${i}</button></div>`).join(''));
  const boot=dailyChromeBootstrap();await page.evaluate(boot+';'+boot);
  await expect.poll(()=>ready,{timeout:10000}).toBe(true);expect(errors).toEqual([]);
  const snapshot=model!.snapshot();expect(snapshot.nodes[0].children).toHaveLength(400);
 }finally{await browser.close();}
},15000);
