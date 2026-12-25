import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {CodexInteraction} from '../src/shared/codex-interactions';

for(const engine of [chromium,webkit])it(`${engine.name()}: visible questions can be sent during a foreground refresh and uncertain submissions stay locked`,async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'uw-control-sources-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 let release=()=>{};let gate:Promise<void>|undefined=new Promise<void>(r=>{release=r;});
 const live:CodexInteraction={id:'live-approval',threadId:'thread-test',turnId:'turn-test',kind:'approval',blocking:true,title:'允许当前命令？',decisions:[{id:'allow-turn',label:'仅本轮允许'}]};
 let question:CodexInteraction={id:'async:history',threadId:'thread-test',turnId:'turn-test',sourceItemId:'history-call',state:'unanswered',responding:false,kind:'question',blocking:false,title:'历史问题',questions:[{id:'q',header:'位置',question:'保存到哪里？',isOther:true,isSecret:false,options:null}]};
 const submitted:unknown[]=[];let historyReads=0,liveReads=0;let liveGate:Promise<void>|undefined;let releaseLive=()=>{};
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(4000);
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname.endsWith('/interactions/answer')){const body=route.request().postDataJSON();submitted.push(body);return route.fulfill({json:{threadId:'thread-test',requestId:body.requestId,status:body.requestId.startsWith('async:')?'pending':'resolved'}});}
   if(url.pathname.endsWith('/interactions')){
    const source=url.searchParams.get('source');
    if(source==='live'){liveReads++;if(liveGate)await liveGate;return route.fulfill({json:{threadId:'thread-test',submissionReceipts:'question-uuid-v1',source,items:[live]}});}
    historyReads++;if(gate)await gate;
    return route.fulfill({json:{threadId:'thread-test',submissionReceipts:'question-uuid-v1',...(source?{source}:{}),items:source?[]:[live],questionHistory:[question]}}).catch(error=>{if(!route.request().failure())throw error;});
   }
   if(url.pathname.endsWith('/queue'))return route.fulfill({json:{threadId:'thread-test',activeTurnId:null,canSteer:false,items:[]}});
   if(url.pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'fixture'}});
   return route.fulfill({json:{threadId:'thread-test',messages:[],tasks:[],canSend:false}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-pending.html`);
  await page.getByRole('button',{name:/^会话交互/}).click();
  const panel=page.getByRole('region',{name:'当前会话待处理事项'}),approve=panel.getByRole('button',{name:'仅本轮允许',exact:true});
  await approve.waitFor();expect(await approve.isEnabled()).toBe(true);expect(historyReads).toBeGreaterThan(0);
  gate=undefined;release();
  const card=panel.locator('.codex-interaction-card').filter({hasText:'保存到哪里？'});
  await card.getByRole('textbox',{name:'回答：保存到哪里？'}).fill('保留我正在填写的答案');
  expect(await card.getByRole('button',{name:'发送回答',exact:true}).isEnabled()).toBe(true);
  // Hold the page-wake history read until after the answer reaches the host.
  gate=new Promise<void>(r=>{release=r;});const before=historyReads;
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>historyReads).toBeGreaterThan(before);
  await expect.poll(()=>approve.isEnabled()).toBe(true);
  expect(await card.getByRole('textbox',{name:'回答：保存到哪里？'}).inputValue()).toBe('保留我正在填写的答案');
  await approve.click();
  await expect.poll(()=>submitted).toEqual([{requestId:'live-approval',decision:'allow-turn',clientRequestId:expect.any(String)}]);
  const liveBefore=liveReads;
  await card.getByRole('button',{name:'发送回答',exact:true}).click();
  await expect.poll(()=>submitted.length).toBe(2);
  await card.waitFor({state:'detached',timeout:1200});
  expect(liveReads).toBe(liveBefore);
  gate=undefined;release();
  // Only an actual host failure reopens the answered control; ordinary pending does not.
  question={...question,deliveryStatus:'failed',detail:'主机发送失败，答案已保留。'};
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>card.getByRole('button',{name:'发送回答',exact:true}).isEnabled(),{timeout:6000}).toBe(true);
  expect(submitted).toHaveLength(2);
  expect(await card.getByRole('textbox',{name:'回答：保存到哪里？'}).inputValue()).toBe('保留我正在填写的答案');
  // Independence works in the other direction as well.
  liveGate=new Promise<void>(r=>{releaseLive=r;});const nextHistory=historyReads;
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>historyReads).toBeGreaterThan(nextHistory);
  await expect.poll(()=>card.getByRole('button',{name:'发送回答',exact:true}).isEnabled(),{timeout:6000}).toBe(true);
  expect(submitted).toHaveLength(2);
 }finally{release();releaseLive();await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);

for(const engine of [chromium,webkit])it(`${engine.name()}: uncertain live approvals require their own valid refresh and late old-session reads are ignored`,async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'uw-control-recovery-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 let release=()=>{};let gate:Promise<void>|undefined;let mode:'ok'|'failed'|'mismatched'='ok';
 let posts=0,liveReads=0,historyReads=0,recoveryReads=0;
 try{
  const page=await browser.newPage();page.setDefaultTimeout(4000);
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),threadId=url.pathname.includes('/thread-next/')?'thread-next':'thread-test';
   if(url.pathname.endsWith('/interactions/answer')){posts++;return route.fulfill({status:503,json:{error:'transport response unavailable'}});}
   if(url.pathname.includes('/interactions/submissions/')){recoveryReads++;return route.fulfill({json:{threadId,questionId:url.searchParams.get('questionId'),clientRequestId:url.pathname.split('/').at(-1),action:'answer',status:'unknown'}});}
   if(url.pathname.endsWith('/interactions')){
    const source=url.searchParams.get('source');
    if(source==='live')liveReads++;else historyReads++;
    if(threadId==='thread-test'&&source==='live'){
     if(gate)await gate;
     if(mode==='failed')return route.fulfill({status:503,json:{error:'fixture unavailable'}});
     if(mode==='mismatched')return route.fulfill({json:{threadId,source:'history',items:[]}});
    }
    return route.fulfill({json:{threadId,submissionReceipts:'question-uuid-v1',source,items:source==='live'?[{id:'live:'+threadId,threadId,kind:'approval',blocking:true,responding:false,title:threadId,decisions:[{id:'once',label:threadId==='thread-test'?'允许原会话':'允许新会话'}]}]:[]}}).catch(()=>{});
   }
   return route.fulfill({json:{}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-control-sources.html`);
  const old=page.getByRole('button',{name:'允许原会话',exact:true});await old.waitFor();
  gate=new Promise<void>(r=>{release=r;});const beforeHistory=historyReads;
  await old.click();
  await page.getByText('提交结果未知；回答已保留，不会自动重发。',{exact:true}).waitFor();
  await expect.poll(()=>recoveryReads).toBe(1);expect(historyReads).toBe(beforeHistory);
  expect(await old.isEnabled()).toBe(false);expect(posts).toBe(1);
  const failedResponse=page.waitForResponse(r=>r.url().includes('source=live')&&r.status()===503);
  mode='failed';await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));gate=undefined;release();
  // Wait for the error response, then a mismatched source response. Neither
  // proves this pending approval can be submitted again.
  await failedResponse;
  const mismatchedResponse=page.waitForResponse(r=>r.url().includes('source=live')&&r.status()===200);
  mode='mismatched';await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));await mismatchedResponse;
  expect(await old.isEnabled()).toBe(false);expect(posts).toBe(1);
  mode='ok';await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>old.isEnabled(),{timeout:6000}).toBe(true);expect(posts).toBe(1);
  gate=new Promise<void>(r=>{release=r;});const beforeLive=liveReads;
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>liveReads,{timeout:6000}).toBeGreaterThan(beforeLive);
  await page.getByRole('button',{name:'切换测试会话'}).click();
  const next=page.getByRole('button',{name:'允许新会话',exact:true});await next.waitFor();
  gate=undefined;release();
  await expect.poll(()=>next.isEnabled(),{timeout:6000}).toBe(true);
  expect(await old.count()).toBe(0);expect(posts).toBe(1);
 }finally{release();await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);

