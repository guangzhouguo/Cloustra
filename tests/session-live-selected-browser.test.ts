import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {WebSocketServer,type WebSocket as ServerWebSocket} from 'ws';
import {offlineSession} from '../src/client/cloud-session';

it('streams the selected workspace session without notification or timer body reads and resumes on loss',async()=>{
 const project='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',native='44444444-4444-4444-8444-444444444444',now=new Date().toISOString();
 let detail={...offlineSession({id:native,title:'实时正文'}),observedAt:now},cursor='one';
 const reads:string[]=[],watched:Array<{id:string;target:unknown;cursor:string}>=[];
 let socket:ServerWebSocket|undefined;
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const sockets=new WebSocketServer({noServer:true});
 vite.httpServer!.on('upgrade',(request,transport,head)=>{if(request.url==='/fixture-live')sockets.handleUpgrade(request,transport,head,ws=>{
  socket=ws;ws.send(JSON.stringify({type:'workspace.live',version:1}));
  ws.on('message',bytes=>{const value=JSON.parse(String(bytes));if(value.type==='workspace.watch'){watched.push(value);ws.send(JSON.stringify({type:'workspace.update',id:value.id,index:0,done:true,data:JSON.stringify({type:'unchanged',cursor,observedAt:now})}));}});
 });});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(8000);await page.clock.install();
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url()),path=url.pathname;
   if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:project,name:'同步项目',roots:['/fixture'],nativeProjectId:'np'}],sessions:[{id:session,projectId:project,title:'实时正文',cwd:'/fixture',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:now,summary:detail.session}],observedAt:now,sync:{available:true,note:''}}});
   if(path.endsWith('/sync')){reads.push(url.pathname+url.search);return route.fulfill({json:{type:'snapshot',cursor,detail}});}
   if(path.endsWith('/bridge'))return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
   if(path.endsWith('/deliveries'))return route.fulfill({json:[]});
   if(path.endsWith('/queue'))return route.fulfill({json:{threadId:native,activeTurnId:null,canSteer:false,items:[]}});
   if(path.endsWith('/interactions'))return route.fulfill({json:{threadId:native,items:[]}});
   return route.fulfill({status:404,json:{error:'fixture'}});
  });
  const port=(vite.httpServer!.address() as {port:number}).port;
  await page.goto(`http://127.0.0.1:${port}/tests/fixtures/app-workspace.html?syntheticCloud=1&roomUw=1&workspaceSession=${session}`);
  await page.locator('.codex-composer textarea').waitFor();expect(reads).toHaveLength(1);expect(reads[0]).toContain("limit=20");
  const connect=()=>page.evaluate(async()=>{
   const live=await(new Function('return import("/src/client/workspace-live-client.ts")'))();
   const socket=new WebSocket(`ws://${location.host}/fixture-live`);live.attachWorkspaceLive(socket,()=>'synthetic-workspace-token');
   await new Promise<void>(resolve=>socket.addEventListener('message',()=>resolve(),{once:true}));
  });
  await connect();await expect.poll(()=>watched.length).toBe(1);
  expect(watched[0]).toMatchObject({target:{kind:'session',operation:'workspace.sync',id:session,limit:20},cursor:'one'});
  const stream=(text:string,nextCursor:string)=>{
   const {items,...meta}=detail;
   const item={id:'reply',turnId:'turn',role:'assistant' as const,kind:'agentMessage',text,timestamp:now};
   socket!.send(JSON.stringify({type:'workspace.update',id:watched.at(-1)!.id,index:0,done:true,data:JSON.stringify({type:'delta',cursor:nextCursor,baseCursor:cursor,meta,order:['turn:reply'],upserts:[item],removed:[]})}));
   cursor=nextCursor;detail={...detail,items:[item]};
  };
  stream('回复正在增长','two');await page.getByText('回复正在增长',{exact:true}).waitFor();
  stream('回复最终内容','three');await page.getByText('回复最终内容',{exact:true}).waitFor();
  expect(await page.getByText('回复最终内容',{exact:true}).count()).toBe(1);
  await page.evaluate(async()=>{const events=await(new Function('return import("/src/client/sync-events.ts")'))();events.dispatchSyncEvent({type:'session.changed',app:'codex',threadId:'44444444-4444-4444-8444-444444444444'});window.dispatchEvent(new Event('pageshow'));});
  await page.clock.fastForward(35000);expect(reads).toHaveLength(1);
  socket!.close();await expect.poll(()=>reads.length,{timeout:5000}).toBe(2);expect(reads[1]).toContain('cursor=three');
  await connect();await expect.poll(()=>watched.length).toBe(2);expect(watched[1].cursor).toBe('three');
 }finally{await browser.close();for(const ws of sockets.clients)ws.terminate();await new Promise<void>(resolve=>sockets.close(()=>resolve()));await vite.close();}
},30000);
