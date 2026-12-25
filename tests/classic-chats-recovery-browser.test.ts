import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium,type Browser} from 'playwright-core';
import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../src/shared/agent-workspace';

const projectId='11111111-1111-4111-8111-111111111111';
const earlier='2026-12-23T18:11:00+08:00',later='2026-12-23T23:40:49+08:00';
function directory(fresh:boolean):AppWorkspaceDirectory{
 const sessions:AppWorkspaceSession[]=['Language settings','Active task','Paused task'].map((title,index)=>{
  const id='22222222-2222-4222-8222-22222222222'+index,nativeThreadId='33333333-3333-4333-8333-33333333333'+index;
  const status=index===2?'interrupted':index===0&&fresh?'completed':'inProgress';
  const updatedAt=index===0&&fresh?later:earlier;
  return {id,projectId,title,agent:'codex',nativeThreadId,cwd:'/fixture',archived:false,collaboration:'execute_reply',updatedAt,
   nativeRunState:status==='inProgress'?'active':undefined,
   summary:{id:nativeThreadId,provider:'codex',title,cwd:'/fixture',archived:false,model:null,updatedAt,state:status,stateSource:'persisted',
    latestTurn:{id:'turn-'+index,status,ordinal:1},capabilities:{read:true,send:true,interrupt:true}}};
 });
 return {liveCursor:fresh?'current':'cached',observedAt:fresh?later:earlier,sync:{available:true,note:''},capabilities:{directoryEvents:true,projectRemoval:true},
  projects:[{id:projectId,name:'Notes',roots:['/fixture'],nativeProjectId:null}],sessions};
}

let server:ViteDevServer,browser:Browser,cacheDir:string,url:string,html:string;
beforeAll(async()=>{
 cacheDir=await mkdtemp(join(tmpdir(),'classic-chats-'));
 server=await createServer({cacheDir,server:{host:'127.0.0.1',port:0,hmr:false,watch:null},logLevel:'silent'});
 await server.listen();
 url='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port+'/classic-chats.html?workspaceTab=chats';
 html=await server.transformIndexHtml('/classic-chats.html',`<meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div>
  <script type="module">
  import {createElement} from 'react';
  import {createRoot} from 'react-dom/client';
  import {AndroidWorkspace} from '/src/client/AndroidWorkspace.tsx';
  import {BrowserWorkspace} from '/src/client/AndroidWorkspaceNavigation.tsx';
  import {useTownDirectory} from '/src/client/town/town-data.ts';
  import {setToken} from '/src/client/api.ts';
  import {applyViewLanguage} from '/src/client/language.ts';
  import {setAppSurfaceActive} from '/src/client/app-surface-visibility.ts';
  import {attachWorkspaceLive} from '/src/client/workspace-live-client.ts';
  setToken('fixture');
  await applyViewLanguage('en');
  setAppSurfaceActive(false);
  window.addEventListener('fixture-show-chats',()=>setAppSurfaceActive(true));
  // The live transport is already available on wake, but has no newer delta.
  const socket=new EventTarget();
  const push=value=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(value)}));
  socket.readyState=1;
  socket.send=text=>{
   const {type,id,target,cursor}=JSON.parse(text);
   if(type!=='workspace.watch'||target.kind!=='directory')return;
   queueMicrotask(()=>{
    push({type:'workspace.update',id,index:0,done:true,data:JSON.stringify({type:'unchanged',cursor})});
    document.body.dataset.confirmedCursor=cursor;
   });
  };
  attachWorkspaceLive(socket,()=> 'fixture');
  push({type:'workspace.live',version:1,supportedTargets:['directory']});
  // Local service readiness can stay true while the phone loses its network.
  const ready=navigator.onLine;
  function ClassicChats(){
   const catalog=useTownDirectory(true,ready);
   return createElement(AndroidWorkspace,{ready,directory:catalog.directory,directoryError:catalog.error,refresh:catalog.refresh,
    detail:false,host:'fixture',unread:()=>false});
  }
  createRoot(document.getElementById('root')).render(createElement(BrowserWorkspace.Provider,{value:true},createElement(ClassicChats)));
  </script>`);
 browser=await chromium.launch({channel:process.platform==='win32'?'msedge':'chrome',headless:true});
},30000);
afterAll(async()=>{await browser?.close();await server?.close();if(cacheDir)await rm(cacheDir,{recursive:true,force:true});});

it.each([true,false])('rechecks cached Classic chat activity when the phone is shown (online=%s)',async online=>{
 const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,timezoneId:'Asia/Shanghai'});
 try{
  await page.clock.setFixedTime(new Date('2026-12-24T10:01:00+08:00'));
  await page.addInitScript(({online,cached})=>{
   Object.defineProperty(navigator,'onLine',{get:()=>online});
   window.addEventListener('fixture-network',event=>{
    online=(event as CustomEvent<boolean>).detail;
    window.dispatchEvent(new Event(online?'online':'offline'));
   });
   localStorage.setItem('butler:workspace-directory',JSON.stringify(cached));
  },{online,cached:directory(false)});
  const reads:string[]=[];
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:html}));
  await page.route('**/api/**',route=>{
   const request=new URL(route.request().url());
   if(request.pathname==='/api/workspace/directory'){
    reads.push(request.search);
    return route.fulfill({json:directory(true)});
   }
   return route.fulfill({json:{computers:[],devices:[]}});
  });
  await page.goto(url);
  const row=(title:string)=>page.locator('.android-list-row').filter({hasText:title});
  const old=row('Language settings'),running=old.getByRole('img',{name:'Running',exact:true});
  await old.getByText('18:11',{exact:true}).waitFor({timeout:10000});
  expect(await page.locator('.phone-source').innerText()).toContain('Classic');
  expect(reads).toEqual([]);
  await page.evaluate(()=>window.dispatchEvent(new Event('fixture-show-chats')));
  if(!online){
   expect(await running.count()).toBe(0);
   expect(reads).toEqual([]);
   return;
  }
  const confirmedCursor=()=>page.locator('body').getAttribute('data-confirmed-cursor');
  await expect.poll(confirmedCursor).toBeTruthy();
  await expect.poll(()=>reads.some(query=>new URLSearchParams(query).get('pages')==='true'),{timeout:5000}).toBe(true);
  await old.getByText('23:40',{exact:true}).waitFor({timeout:5000});
  await expect.poll(confirmedCursor).toBe('current');
  expect(await running.count()).toBe(0);
  const active=row('Active task').getByRole('img',{name:'Running',exact:true});
  const paused=row('Paused task').getByRole('img',{name:'Paused',exact:true});
  expect(await active.count()).toBe(1);
  expect(await paused.count()).toBe(1);
  const network=(online:boolean)=>page.evaluate(detail=>window.dispatchEvent(new CustomEvent('fixture-network',{detail})),online);
  await network(false);
  await active.waitFor({state:'detached',timeout:5000});
  expect(await row('Active task').isVisible()).toBe(true);
  expect(await paused.count()).toBe(1);
  expect(reads).toHaveLength(1);
  await network(true);
  await active.waitFor({timeout:5000});
  expect(reads).toHaveLength(2);
  expect(await running.count()).toBe(0);
  expect(await paused.count()).toBe(1);
 }finally{await page.close();}
},25000);
