import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {WebSocketServer} from 'ws';
import {bindSessionMessageSocket} from '../src/server/session-message-socket';
import {offlineSession} from '../src/client/cloud-session';
import type {CodexDelivery} from '../src/shared/codex-sync';
import type {CloudMessage} from '../src/client/cloud-session';
import type {SessionDetail} from '../src/shared/types';

it.each([false,true])('shows the outgoing message before preparation or a delayed WebSocket receipt (with image: %s)',async withImage=>{
 const threadId='44444444-4444-4444-8444-444444444444',text='无需等待回执才显示的消息',now=new Date().toISOString();
 const base=offlineSession({id:threadId,title:'网页即时发送测试'}),detail:SessionDetail={...base,nativeInference:{source:'owner-brain',binding:'needs-restore'},session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},items:[],observedAt:now};
 let receipt:CodexDelivery|undefined,submitted:unknown[]=[];let release=()=>{},needsApproval=false,needsQuestion=false;const answers:unknown[]=[];
 const gate=new Promise<void>(resolve=>{release=resolve;});
 let prepareRelease=()=>{};const prepareGate=new Promise<void>(resolve=>{prepareRelease=resolve;});
 const uploadedImage='11111111-1111-4111-8111-111111111111',preparedImage='22222222-2222-4222-8222-222222222222';
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const sockets=new WebSocketServer({noServer:true,maxPayload:16384});
 vite.httpServer!.on('upgrade',(req,socket,head)=>{if(req.url!=='/fixture-session-events')return;sockets.handleUpgrade(req,socket,head,ws=>bindSessionMessageSocket(ws,{authorize:()=>({accessMode:'local',csrfToken:'synthetic-compaction-token'}),execute:async(call,context)=>{
  context.assertAuthorized();submitted.push(call);await gate;const body=call.body as {requestId:string;text:string;attachmentIds?:string[]};
  receipt={id:'saved-receipt',threadId:call.params.id,requestId:body.requestId,text:body.text,...(body.attachmentIds?{attachmentIds:body.attachmentIds}:{}),queueId:null,status:'submitting',turnId:null,createdAt:now,updatedAt:now,error:null};
  return {kind:'json',status:202,body:receipt};
 }}));});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);let httpSends=0,bridgeFailure=false,failedBridgeReads=0;
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/inputs/capabilities'))return route.fulfill({json:{sessionFiles:true,preparedInputs:true}});
   if(path==='/api/codex-images')return route.fulfill({json:{id:uploadedImage,name:'test.png',mime:'image/png',size:68,url:'/api/attachments/'+uploadedImage}});
   if(path.endsWith('/documents/inputs')){const body=route.request().postDataJSON();await prepareGate;return route.fulfill({json:{requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[preparedImage],files:[]}});}
   if(path==='/api/apps/codex/sidebar')return route.fulfill({json:{sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''}});
   if(path==='/api/apps/codex/bridge'){if(bridgeFailure){failedBridgeReads++;return route.fulfill({status:503,json:{error:'Temporary read failure'}});}return route.fulfill({json:{state:'ready',canSend:true,reason:''}});}
   if(path.endsWith('/messages')){httpSends++;return route.fulfill({status:500,json:{error:'unexpected HTTP submit'}});}
   if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:(receipt?.status??'initial')+needsQuestion,detail}});
   if(path.endsWith('/deliveries'))return route.fulfill({json:receipt?[receipt]:[]});
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId,activeTurnId:null,canSteer:true,items:[]}});
   if(path.endsWith('/interactions/answer')){const body=route.request().postDataJSON();answers.push({path,body});needsApproval=false;needsQuestion=false;return route.fulfill({json:{threadId,requestId:body.requestId,status:'resolved'}});}
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId,items:needsApproval?[{id:'native-approval',threadId,turnId:'turn',kind:'approval',title:'需要访问文件',blocking:true,decisions:[{id:'approve',label:'允许本次'},{id:'deny',label:'拒绝'}]}]:[],questionHistory:needsQuestion?[{id:'async:question',threadId,turnId:'turn',sourceItemId:'question-source',kind:'question',state:'unanswered',title:'选择处理方式',blocking:false,questions:[{id:'q1',header:'方式',question:'选择哪种处理方式？',isOther:true,isSecret:false,options:[{label:'快速方式',description:'先给出结果'},{label:'完整方式',description:'完整检查'}]}]}]:[]}});
   return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
  });
  const port=(vite.httpServer!.address()as {port:number}).port;
  await page.goto(`http://127.0.0.1:${port}/tests/fixtures/compaction-message.html`);await page.getByText('Mini 推理待恢复',{exact:true}).waitFor();
  await page.evaluate(async()=>{
   const wire=await(new Function('return import("/src/client/session-message-socket.ts")'))();
   const api=await(new Function('return import("/src/client/api.ts")'))();
   const socket=new WebSocket(`ws://${location.host}/fixture-session-events`);wire.attachSessionMessageSocket(socket,api.captureAccessCheck());
   await new Promise<void>(resolve=>socket.addEventListener('message',()=>resolve(),{once:true}));
  });
  if(!withImage){
   await page.route('**/office-child.html*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
   const navigated=page.waitForEvent('framenavigated',{predicate:frame=>frame.url().includes('office-child.html')});
   await page.evaluate(id=>{
    const frame=document.createElement('iframe');
    frame.className='office-session-window';
    frame.src='/office-child.html?officeSession='+id;
    document.body.append(frame);
   },threadId);
   const child=await navigated;
   expect(await child.evaluate(async()=>{
    const wire=await(new Function('return import("/src/client/session-message-socket.ts")'))();
    const shared=wire.sessionMessageSocketReady();
    window.frameElement?.removeAttribute('class');
    return [shared,wire.sessionMessageSocketReady()];
   })).toEqual([true,false]);
   await page.locator('iframe[src*="office-child"]').evaluate(frame=>frame.remove());
  }
  const composer=page.locator('.codex-composer textarea');if(withImage){const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();await(await chooser).setFiles({name:'test.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9kAAAAASUVORK5CYII=','base64')});}await composer.fill(text);
  bridgeFailure=true;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect.poll(()=>failedBridgeReads).toBeGreaterThan(0);await page.waitForTimeout(100);
  expect(await page.getByRole('button',{name:'发送到原会话',exact:true}).isEnabled()).toBe(true);bridgeFailure=false;
  await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
  const outgoing=page.locator('.session-history').getByText(text,{exact:true});
  await outgoing.waitFor();expect(await composer.inputValue()).toBe('');
  expect(await page.locator('.session-history').innerText()).not.toMatch(/发送中|已接收/);
  expect(await page.locator('.codex-send-button').innerText()).not.toMatch(/提交中|正在提交/);
  if(withImage){expect(submitted).toHaveLength(0);await composer.fill('准备期间的新草稿');prepareRelease();}
  await expect.poll(()=>submitted.length).toBe(1);expect(receipt).toBeUndefined();expect(httpSends).toBe(0);
  await composer.fill('下一条草稿保持不动');
  expect(await page.locator('.codex-send-button').isEnabled()).toBe(true);
  release();await expect.poll(()=>receipt?.status).toBe('submitting');
  await expect.poll(()=>page.locator('.session-history').getByText('发送中',{exact:true}).count()).toBe(0);
  expect(await composer.inputValue()).toBe('下一条草稿保持不动');expect(await outgoing.count()).toBe(1);
  expect(await page.locator('.session-history').getByText('Codex 已接收',{exact:true}).count()).toBe(0);
  expect(await page.locator('.codex-inline-queue-host').getByText(text,{exact:true}).count()).toBe(0);
  needsApproval=true;
  await page.evaluate(async id=>{const sync=await(new Function('return import("/src/client/sync-events.ts")'))();sync.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});},threadId);
  await page.getByRole('button',{name:'会话交互 · 1 项待处理',exact:true}).click();
  const controls=page.getByRole('dialog',{name:'会话交互 · 网页即时发送测试',exact:true})
   .getByRole('region',{name:'当前会话待处理事项',exact:true});
  await controls.getByRole('button',{name:'允许本次',exact:true}).waitFor();
  expect(answers).toEqual([]);await controls.getByRole('button',{name:'允许本次',exact:true}).click();
  await expect.poll(()=>answers).toEqual([{path:`/api/apps/codex/sessions/${threadId}/interactions/answer`,body:{requestId:'native-approval',decision:'approve'}}]);
  needsQuestion=true;detail.items=[{id:'question-source',turnId:'turn',role:'assistant',kind:'agentMessage',text:'选择哪种处理方式？',timestamp:now,asyncQuestions:[{title:'选择哪种处理方式？',options:['快速方式','完整方式']}]}];
  await page.evaluate(async id=>{const sync=await(new Function('return import("/src/client/sync-events.ts")'))();sync.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});},threadId);
  await controls.getByRole('button',{name:/快速方式/}).click();
  await expect.poll(()=>answers.length).toBe(2);expect(answers[1]).toEqual({path:`/api/apps/codex/sessions/${threadId}/interactions/answer`,body:{requestId:'async:question',answers:{q1:['快速方式']}}});
  await page.getByRole('button',{name:'关闭会话交互',exact:true}).click();
  expect(await composer.inputValue()).toBe('下一条草稿保持不动');
  expect(submitted).toHaveLength(1);expect(httpSends).toBe(0);
 }finally{release();prepareRelease();await browser.close();for(const socket of sockets.clients)socket.terminate();await new Promise<void>(resolve=>sockets.close(()=>resolve()));await vite.close();}
},30000);

