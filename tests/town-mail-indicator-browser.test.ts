import {chromium,type Browser} from 'playwright-core';
import {createServer} from 'vite';
import {expect,it} from 'vitest';

type Preview=typeof window&{
 show:(host?:string,active?:boolean,paired?:boolean)=>void;
 front:(visible:boolean)=>void;
 notify:()=>void;
 disconnect:()=>void;
};
it('limits the town mail indicator to the visible, authorized host and follows mail events without polling',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 let browser:Browser|undefined;
 try{
  await vite.listen();
  const url='http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/town-unread.html';
  const html=await vite.transformIndexHtml('/town-unread.html',`<div id="root"></div>
   <script type="module">
   import {createElement} from 'react';
   import {createRoot} from 'react-dom/client';
   import {TownWorkspace} from '/src/client/town/TownWorkspace.tsx';
   import {setToken,setAccessMode} from '/src/client/api.ts';
   import {setAppSurfaceActive} from '/src/client/app-surface-visibility.ts';
   import {attachWorkspaceLive} from '/src/client/workspace-live-client.ts';
   setToken('local-only');
   const socket=new EventTarget();
   const push=data=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}));
   attachWorkspaceLive(socket,()=> 'local-only');
   push({type:'workspace.live',version:1,channel:'state',resources:true,supportedTargets:[]});
   window.notify=()=>push({type:'workspace.resource',resource:'mail'});
   window.disconnect=()=>socket.dispatchEvent(new Event('close'));
   window.front=setAppSurfaceActive;
   const root=createRoot(document.getElementById('root'));
   window.show=(host='',active=true,paired=false)=>{
    history.replaceState(null,'',host||'/town-unread.html');
    setAccessMode(paired?'public':'local',paired?'collaboration-rooms':undefined);
    root.render(createElement(TownWorkspace,{active,ready:true,onSession:()=>{}}));
   };
   window.show();
   </script>`);
  browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
  const page=await browser.newPage();
  await page.clock.install();
  page.setDefaultTimeout(7000);
  await page.route(url,r=>r.fulfill({contentType:'text/html',body:html}));
  const calls:string[]=[];
  let unread=3;
  await page.route('**/api/**',r=>{
   const path=new URL(r.request().url()).pathname;
   if(path.includes('/api/mail/')){
    calls.push(path);
    return r.fulfill({json:{accounts:[{inboxSummary:{unread:0}},{inboxSummary:{unread,recent:20}}]}});
   }
   if(path.endsWith('/town-layout'))return r.fulfill({json:{revision:1,layout:null}});
   if(path.endsWith('/town-room-layout'))return r.fulfill({json:{revision:1,layout:{}}});
   return r.fulfill({json:{projects:[],sessions:[],observedAt:'now',sync:{available:true}}});
  });
  await page.goto(url);
  const badge=page.locator('[data-building-id="post-office"] [data-mail-unread]');
  await badge.waitFor();
  expect(calls).toEqual(['/api/mail/accounts']);
  unread=0;
  await page.evaluate(()=>{(window as Preview).notify();(window as Preview).notify();});
  await badge.waitFor({state:'hidden'});
  expect(calls).toHaveLength(2);
  await page.evaluate(()=>{(window as Preview).front(false);(window as Preview).notify();});
  await page.waitForTimeout(150);
  expect(calls).toHaveLength(2);
  unread=1;
  await page.evaluate(()=>(window as Preview).front(true));
  await badge.waitFor();
  expect(calls).toHaveLength(3);
  const other='/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  unread=0;
  await page.evaluate(path=>(window as Preview).show(path),other);
  await badge.waitFor({state:'hidden'});
  await expect.poll(()=>calls.at(-1)).toBe(other+'/api/mail/accounts');
  await page.evaluate(path=>(window as Preview).show(path,false),other);
  await page.waitForFunction(()=>document.querySelector('.town-workspace[hidden]'));
  await page.evaluate(()=>(window as Preview).notify());
  await page.waitForTimeout(150);
  expect(calls).toHaveLength(4);
  await page.evaluate(()=>(window as Preview).show('',true,true));
  await page.waitForTimeout(150);
  await page.evaluate(()=>(window as Preview).notify());
  await page.waitForTimeout(150);
  expect(calls).toHaveLength(4);
  await page.evaluate(()=>(window as Preview).disconnect());
  unread=1;
  await page.evaluate(()=>(window as Preview).show());
  await badge.waitFor();
  await page.clock.fastForward(90000);
  await page.waitForTimeout(150);
  expect(calls).toHaveLength(5);
 }finally{await browser?.close();await vite.close();}
},30000);
