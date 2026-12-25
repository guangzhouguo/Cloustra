import {expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import type {CodexDelivery} from '../src/shared/codex-sync';
import {offlineSession} from '../src/client/cloud-session';

const threadId='44444444-4444-4444-8444-444444444444';

for(const engine of [chromium,webkit])it(`${engine.name()}: updates receipts through notifications and polling while history remains pending`,async()=>{
 const now=new Date().toISOString(),base=offlineSession({id:threadId,title:'回执独立刷新'});
 let detail={...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},items:[{id:'old-answer',role:'assistant' as const,kind:'agentMessage',text:'已加载的聊天记录',timestamp:now}],observedAt:now};
 let receipt:CodexDelivery={id:'saved',threadId,requestId:'55555555-5555-4555-8555-555555555555',text:'已经到达 Mac 的消息',queueId:null,status:'submitting',turnId:null,createdAt:now,updatedAt:now,error:null};
 let historyGate:Promise<void>|undefined,releaseHistory=()=>{},blockedHistory=0,historyCompleted=0,receiptReads=0,writes=0;
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-receipt-refresh-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(route.request().method()!=='GET')writes++;
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''}});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/sync')){
    if(historyGate){blockedHistory++;await historyGate;}
    historyCompleted++;return route.fulfill({json:{type:'snapshot',cursor:String(historyCompleted),detail}});
   }
   if(path.endsWith('/deliveries')){receiptReads++;return route.fulfill({json:[receipt]});}
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,activeTurnId:null,canSteer:true,items:[]}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:[],questionHistory:[]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html`);
  const records=page.locator('.codex-deliveries'),composer=page.locator('.codex-composer textarea');
  await page.getByText('已加载的聊天记录',{exact:true}).waitFor();
  await page.getByRole('button',{name:'发送记录',exact:true}).waitFor();
  await page.getByRole('button',{name:'发送记录',exact:true}).click();
  await expect.poll(()=>records.innerText()).toContain('正在提交到 Codex');
  await composer.fill('下一条草稿保持不变');
  historyGate=new Promise<void>(resolve=>{releaseHistory=resolve;});
  const initialReceiptReads=receiptReads,initialHistoryCompleted=historyCompleted;
  await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();
  await expect.poll(()=>blockedHistory).toBe(1);
  await expect.poll(()=>receiptReads).toBeGreaterThan(initialReceiptReads);
  receipt={...receipt,status:'running',turnId:'turn',updatedAt:new Date(Date.now()+1000).toISOString()};
  // Deliver the same scoped event used by the real service transport. A burst
  // must update the receipt without starting another simultaneous history read.
  await page.evaluate(async id=>{
   const {dispatchSyncEvent}=await (new Function('return import("/src/client/sync-events.ts")'))();
   for(let i=0;i<20;i++)dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});
  },threadId);
  await expect.poll(()=>records.innerText(),{timeout:3000}).toContain('Codex 正在执行');
  expect(historyCompleted).toBe(initialHistoryCompleted);expect(blockedHistory).toBe(1);
  expect(await composer.inputValue()).toBe('下一条草稿保持不变');
  // With no further notification, the existing periodic fallback must also
  // advance the receipt while this exact history request is still unresolved.
  receipt={...receipt,status:'completed',updatedAt:new Date(Date.now()+2000).toISOString()};
  await expect.poll(()=>records.innerText(),{timeout:8000}).toContain('Codex 已完成');
  expect(historyCompleted).toBe(initialHistoryCompleted);expect(blockedHistory).toBe(1);
  detail={...detail,items:[...detail.items,{id:'new-answer',role:'assistant',kind:'agentMessage',text:'迟到的聊天记录也正常补齐',timestamp:now}]};
  historyGate=undefined;releaseHistory();
  await page.getByText('迟到的聊天记录也正常补齐',{exact:true}).waitFor();
  expect(await records.innerText()).toContain('Codex 已完成');
  expect(await composer.inputValue()).toBe('下一条草稿保持不变');expect(writes).toBe(0);
 }finally{releaseHistory();await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);

it('refreshes history during a slow receipt read and ignores the old receipt after changing sessions',async()=>{
 const otherId='66666666-6666-4666-8666-666666666666',now=new Date().toISOString();
 const details=[threadId,otherId].map((id,index)=>{
  const base=offlineSession({id,title:`独立会话 ${index+1}`});
  return {...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},items:[{id:`answer-${index}`,role:'assistant' as const,kind:'agentMessage',text:`会话 ${index+1} 的内容`,timestamp:now}],observedAt:now};
 });
 let releaseReceipt=()=>{},heldReceipts=0,writes=0,oldReceiptCancelled=false,oldReceiptFinished=false;
 const receiptGate=new Promise<void>(resolve=>{releaseReceipt=resolve;});
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-receipt-navigation-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:1000}});page.setDefaultTimeout(5000);
  page.on('requestfailed',request=>{if(new URL(request.url()).pathname===`/api/apps/codex/sessions/${threadId}/deliveries`)oldReceiptCancelled=true;});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(route.request().method()!=='GET')writes++;
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[{id:'threads',name:'会话',kind:'threads',projects:[],threads:details.map(d=>d.session)}],total:2,loaded:2,partial:false,observedAt:now,source:'fixture',note:''}});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   const index=path.includes(otherId)?1:0,id=index?otherId:threadId;
   if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:details[index].items[0].text,detail:details[index]}});
   if(path.endsWith('/deliveries')){
    if(!index){heldReceipts++;await receiptGate;}
    return route.fulfill({json:[{id:`saved-${index}`,threadId:id,requestId:'77777777-7777-4777-8777-777777777777',text:index?'当前会话的消息':'旧会话迟到的回执',queueId:null,status:'completed',turnId:'turn',createdAt:now,updatedAt:now,error:null}]}).catch(error=>{if(!route.request().failure())throw error;}).finally(()=>{if(!index)oldReceiptFinished=true;});
   }
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId:id,activeTurnId:null,canSteer:true,items:[]}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId:id,items:[],questionHistory:[]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html`);
  await page.getByText('会话 1 的内容',{exact:true}).waitFor();
  await expect.poll(()=>heldReceipts).toBe(1);
  details[0]={...details[0],items:[{...details[0].items[0],text:'回执还没回来，历史已经更新'}]};
  await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();
  await page.getByText('回执还没回来，历史已经更新',{exact:true}).waitFor({timeout:3000});
  expect(heldReceipts).toBe(1);
  await page.locator('.codex-sidebar-section').getByRole('button',{name:'独立会话 2',exact:true}).click();
  await page.getByText('会话 2 的内容',{exact:true}).waitFor();
  const records=page.locator('.codex-deliveries'),composer=page.locator('.codex-composer textarea');
  await expect.poll(()=>records.textContent()).toContain('当前会话的消息');
  await composer.fill('第二个会话的草稿');
  await expect.poll(()=>oldReceiptCancelled).toBe(true);
  releaseReceipt();
  await expect.poll(()=>oldReceiptFinished).toBe(true);
  await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();
  await expect.poll(()=>page.locator('.topbar h1').textContent()).toBe('独立会话 2');
  expect(await records.textContent()).not.toContain('旧会话迟到的回执');
  expect(await composer.inputValue()).toBe('第二个会话的草稿');expect(writes).toBe(0);
 }finally{releaseReceipt();await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
