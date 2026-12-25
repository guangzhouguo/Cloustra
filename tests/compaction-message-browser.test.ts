import {expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {CodexDelivery} from '../src/shared/codex-sync';
import type {SessionDetail} from '../src/shared/types';
import {offlineSession} from '../src/client/cloud-session';

it.each(['queued','delivery_unknown'] as const)('keeps a sent message visible during compaction and a %s reload before history catches up',async reloadStatus=>{
 const threadId='44444444-4444-4444-8444-444444444444';
 const text='开始整改吧',now=new Date().toISOString();
 const base=offlineSession({id:threadId,title:'bug修复'});
 let detail:SessionDetail={...base,session:{...base.session,state:'active',stateSource:'persisted',capabilities:{read:true,send:true,interrupt:true}},items:[{id:'previous',role:'assistant',kind:'agentMessage',text:'上一条回复',timestamp:now}],observedAt:now,coverage:'partial'};
 let receipt:CodexDelivery|undefined,submissions=0,receiptReads:string[]=[],queued=false;
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-compaction-vite-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''}});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/messages')&&route.request().method()==='POST'){
    const body=route.request().postDataJSON();submissions++;
    receipt={id:'delivery',threadId,requestId:body.requestId,text:body.text,queueId:'queue',status:'queued',turnId:null,createdAt:now,updatedAt:now,error:null};
    detail={...detail,nativeActivity:{threadId,turnId:'next-turn',phase:'compacting',observedAt:now}};
    // Native consumed the queue but has not published the user item or turn receipt.
    return route.fulfill({json:receipt});
   }
   if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:JSON.stringify([receipt?.status,detail.items.length,queued]),detail}});
   if(path.endsWith('/deliveries')){receiptReads.push(route.request().method()+' '+path);return route.fulfill({json:receipt?[receipt]:[]});}
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,activeTurnId:'next-turn',canSteer:true,items:queued&&receipt?[{id:'queue',clientUserMessageId:receipt.requestId,text,imageCount:0,revision:'queue-v1',owned:true,canSteer:true,canDelete:true}]:[]}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:[],questionHistory:[]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html`);
  await expect.poll(()=>page.locator('h1').innerText(),{timeout:5000}).toBe('bug修复');
  const composer=page.locator('.codex-composer textarea');
  await composer.fill(text);await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
  await expect.poll(()=>submissions).toBe(1);
  await expect.poll(()=>composer.inputValue()).toBe('');
  const notifyNativeChange=()=>page.evaluate(`import('/src/client/sync-events.ts').then(events=>events.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:${JSON.stringify(threadId)}}))`);
  await notifyNativeChange();
  await expect.poll(()=>page.locator('.native-activity-status').innerText()).toContain('正在压缩对话');
  const queueHost=page.locator('.codex-inline-queue-host');
  const visibleMessage=()=>page.locator('.main-body').getByText(text,{exact:true});
  await expect.poll(()=>visibleMessage().count()).toBe(1);
  expect(await visibleMessage().isVisible()).toBe(true);
  expect(await page.locator('.codex-inline-queue-host button').count()).toBe(0);
  expect(await page.locator('.main-body').innerText()).not.toContain('Codex 已接收');
  await page.screenshot({path:join(process.env.BUTLER_TEST_ARTIFACTS??'.local','compaction-message-phone.png'),fullPage:true});

  // The cached local message survives reload without querying the host for a receipt.
  receipt={...receipt!,status:reloadStatus};
  await page.reload();
  await expect.poll(()=>visibleMessage().count()).toBe(1);
  expect(await visibleMessage().isVisible()).toBe(true);
  // Queue controls can arrive later without moving or duplicating the message.
  queued=reloadStatus==='queued';
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  if(queued){
   await page.getByRole('button',{name:'立即发送',exact:true}).waitFor();
   await page.getByRole('button',{name:'会话交互',exact:true}).click();
   const panel=page.getByRole('dialog',{name:'会话交互 · bug修复',exact:true});
   await panel.waitFor();
   expect(await page.locator('.main-body').getByRole('button',{name:'立即发送',exact:true}).count()).toBe(0);
   expect(await queueHost.getByRole('button',{name:'立即发送',exact:true}).count()).toBe(1);
   expect(await panel.getByRole('button',{name:'立即发送',exact:true}).count()).toBe(0);
   await panel.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  }
  expect(await queueHost.getByText(text,{exact:true}).count()).toBe(0);
  expect(await visibleMessage().count()).toBe(1);
  queued=false;receipt={...receipt!,turnId:'next-turn',status:'accepted',updatedAt:new Date(Date.now()+1000).toISOString()};
  await notifyNativeChange();
  await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();
  await expect.poll(()=>page.locator('.session-history').innerText()).toContain(text);
  await expect.poll(()=>page.locator('.codex-inline-queue-host').innerText()).toBe('');
  expect(await visibleMessage().count()).toBe(1);
  detail={...detail,items:[...detail.items,{id:'native-user',role:'user',kind:'userMessage',text,clientRequestId:receipt.requestId,turnId:'next-turn',timestamp:now}]};
  await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();
  await expect.poll(()=>page.locator('.codex-message-receipt').count()).toBe(0);
  expect(await visibleMessage().count()).toBe(1);
  expect(submissions).toBe(1);
  // Recovery now uses a separate receipt monitor. Its reads must be scoped
  // to this thread and may never replay a message.
  expect(receiptReads.length).toBeGreaterThan(0);
  expect([...new Set(receiptReads)]).toEqual([`GET /api/apps/codex/sessions/${threadId}/deliveries`]);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
