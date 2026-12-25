import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';
import type {SessionItem} from '../src/shared/types';

const threadId='01999999-1111-7111-8111-111111111111';
const user=(id:string,date:string,text:string):SessionItem=>({id,turnId:id,role:'user',kind:'userMessage',text,timestamp:date});
const reply=(id:string,date:string,text:string):SessionItem=>({id,turnId:id,role:'assistant',kind:'agentMessage',text,timestamp:date});

for(const engine of ['chromium','webkit'] as const)it(`restores missing November 4 and 5 dialogue behind an old receipt on phone ${engine}`,async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
 const browser=await(engine==='chromium'?chromium.launch({channel:'chrome',headless:true}):webkit.launch({headless:true}));
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(8000);
  const old={...user('old','2026-11-03T13:07:00Z','November 3 accepted request'),clientRequestId:'receipt'};
  const seed={...offlineSession({id:threadId,title:'History context'}),items:[{...old,id:'received:receipt',receiptPending:{imageCount:0,state:'received' as const}}]};
  seed.session.stateSource='native';
  await page.addInitScript(value=>{(window as Window&{historyContextSeed?:unknown}).historyContextSeed=value;},seed);
  const recent={...offlineSession({id:threadId,title:'History context'}),items:[user('latest-user','2026-11-08T13:00:00Z','November 8 request'),reply('latest-reply','2026-11-08T13:01:00Z','November 8 reply')],historyPage:{before:'middle',hasMore:true},totalItems:8};
  const cursors:string[]=[],writes:string[]=[];let release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);
  let releaseNative!:()=>void;const nativeGate=new Promise<void>(resolve=>releaseNative=resolve);
  await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname;let value:unknown={};
   if(route.request().method()!=='GET')writes.push(path);
   if(path.endsWith('/history')){
    const before=url.searchParams.get('before')!;cursors.push(before);
    if(before==='middle'){await gate;value={threadId,items:[user('middle-user','2026-11-05T13:00:00Z','November 5 request'),reply('middle-reply','2026-11-05T13:01:00Z','November 5 reply')],nextCursor:'older',hasMore:true,observedAt:'2026-11-08T14:00:00Z'};}
    else value={threadId,items:[old,reply('missing-reply','2026-11-04T13:00:00Z','November 4 previously missing reply')],nextCursor:null,hasMore:false,observedAt:'2026-11-08T14:00:00Z'};
   }else if(path.endsWith('/sync')){await nativeGate;value={type:'snapshot',cursor:'recent',detail:recent};}
   else if(path.endsWith('/sidebar'))value={sections:[],total:1,loaded:1,partial:false,note:'',observedAt:'',preferences:{}};
   else if(path.endsWith('/bridge'))value={state:'unavailable',canSend:false,reason:'fixture'};
   else if(path.endsWith('/deliveries'))value=[];
   else if(path.endsWith('/interactions'))value={threadId,items:[],questionHistory:[]};
   else if(path.endsWith('/queue'))value={threadId,activeTurnId:null,canSteer:false,items:[]};
   else if(path.endsWith('/artifacts'))value={items:[]};
   else if(path.includes('/api/uw/'))value={threadId,messages:[],tasks:[],canSend:false};
   await route.fulfill({json:value});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/history-context.html`);
  await page.getByText('November 3 accepted request',{exact:true}).waitFor();
  releaseNative();
  await page.getByText('正在补齐消息…',{exact:true}).waitFor();
  await page.getByRole('textbox',{name:'给 Codex 会话 History context 发送消息'}).focus();
  release();
  await page.getByText('November 4 previously missing reply',{exact:true}).waitFor();
  await page.getByText('November 5 request',{exact:true}).waitFor();
  expect(cursors).toEqual(['middle','older']);
  expect(await page.getByText('November 3 accepted request',{exact:true}).count()).toBe(1);
  expect(await page.evaluate(()=>document.activeElement?.tagName)).toBe('TEXTAREA');
  expect(await page.evaluate(()=>document.scrollingElement!.scrollTop)).toBe(0);
  expect(writes).toEqual([]);
 }finally{await browser.close();await vite.close();}
},30000);