it('preserves cloud-only cancellation and updates uncertainty and failure in the original conversation',async()=>{
 const threadId='44444444-4444-4444-8444-444444444444',messages:CloudMessage[]=[];
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(7000);
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname,json=(body:unknown,status=200)=>route.fulfill({status,json:body});
   if(path==='/api/mobile/access')return json({mode:'public',paired:true,enabled:true,cloudInbox:true,macOnline:false});
   if(path==='/api/cloud/state')return json({macOnline:false,canExecute:false,csrfToken:'fixture-cloud',threads:[{id:threadId,title:'离线 Session'}],messages});
   if(path==='/api/cloud/messages'){
    const body=route.request().postDataJSON(),now=Date.now();const message={...body,status:'waiting',createdAt:now,updatedAt:now,detail:null};messages.push(message);return json(message);
   }
   if(path.endsWith('/cancel')){const body=route.request().postDataJSON();const message=messages.find(item=>item.requestId===body.requestId)!;message.status='cancelled';message.updatedAt++;return json(message);}
   return json({error:'fixture computer offline'},503);
  });
  const port=(vite.httpServer!.address()as {port:number}).port;await page.goto(`http://127.0.0.1:${port}/tests/fixtures/compaction-message.html?cloud=1`);
  const composer=page.locator('.codex-composer textarea');await composer.fill('原云端消息');await page.locator('.codex-send-button').click();
  await page.locator('.session-history').getByText('原云端消息',{exact:true}).waitFor();
  await page.getByRole('button',{name:'撤回',exact:true}).waitFor();expect(messages).toHaveLength(1);
  messages[0]={...messages[0],status:'needs_review',updatedAt:messages[0].updatedAt+1};await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('.session-history').getByText('送达待确认',{exact:true}).waitFor();
  messages[0]={...messages[0],status:'failed',detail:'电脑未能接收',updatedAt:messages[0].updatedAt+1};await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.locator('.session-history').getByText('未发送',{exact:true}).waitFor();await page.locator('.session-history').getByText('电脑未能接收',{exact:true}).waitFor();
  await expect.poll(()=>composer.inputValue()).toBe('原云端消息');
  await composer.fill('可以撤回的下一条');await page.locator('.codex-send-button').click();await page.getByRole('button',{name:'撤回',exact:true}).click();
  await expect.poll(()=>page.locator('.session-history').getByText('可以撤回的下一条',{exact:true}).count()).toBe(0);
  expect(messages).toHaveLength(2);expect(messages[1].status).toBe('cancelled');
 }finally{await browser.close();await vite.close();}
},30000);