for(const engine of [chromium,webkit])it(`${engine.name()}: the chosen session shares pending questions before its conversation history arrives`,async()=>{
 const cacheDir=await mkdtemp(join(tmpdir(),'uw-early-controls-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await engine.launch(engine===chromium?{channel:'chrome',headless:true}:{headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});const reads={history:0,live:0};
  const question:CodexInteraction={id:'async:q',threadId:'thread-test',turnId:'turn-test',sourceItemId:'question',kind:'question',title:'历史问题',state:'unanswered',responding:false,blocking:false,questions:[{id:'q',header:'位置',question:'保存到哪里？',isOther:true,isSecret:false,options:null}]};
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url());
   if(url.pathname.endsWith('/interactions')){
    const source=url.searchParams.get('source') as 'live'|'history';reads[source]++;
    return route.fulfill({json:{threadId:'thread-test',submissionReceipts:'question-uuid-v1',source,items:[],questionHistory:source==='history'?[question]:[]}});
   }
   if(url.pathname.endsWith('/queue'))return route.fulfill({json:{threadId:'thread-test',items:[]}});
   return route.fulfill({status:404,json:{error:'fixture'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/uw-pending.html?inline&slow-detail`);
  const launcher=page.getByRole('button',{name:/^会话交互 · 1 项待处理/});
  await launcher.waitFor({timeout:3000});
  await launcher.click();
  const answer=page.getByRole('textbox',{name:'回答：保存到哪里？'});
  await answer.fill('留在当前会话',{timeout:3000});
  await page.getByRole('button',{name:'完成会话历史加载'}).evaluate((el:HTMLButtonElement)=>el.click());
  await page.locator('.codex-question-record').first().waitFor({state:'attached'});
  expect(await answer.inputValue()).toBe('留在当前会话');
  expect(reads).toEqual({live:1,history:1});
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
