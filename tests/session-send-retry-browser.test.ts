import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';
import type {CodexDelivery} from '../src/shared/codex-sync';

for(const engine of [chromium,webkit])it.each(['network failure','route rejection','reverse responses'] as const)(`${engine.name()}: phone sends preserve request identity and independent drafts (%s)`,async kind=>{
 const threadId='44444444-4444-4444-8444-444444444444',now=new Date().toISOString(),text='这条消息第一次没有到达主机';
 const base=offlineSession({id:threadId,title:'手机发送恢复'}),detail={...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},observedAt:now};
 let receipt:CodexDelivery|undefined;const submissions:{requestId:string;text:string}[]=[];
 let releaseFirst!:()=>void;
 const firstHeld=new Promise<void>(resolve=>{releaseFirst=resolve;});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname,json=(body:unknown)=>route.fulfill({json:body});
   if(path.endsWith('/sidebar'))return json({sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''});
   if(path.endsWith('/bridge'))return json({state:'ready',canSend:true,reason:''});
   if(path.endsWith('/sync'))return json({type:'snapshot',cursor:receipt?'received':'initial',detail});
   if(path.endsWith('/deliveries'))return json(receipt?[receipt]:[]);
   if(path.endsWith('/queue'))return json({threadId,activeTurnId:null,canSteer:true,items:[]});
   if(path.endsWith('/interactions'))return json({threadId,items:[],questionHistory:[]});
   if(path.endsWith('/messages')){
    const body=route.request().postDataJSON();submissions.push(body);
    if(kind==='reverse responses'){
     if(submissions.length===1){
      await firstHeld;
      return route.fulfill({status:400,json:{error:'第一条没有发送成功'}});
     }
     receipt={id:'second',threadId,...body,status:'accepted',turnId:'turn-2',createdAt:now,updatedAt:now,error:null};
     return json(receipt);
    }
    if(submissions.length===1&&kind==='network failure')return route.abort('failed');
    const updatedAt=submissions.length===1?now:new Date(Date.parse(now)+2000).toISOString();
    receipt={id:'saved',threadId,...body,status:'submitting',queueId:null,turnId:null,createdAt:now,updatedAt,error:null};
    return json(receipt);
   }
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address()as {port:number}).port}/tests/fixtures/compaction-message.html`,{waitUntil:'domcontentloaded',timeout:25000});
  const composer=page.locator('.codex-composer textarea');await composer.fill(text);
  await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
  if(kind==='reverse responses'){
   await expect.poll(()=>submissions.length).toBe(1);
   expect(await composer.inputValue()).toBe('');
   const history=page.locator('.session-history');
   await history.getByText(text,{exact:true}).waitFor();
   await composer.fill('第二条正常发送');
   await composer.press('Enter');
   await expect.poll(()=>submissions.length).toBe(2);
   expect(submissions[1].requestId).not.toBe(submissions[0].requestId);
   await history.getByText('第二条正常发送',{exact:true}).waitFor();
   expect(await composer.inputValue()).toBe('');
   await composer.fill('第三条还在写');
   expect(await page.locator('.codex-message-receipt,.codex-composer-wrap .send-progress').count()).toBe(0);
   expect(await page.locator('body').innerText()).not.toMatch(/已接收|发送中|正在提交/);
   releaseFirst();
   await page.locator('[data-session-history]:visible').getByText('有一条消息已退回',{exact:true}).click();
   expect(await page.locator('.codex-composer-wrap .send-status-detail').count()).toBe(0);
   expect(await page.getByText('第一条没有发送成功',{exact:true}).count()).toBe(1);
   expect(await composer.inputValue()).toBe('第三条还在写');
   await composer.fill('');
   await page.getByRole('button',{name:'恢复到输入框'}).click();
   expect(await composer.inputValue()).toBe(text);
   expect(await history.getByText('第二条正常发送',{exact:true}).count()).toBe(1);
   expect(submissions).toHaveLength(2);
   return;
  }
  if(kind==='route rejection'){
   await expect.poll(()=>receipt?.status).toBe('submitting');
   receipt={...receipt!,status:'failed',updatedAt:new Date(Date.parse(now)+1000).toISOString(),error:'额度路由尚未完成切换，本条消息未发送。'};
   await page.evaluate(()=>window.dispatchEvent(new Event('online')));
   await page.locator('[data-session-history]:visible').getByText('已退回草稿',{exact:true}).waitFor();
   expect(await page.locator('.codex-composer-wrap .send-status-detail,.codex-composer-wrap .session-delivery-feedback').count()).toBe(0);
  }
  const retry=page.getByRole('button',{name:'重试同一条消息',exact:true});await retry.waitFor();
  expect(await composer.inputValue()).toBe(text);
  expect(await retry.innerText()).toContain('重试');
  expect(await page.locator('.codex-composer-wrap .send-progress').count()).toBe(0);
  expect(await page.locator('.codex-composer-wrap').innerText()).not.toMatch(/核对|尚未确认送达/);
  await retry.click();
  await expect.poll(()=>submissions.length).toBe(2);
  expect(submissions[1]).toEqual(submissions[0]);
  await expect.poll(()=>composer.inputValue()).toBe('');
  expect(await page.locator('.session-history').getByText(text,{exact:true}).count()).toBe(1);
  expect(await page.locator('.codex-composer-wrap .send-progress').count()).toBe(0);
 }finally{releaseFirst();await browser.close();await vite.close();}
},30000);
