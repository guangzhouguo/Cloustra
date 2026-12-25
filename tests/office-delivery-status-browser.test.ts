import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';
import type {CodexDelivery} from '../src/shared/codex-sync';
import type {SessionDetail} from '../src/shared/types';

it('keeps local Office receipts current through native queue acceptance and terminal HTTP failure',async()=>{
 const threadId='44444444-4444-4444-8444-444444444444',turnId='native-turn',text='查看这段内容',now='2026-11-30T13:18:51.000Z';
 const base=offlineSession({id:threadId,title:'本机会话回执'});
 let detail:SessionDetail={...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},observedAt:now};
 let receipt:CodexDelivery|undefined,sends=0;
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname,json=(value:unknown)=>route.fulfill({json:value});
   if(path.endsWith('/sidebar'))return json({sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''});
   if(path.endsWith('/bridge'))return json({state:'ready',canSend:true,reason:''});
   if(path.endsWith('/sync'))return json({type:'snapshot',cursor:detail.observedAt,detail});
   if(path.endsWith('/deliveries'))return json(receipt?[receipt]:[]);
   if(path.endsWith('/queue'))return json({threadId,activeTurnId:null,canSteer:true,items:[]});
   if(path.endsWith('/interactions'))return json({threadId,items:[],questionHistory:[]});
   if(path.endsWith('/messages')){
    sends++;const body=route.request().postDataJSON();
    receipt={id:'native-receipt',threadId,...body,status:'queued',turnId:null,queueId:'native-queue',createdAt:now,updatedAt:now,error:null};return json(receipt);
   }
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  const port=(vite.httpServer!.address()as {port:number}).port;
  await page.goto(`http://127.0.0.1:${port}/tests/fixtures/compaction-message.html`);
  const composer=page.locator('.codex-composer textarea');await composer.fill(text);await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
  await page.getByRole('button',{name:'发送记录',exact:true}).click();
  const deliveries=page.getByRole('region',{name:'发送记录明细'});
  await deliveries.getByText('等待 Codex 执行',{exact:true}).waitFor();
  await composer.fill('下一条草稿');
  const refresh=()=>page.evaluate(async id=>{const sync=await(new Function('return import("/src/client/sync-events.ts")'))();sync.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});},threadId);
  receipt={...receipt!,status:'running',turnId,updatedAt:'2026-11-30T13:18:52.000Z'};
  detail={...detail,latestTurn:{id:turnId,status:'inProgress'},nativeActivity:{threadId,turnId,phase:'working',observedAt:receipt.updatedAt},items:[{id:'native-user',clientRequestId:receipt.requestId,turnId,turnStatus:'inProgress',role:'user',kind:'userMessage',text,timestamp:now}],observedAt:receipt.updatedAt};
  await refresh();await deliveries.getByText('Codex 正在执行',{exact:true}).waitFor();await page.locator('.main-body [data-session-history]:visible > .native-activity-status').getByText('Codex 正在处理',{exact:true}).waitFor();
  receipt={...receipt,status:'failed',updatedAt:'2026-11-30T13:28:59.000Z',error:'Codex 报告云舱本机入口返回 HTTP 409。'};
  detail={...detail,latestTurn:{id:turnId,status:'failed'},nativeActivity:null,items:detail.items.map(item=>({...item,turnStatus:'failed'})),observedAt:receipt.updatedAt};
  await refresh();await deliveries.getByText('执行失败',{exact:true}).waitFor();await deliveries.getByText(receipt.error!,{exact:true}).waitFor();
  expect(await deliveries.getByText('等待 Codex 执行',{exact:true}).count()).toBe(0);
  expect(await page.locator('.native-activity-status').count()).toBe(0);expect(await composer.inputValue()).toBe('下一条草稿');
  expect(await page.locator('.session-history').getByText(text,{exact:true}).count()).toBe(1);expect(sends).toBe(1);
  // A later stale read must not undo the terminal receipt or restart its spinner.
  receipt={...receipt,status:'queued',turnId:null,updatedAt:now,error:null};await refresh();await page.waitForTimeout(350);
  expect(await deliveries.getByText('执行失败',{exact:true}).isVisible()).toBe(true);expect(sends).toBe(1);
 }finally{await browser.close();await vite.close();}
},30000);
