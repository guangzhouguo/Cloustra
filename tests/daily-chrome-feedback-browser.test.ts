import {it,expect} from 'vitest';
import {chromium} from 'playwright-core';
import {randomUUID} from 'node:crypto';
import {ChromeCapture} from '../src/server/browser/chrome/capture';
import {DailyFeedbackExecutor} from '../src/shared/daily-chrome-feedback';
import type {ChromeNode} from '../src/shared/chrome-browser';
const flatten=(nodes:ChromeNode[]):ChromeNode[]=>nodes.flatMap(n=>[n,...flatten(n.children??[])]);
it.each(['wrapped link','smooth page'] as const)('clicks a real visible fragment on a %s without using blank space in its union box',async(kind)=>{
 const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:800,height:600}});let capture:ChromeCapture|undefined;
 try{
  await page.setContent(kind==='wrapped link'?'<a id="target" href="#done" style="font:16px/80px sans-serif" onclick="document.querySelector(\'output\').textContent=\'clicked:\'+event.isTrusted">first<br>second</a><output></output>':'<style>html{scroll-behavior:smooth}</style><div style="height:3000px"></div><button id="target" onclick="document.querySelector(\'output\').textContent=\'clicked:\'+event.isTrusted">target</button><output></output>');
  if(kind==='wrapped link'){const info=await page.locator('#target').evaluate(n=>{const r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {fragments:n.getClientRects().length,inside:!!hit&&(hit===n||n.contains(hit))};});expect(info.fragments).toBeGreaterThan(1);expect(info.inside).toBe(false);}
  const documentId=randomUUID();capture=await ChromeCapture.attach(page,{documentId,onChange:()=>{}});const node=flatten(await capture.snapshot()).find(n=>n.attrs?.id==='target')!;expect(node).toBeDefined();const cdp=await page.context().newCDPSession(page);
  const executor=new DailyFeedbackExecutor({nativeDocumentId:documentId,evaluate:async<T>(expression:string)=>await page.evaluate(expression) as T,command:async command=>{if(command.kind!=='protocol')throw Error('protocol expected');return cdp.send(command.method as any,command.params);}});
  await executor.apply({kind:'click',nodeId:node.id},randomUUID(),1,()=>{},randomUUID());await expect.poll(()=>page.locator('output').textContent()).toBe('clicked:true');
 }finally{await capture?.dispose();await browser.close();}
},15000);
