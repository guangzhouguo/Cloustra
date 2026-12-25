import {expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {CodexDelivery} from '../src/shared/codex-sync';
import {offlineSession} from '../src/client/cloud-session';

it('releases the mobile composer after host storage and visibly reports a later failure without changing the next draft',async()=>{
 const threadId='44444444-4444-4444-8444-444444444444',text='先保存这条要求',now=new Date().toISOString();
 const base=offlineSession({id:threadId,title:'发送回执测试'});
 const detail={...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},items:[],observedAt:now};
 let receipt:CodexDelivery|undefined,submissions=0;
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-handoff-vite-'));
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
    receipt={id:'saved-receipt',threadId,requestId:body.requestId,text:body.text,queueId:null,status:'submitting',turnId:null,createdAt:now,updatedAt:now,error:null};
    return route.fulfill({status:202,json:receipt});
   }
   if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:receipt?.status??'initial',detail}});
   if(path.endsWith('/deliveries'))return route.fulfill({json:receipt?[receipt]:[]});
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,activeTurnId:null,canSteer:true,items:[]}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:[],questionHistory:[]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html`);
  const composer=page.locator('.codex-composer textarea');
  await composer.fill(text);await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
  await expect.poll(()=>composer.inputValue()).toBe('');
  await page.locator('.session-history').getByText(text,{exact:true}).waitFor();
  await expect.poll(()=>page.locator('.codex-inline-queue-host').getByText(text,{exact:true}).count()).toBe(0);
  expect(await page.locator('.codex-inline-queue-host button').count()).toBe(0);
  await composer.fill('下一条草稿不要覆盖');
  receipt={...receipt!,status:'failed',error:'尚未送达 Codex',updatedAt:new Date(Date.now()+1000).toISOString()};
  await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();
  const records=page.locator('.codex-deliveries');
  await expect.poll(()=>records.getByText('尚未送达 Codex',{exact:true}).count()).toBe(1);
  expect(await records.evaluate(element=>!element.hasAttribute('hidden'))).toBe(false);
  expect(await page.getByRole('button',{name:'发送记录',exact:true}).getAttribute('aria-label')).toBe('发送记录');
  await page.getByRole('button',{name:'发送记录',exact:true}).click();
  await expect.poll(()=>records.getByText('尚未送达 Codex',{exact:true}).isVisible()).toBe(true);
  expect(await records.getByText(text,{exact:true}).isVisible()).toBe(true);
  expect(await composer.inputValue()).toBe('下一条草稿不要覆盖');expect(submissions).toBe(1);
  expect(await page.locator('.session-history .codex-deliveries').count()).toBe(0);
  expect(await page.getByText('有异常记录',{exact:false}).count()).toBe(0);
  await page.getByRole('button',{name:'发送记录',exact:true}).press('Escape');
  expect(await records.evaluate(element=>!element.hasAttribute('hidden'))).toBe(false);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);


it('keeps delivery history closed on load and session changes while preserving manual disclosure during refresh',async()=>{
 const ids=['44444444-4444-4444-8444-444444444444','55555555-5555-4555-8555-555555555555'];
 const now=new Date().toISOString();
 const details=ids.map((id,index)=>{const base=offlineSession({id,title:`记录会话 ${index+1}`});return {...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},items:[],observedAt:now};});
 const receipts:CodexDelivery[]=ids.map((threadId,index)=>({id:`receipt-${index}`,threadId,requestId:`request-${index}`,text:`历史消息 ${index+1}`,queueId:null,status:index===0?'failed':'completed',turnId:null,createdAt:now,updatedAt:now,error:index===0?'旧的发送失败':null}));
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-delivery-disclosure-vite-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(5000);
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[{id:'fixture-threads',name:'会话',kind:'threads',projects:[],threads:details.map(detail=>detail.session)}],total:2,loaded:2,partial:false,observedAt:now,source:'fixture',note:''}});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   const index=ids.findIndex(id=>path.includes(id));
   if(index>=0){
    if(path.endsWith('/settings'))return route.fulfill({json:{threadId:ids[index],model:'native-model',reasoningEffort:'high',revision:'a'.repeat(64),canEdit:true,models:[{id:'native',model:'native-model',displayName:'Native Model',description:'',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''}]}],permissions:{mode:'workspace',profileId:':workspace',approvalPolicy:'on-request',canEdit:true,options:[{id:'workspace',label:'工作区访问',description:''}]}}});
    if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:receipts[index].updatedAt,detail:details[index]}});
    if(path.endsWith('/deliveries'))return route.fulfill({json:[receipts[index]]});
    if(path.endsWith('/queue'))return route.fulfill({json:{threadId:ids[index],activeTurnId:null,canSteer:true,items:[]}});
    if(path.endsWith('/interactions'))return route.fulfill({json:{threadId:ids[index],items:[],questionHistory:[]}});
   }
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.addInitScript(()=>localStorage.setItem('mac-butler.session-tools','chen'));
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html?modern`);
  const records=page.locator('.codex-deliveries');
  const isOpen=()=>records.evaluate(element=>!element.hasAttribute('hidden'));
  await page.getByRole('button',{name:'发送记录',exact:true}).waitFor();
  expect(await isOpen()).toBe(false);
  expect(await page.getByRole('button',{name:'发送记录',exact:true}).getAttribute('aria-label')).toBe('发送记录');
  await page.getByRole('button',{name:'发送记录',exact:true}).click();
  expect(await records.getByText('旧的发送失败',{exact:true}).isVisible()).toBe(true);
  const checkPlacement=async()=>{
   const permission=await page.locator('.composer-setting').last().boundingBox(),icon=await page.getByRole('button',{name:'发送记录',exact:true}).boundingBox();
   expect(permission&&icon).toBeTruthy();expect(icon!.x).toBeGreaterThanOrEqual(permission!.x+permission!.width);expect(icon!.x-permission!.x-permission!.width).toBeLessThan(8);expect(Math.abs(icon!.y-permission!.y)).toBeLessThan(3);
   expect(await records.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&el.contains(document.elementFromPoint(r.left+20,r.top+20));})).toBe(true);
  };
  await page.screenshot({path:'.local/receipt-ui-desktop.png'});
  await checkPlacement();
  await page.setViewportSize({width:390,height:844});await checkPlacement();
  await page.screenshot({path:'.local/receipt-ui-mobile.png'});
  await page.setViewportSize({width:1440,height:1000});
  receipts[0]={...receipts[0],error:'回执已更新',updatedAt:new Date(Date.now()+1000).toISOString()};
  await page.getByRole('button',{name:'刷新 Codex 会话',exact:true}).click();
  await expect.poll(()=>records.getByText('回执已更新',{exact:true}).isVisible()).toBe(true);
  expect(await isOpen()).toBe(true);
  await page.locator('.codex-sidebar-section').getByRole('button',{name:'记录会话 2',exact:true}).click();
  await expect.poll(()=>page.locator('.topbar h1').textContent()).toBe('记录会话 2');
  await expect.poll(()=>page.getByRole('button',{name:'发送记录',exact:true}).getAttribute('aria-label')).toBe('发送记录');
  expect(await isOpen()).toBe(false);
  await page.getByRole('button',{name:'发送记录',exact:true}).click();
  expect(await records.getByText('历史消息 2',{exact:true}).isVisible()).toBe(true);
  await page.locator('.codex-sidebar-section').getByRole('button',{name:'记录会话 1',exact:true}).click();
  await expect.poll(()=>page.locator('.topbar h1').textContent()).toBe('记录会话 1');
  await expect.poll(()=>page.getByRole('button',{name:'发送记录',exact:true}).getAttribute('aria-label')).toBe('发送记录');
  expect(await isOpen()).toBe(false);
  receipts[0]={...receipts[0],error:'收起后的回执已更新',updatedAt:new Date(Date.now()+2000).toISOString()};
  await page.getByRole('button',{name:'刷新 Codex 会话',exact:true}).click();
  await expect.poll(()=>records.getByText('收起后的回执已更新',{exact:true}).count()).toBe(1);
  expect(await isOpen()).toBe(false);
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