it('reopens a failed local image receipt and retries it once without replacing the current draft',async()=>{
 const threadId='44444444-4444-4444-8444-444444444444',requestId='55555555-5555-4555-8555-555555555555';
 const imageId='66666666-6666-4666-8666-666666666666',now=new Date().toISOString();
 const body={requestId,text:'原来的带图消息',attachmentIds:[imageId]},posts:unknown[]=[];
 let receipt:CodexDelivery={...body,id:'local-receipt',threadId,status:'failed',queueId:null,turnId:null,createdAt:now,updatedAt:now,error:'原会话及队列中未找到这条消息，可以重试发送。'};
 const base=offlineSession({id:threadId,title:'本机回执测试'}),detail={...base,session:{...base.session,capabilities:{read:true,send:true,interrupt:true}},observedAt:now};
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
   const page=await browser.newPage();page.setDefaultTimeout(7000);
   await page.route('**/api/**',route=>{
     const path=new URL(route.request().url()).pathname;
     if(path.endsWith('/deliveries'))return route.fulfill({json:[receipt]});
     if(path.endsWith('/messages')){
       posts.push(route.request().postDataJSON());
       receipt={...receipt,status:'queued',queueId:'queue',updatedAt:new Date().toISOString(),error:null};
       return route.fulfill({json:receipt});
     }
     if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'reopened',detail}});
     if(path.endsWith('/bridge'))return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
     if(path.endsWith('/sidebar'))return route.fulfill({json:{sections:[],loaded:0,total:0,partial:false,observedAt:now}});
     return route.fulfill({status:404,json:{}});
   });
   const port=(vite.httpServer!.address()as {port:number}).port;
   await page.goto(`http://127.0.0.1:${port}/tests/fixtures/compaction-message.html`);
   const draft=page.locator('.codex-composer textarea'),log=page.locator('.codex-deliveries');
   await draft.fill('另外一条草稿');await page.getByRole('button',{name:'发送记录',exact:true}).click();
   await log.getByText('1 张图片',{exact:true}).waitFor();expect(posts).toEqual([]);
   await log.getByRole('button',{name:'重试发送'}).click();
   await log.getByText('等待 Codex 执行',{exact:true}).waitFor();
   expect(posts).toEqual([body]);expect(await draft.inputValue()).toBe('另外一条草稿');
 }finally{await browser.close();await vite.close();}
},30000);
