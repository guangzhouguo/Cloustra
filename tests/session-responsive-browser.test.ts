import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('keeps known settings usable after a read timeout but locks an uncertain write until reconciliation',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();let readFailed=false,writes=0,failedReads=0;
  let view={threadId:'thread-a',model:'native-a',reasoningEffort:'high',revision:'a'.repeat(64),canEdit:true,models:[{id:'native-a',model:'native-a',displayName:'Native A',description:'',defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''},{reasoningEffort:'low',description:''}]}]};
  await page.route('**/api/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(!path.startsWith('/api/apps/codex/sessions/'))return route.fulfill({status:404,json:{error:'fixture unavailable'}});
   if(request.method()==='POST'){writes++;expect(request.postDataJSON().revision).toBe('a'.repeat(64));view={...view,reasoningEffort:'low',revision:'b'.repeat(64)};return route.abort('failed');}
   if(readFailed)failedReads++;
   return route.fulfill(readFailed?{status:503,json:{error:'设置读取超时'}}:{json:view});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/agent-settings.html`);
  const effort=page.getByRole('combobox',{name:'思考强度',exact:true});await expect.poll(()=>effort.isEnabled()).toBe(true);
  readFailed=true;await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>failedReads).toBeGreaterThan(0);
  expect(await effort.inputValue()).toBe('high');expect(await effort.isEnabled()).toBe(true);
  await effort.selectOption('low');await expect.poll(()=>writes).toBe(1);await expect.poll(()=>effort.isDisabled()).toBe(true);
  readFailed=false;await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await expect.poll(()=>effort.isEnabled()).toBe(true);expect(await effort.inputValue()).toBe('low');expect(writes).toBe(1);
  await page.evaluate(()=>{Object.defineProperty(navigator,'onLine',{value:false,configurable:true});window.dispatchEvent(new Event('offline'));});
  await expect.poll(()=>effort.isDisabled()).toBe(true);expect(writes).toBe(1);
 }finally{await browser.close();await server.close();}
},30000);

it('can send once through a ready bridge while displaying saved history',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),project='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',native='44444444-4444-4444-8444-444444444444';let sent=0;
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;let body:any;
   if(path==='/api/workspace/directory')body={projects:[{id:project,name:'历史项目',roots:['/fixture'],nativeProjectId:'np'}],sessions:[{id:session,projectId:project,title:'历史讨论',cwd:'/fixture',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-12-11',summary:null}],observedAt:'2026-12-11',sync:{available:true,note:''}};
   else if(path.endsWith('/sync'))body={type:'snapshot',cursor:'fixture',detail:{workspace:{sessionId:session,projectId:project,source:'saved'},session:{id:native,provider:'codex',title:'历史讨论',cwd:'/fixture',model:'native-a',updatedAt:'2026-12-11',archived:false,state:'unknown',stateSource:'app-saved',capabilities:{read:true,send:false,interrupt:false}},items:[{id:'reply',role:'assistant',kind:'agentMessage',text:'已保存的正文',timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,observedAt:'2026-12-11',usage:{source:'fixture',note:''}}};
   else if(path==='/api/apps/codex/bridge')body={state:'ready',canSend:true,reason:''};
   else if(path.endsWith('/deliveries'))body=[];
   else if(path.endsWith('/messages')&&route.request().method()==='POST'){sent++;expect(route.request().postDataJSON().text).toBe('保留的草稿');return route.fulfill({status:409,json:{error:'合成测试，不执行模型请求'}});}
   else return route.fulfill({status:404,json:{error:'fixture unavailable'}});
   return route.fulfill({json:body});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html?workspaceSession=${session}`);
  await page.getByText('已保存的正文',{exact:true}).waitFor();
  await page.locator('.codex-composer textarea').fill('保留的草稿');
  const send=page.getByRole('button',{name:'发送到原会话',exact:true});expect(await send.isEnabled()).toBe(true);await send.click();await expect.poll(()=>sent).toBe(1);
 }finally{await browser.close();await server.close();}
},30000);
