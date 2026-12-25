import {it,expect} from 'vitest';import {createServer} from 'vite';import {chromium} from 'playwright-core';
import {notificationPreferences} from '../src/shared/notifications';
it('enables only by a real user click, keeps settings and browser identity through reload, and changes mute/quiet independently',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);const errors:string[]=[],writes:any[]=[];page.on('pageerror',e=>errors.push(e.message));
  let preferences=notificationPreferences.parse({}),subscribed=false;const status=()=>({subscribed,preferences,lastSentAt:null,available:true,scope:'all',publicKey:'B'.repeat(87),capabilities:['Codex','UW']});
  await page.addInitScript(()=>{
   const state={permissionCalls:0,gesture:false,registers:[] as string[]};(window as any).notificationFixture=state;
   Object.defineProperty(window,'Notification',{configurable:true,value:class {static permission='default';static async requestPermission(){state.permissionCalls++;state.gesture=navigator.userActivation.isActive;this.permission='granted';return 'granted';}}});
   Object.defineProperty(window,'PushManager',{configurable:true,value:class{}});
   Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register:async(url:string)=>{state.registers.push(url);return {active:{},pushManager:{getSubscription:async()=>({toJSON:()=>({endpoint:'https://web.push.apple.com/fixture',expirationTime:null,keys:{p256dh:'fixture',auth:'fixture'}})})}};}}});
  });
  await page.route('**/api/notifications**',async route=>{const request=route.request();if(request.method()==='GET')return route.fulfill({json:status()});const body=request.postDataJSON();writes.push({path:new URL(request.url()).pathname,body});if(request.url().endsWith('/subscribe')){subscribed=true;preferences={...preferences,enabled:true};}if(body.preferences)preferences={...preferences,...body.preferences};return route.fulfill({json:request.url().endsWith('/test')?{accepted:true}:status()});});
  const projectId='11111111-1111-4111-8111-111111111111',sessionId='22222222-2222-4222-8222-222222222222',threadId='33333333-3333-4333-8333-333333333333';
  await page.route('**/api/workspace/directory?pages=true',route=>route.fulfill({json:{
   observedAt:'2026-11-01T12:00:00Z',sync:{available:true,note:''},
   projects:[{id:projectId,name:'项目',roots:[],nativeProjectId:null}],
   sessions:[{id:sessionId,projectId,nativeThreadId:threadId,title:'测试会话',archived:false,cwd:'/fixture',updatedAt:'2026-11-01T12:00:00Z',agent:'codex',collaboration:'execute_reply'}],
  }}));
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/notification-settings.html`);
  await page.getByRole('button',{name:'开启本设备通知',exact:true}).waitFor();expect(await page.evaluate(()=>(window as any).notificationFixture.permissionCalls)).toBe(0);
  await page.getByRole('button',{name:'开启本设备通知',exact:true}).click();await page.getByRole('button',{name:'关闭本设备通知',exact:true}).waitFor();
  expect(await page.evaluate(()=>(window as any).notificationFixture)).toMatchObject({permissionCalls:1,gesture:true});const id=writes[0].body.deviceId;
  await page.getByLabel('本轮完成',{exact:true}).uncheck();await page.getByLabel('在指定时段停止提醒').check();await page.getByText(/单会话静音/).click();await page.getByLabel('测试会话',{exact:true}).check();
  await page.getByRole('button',{name:'发送测试通知',exact:true}).click();await page.getByRole('status').getByText(/测试通知已提交/).waitFor();
  expect(preferences).toMatchObject({enabled:true,completed:false,quiet:{enabled:true},mutedSessions:[sessionId,threadId]});
  await page.reload();await page.getByRole('button',{name:'关闭本设备通知',exact:true}).waitFor();expect(await page.getByLabel('本轮完成',{exact:true}).isChecked()).toBe(false);expect(writes.every(w=>w.body.deviceId===id)).toBe(true);expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();}
},30000);
