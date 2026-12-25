import {expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';

it('refreshes native history promptly when acceptance arrives after the ordinary history timer was scheduled',async()=>{
 const threadId='44444444-4444-4444-8444-444444444444',now=new Date().toISOString(),requestId='delayed-request';
 const base=offlineSession({id:threadId,title:'bug修复'});
 let accepted=false,reads=0;
 const release:{current?:()=>void}={};const delayed=new Promise<void>(resolve=>{release.current=resolve;});
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-delayed-receipt-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/sync')){reads++;return route.fulfill({json:{type:'snapshot',cursor:String(accepted),detail:{...base,items:accepted?[{id:'native',role:'user',kind:'userMessage',text:'接收后立即同步',clientRequestId:requestId,turnId:'turn',timestamp:now}]:[],observedAt:now}}});}
   if(path.endsWith('/deliveries')){await delayed;return route.fulfill({json:[{id:'receipt',threadId,requestId,text:'接收后立即同步',status:'accepted',turnId:'turn',queueId:'queue',createdAt:now,updatedAt:now,error:null}]});}
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,activeTurnId:'turn',canSteer:true,items:accepted?[]:[{id:'queue',clientUserMessageId:requestId,text:'接收后立即同步',imageCount:0,revision:'r1',owned:true,canSteer:true,canDelete:true}]}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:[],questionHistory:[]}});
   if(path.endsWith('/bridge'))return route.fulfill({json:{state:'ready',canSend:true}});
   return route.fulfill({status:404,json:{error:'fixture unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html`);
  await expect.poll(()=>reads).toBeGreaterThan(0);
  await page.getByRole('button',{name:'立即发送',exact:true}).waitFor();
  // The first read has finished and its ordinary fallback is now scheduled.
  accepted=true;const before=reads;release.current!();
  await expect.poll(()=>reads,{timeout:2500}).toBeGreaterThan(before);
  await expect.poll(()=>page.locator('.session-history .message.user').count()).toBe(1);
  expect(await page.locator('.codex-message-receipt').count()).toBe(0);
 }finally{release.current!();await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
