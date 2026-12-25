import {expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';
import type {CodexQueueAction} from '../src/shared/codex-interactions';

it.each([{width:390,reject:false},{width:1280,reject:false},{width:390,reject:true},{width:390,reject:false,edit:true},{width:390,reject:false,edit:false,engine:'webkit'}])('places message actions and metadata correctly at $width px (rejection=$reject, edit=$edit, engine=$engine)',async({width,reject,edit,engine})=>{
 const threadId='44444444-4444-4444-8444-444444444444',now='2026-10-28T02:55:00Z',text='另外一个设计是';
 const base=offlineSession({id:threadId,title:'bug修复'});
 const detail={...base,session:{...base.session,state:'active',capabilities:{read:true,send:true,interrupt:true}},items:[
  {id:'user-a',clientRequestId:'request-a',role:'user',kind:'userMessage',text,timestamp:now,receiptPending:{state:'received',imageCount:0}},
  {id:'answer',role:'assistant',kind:'agentMessage',text:'正在处理之前的要求',timestamp:now},
  {id:'user-b',clientRequestId:'request-b',role:'user',kind:'userMessage',text,timestamp:now,receiptPending:{state:'received',imageCount:0}},
 ],observedAt:now,coverage:'partial'};
 let queued=true,queueText=text,nativeReads=0;const actions:CodexQueueAction[]=[];
 const cacheDir=await mkdtemp(join(tmpdir(),'butler-message-queue-'));
 const vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=engine==='webkit'?await webkit.launch({headless:true}):await chromium.launch({channel:'chromium',headless:true});
 try{
  const page=await browser.newPage({viewport:{width,height:900},isMobile:width<600,hasTouch:width<600});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/apps/codex/sessions')return route.fulfill({json:{items:[detail.session],projects:[],total:1}});
   if(path===`/api/apps/codex/sessions/${threadId}`)return route.fulfill({json:detail});
   if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/sync')){if(detail.items[2].id==='native-b')nativeReads++;return route.fulfill({json:{type:'snapshot',cursor:queued+':'+detail.items[2].id,detail}});}
   if(path.endsWith('/deliveries'))return route.fulfill({json:[]});
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,activeTurnId:'turn-current',canSteer:true,items:queued?[{id:'queue-b',clientUserMessageId:'request-b',text:queueText,imageCount:0,revision:'revision-b',owned:true,canSteer:true,canEdit:true,canDelete:true}]:[]}});
   if(path.endsWith('/queue/action')){actions.push(route.request().postDataJSON());if(reject)return route.fulfill({status:409,json:{error:'回合已更新，请重新核对'}});if(edit){queueText=actions.at(-1)!.text!;return route.fulfill({json:{threadId,queueId:'queue-b',status:'edited'}});}queued=false;return route.fulfill({json:{threadId,queueId:'queue-b',status:'steered',turnId:'turn-current'}});}
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:[],questionHistory:[]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/compaction-message.html`);
  const messages=page.locator('.session-history .message.user');
  await expect.poll(()=>messages.count()).toBe(2);
  const controls=page.locator('.codex-inline-queue-host');
  const guide=controls.getByRole('button',{name:'立即发送',exact:true});
  await guide.waitFor({timeout:5000});
  expect(await messages.getByRole('button',{name:'立即发送',exact:true}).count()).toBe(0);
  expect(await controls.getByText(text,{exact:true}).count()).toBe(0);
  expect(await page.getByRole('button',{name:'立即引导',exact:true}).count()).toBe(0);
  for(const message of await messages.all()){
   expect(await message.locator('.message-bubble .message-heading').count()).toBe(0);
   expect(await message.locator('.message-heading time').count()).toBe(1);
   const heading=await message.locator('.message-heading').boundingBox(),bubble=await message.locator('.message-bubble').boundingBox();
   expect(heading!.y+heading!.height).toBeLessThanOrEqual(bubble!.y);
  }
  const guideBounds=await guide.boundingBox(),composerBounds=await page.locator('.codex-composer textarea').boundingBox();
  expect(guideBounds!.y+guideBounds!.height).toBeLessThanOrEqual(composerBounds!.y);
  expect(await guide.evaluate(e=>parseFloat(getComputedStyle(e).fontSize))).toBeLessThanOrEqual(12);
  await page.screenshot({path:`.local/message-queue-actions-${width}-ready.png`,fullPage:true});
  if(edit){await controls.getByRole('button',{name:'修改',exact:true}).click();await controls.getByRole('textbox',{name:'消息内容',exact:true}).fill('修改后的这条要求');await controls.getByRole('button',{name:'保存修改',exact:true}).click();}else await guide.click();
  await expect.poll(()=>actions.length).toBe(1);
  expect(actions[0]).toEqual({queueId:'queue-b',action:edit?'edit':'steer',expectedTurnId:'turn-current',revision:'revision-b',...(edit?{text:'修改后的这条要求'}:{})});
  if(edit){await expect.poll(()=>messages.nth(1).locator('.message-bubble').innerText()).toBe('修改后的这条要求');expect(await messages.first().locator('.message-bubble').innerText()).toBe(text);}else if(reject){
   const status=controls.getByText('查看状态',{exact:true});
   await expect.poll(()=>status.count()).toBe(1);await status.click();
   await page.getByText('回合已更新，请重新核对',{exact:true}).waitFor({state:'visible'});
   expect(actions).toHaveLength(1);
  }else await expect.poll(()=>page.getByRole('button',{name:'立即发送',exact:true}).count()).toBe(0);
  expect(await messages.count()).toBe(2);
  if(!reject&&!edit){
   expect(await messages.nth(1).locator('.message-bubble').innerText()).toBe(text);
   expect(await messages.nth(1).innerText()).not.toContain('等待纳入');
   // Native history arrives after the steer response, without another event.
   // The accepted-input refresh must beat the ordinary 5/30 second fallback.
   delete detail.items[2].receiptPending;
   Object.assign(detail.items[2],{id:'native-b',turnId:'turn-current'});
   await expect.poll(()=>nativeReads,{timeout:3500}).toBeGreaterThan(0);
   expect(await messages.nth(1).locator('.message-bubble').innerText()).toBe(text);
   expect(await messages.count()).toBe(2);expect(actions).toHaveLength(1);
  }
  await page.screenshot({path:`.local/message-queue-actions-${width}.png`,fullPage:true});
 }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
},30000);
