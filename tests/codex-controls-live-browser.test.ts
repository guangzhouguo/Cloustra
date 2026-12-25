import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {WebSocketServer,type WebSocket as ServerWebSocket} from 'ws';

it('keeps negotiated submission IDs through live updates and avoids success-path HTTP reads or invalidations',async()=>{
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const sockets=new WebSocketServer({noServer:true});
 const watches:Array<{socket:ServerWebSocket;id:string;target:{kind:string;source?:string}}>=[];
 let queued=true,posts=0,queueReads=0,questionReads=0;
 const answers:Record<string,unknown>[]=[];
 const controls=(source:string)=>({threadId:'thread-a',source,items:source==='live'?[{id:'approval',threadId:'thread-a',turnId:'turn',kind:'approval',blocking:true,title:'允许命令？',decisions:[{id:'once',label:'仅允许这一次'}]}]:[]});
 const queue=()=>({threadId:'thread-a',activeTurnId:null,canSteer:false,items:queued?[{id:'queued',text:'待撤回的消息',revision:'one',imageCount:0,owned:true,canDelete:true,canSteer:false}]:[]});
 vite.httpServer!.on('upgrade',(request,transport,head)=>{if(request.url==='/fixture-controls')sockets.handleUpgrade(request,transport,head,ws=>{
  ws.send(JSON.stringify({type:'workspace.live',version:1,supportedTargets:['interactions','queue']}));
  ws.on('message',data=>{
   const event=JSON.parse(String(data));if(event.type!=='workspace.watch')return;
   watches.push({socket:ws,id:event.id,target:event.target});
   const value=event.target.kind==='queue'?queue():controls(event.target.source);
   ws.send(JSON.stringify({type:'workspace.update',id:event.id,index:0,done:true,data:JSON.stringify({type:'snapshot',cursor:'one',value})}));
  });
 });});
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6000);await page.clock.install();
  await page.route('**/api/**',route=>{
   const url=new URL(route.request().url());
   if(url.pathname.endsWith('/interactions/answer')){answers.push(route.request().postDataJSON());return route.fulfill({json:{threadId:'thread-a',requestId:'approval',status:'resolved'}});}
   if(url.pathname.endsWith('/queue/action')){
    posts++;queued=false;
    for(const watch of watches.filter(w=>w.target.kind==='queue'))watch.socket.send(JSON.stringify({type:'workspace.update',id:watch.id,index:0,done:true,data:JSON.stringify({type:'snapshot',cursor:'two',value:queue()})}));
    return route.fulfill({json:{threadId:'thread-a',queueId:'queued',status:'deleted'}});
   }
   if(url.pathname.endsWith('/queue')){queueReads++;return route.fulfill({json:queue()});}
   if(url.pathname.endsWith('/interactions')){questionReads++;return route.fulfill({json:{...controls(url.searchParams.get('source')!),submissionReceipts:'question-uuid-v1'}});}
   return route.fulfill({status:404,json:{}});
  });
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/codex-ignore.html`);
  await page.getByRole('button',{name:'撤回',exact:true}).waitFor();
  await page.evaluate(async()=>{
   const live=await(new Function('return import("/src/client/workspace-live-client.ts")'))();
   const events=await(new Function('return import("/src/client/sync-events.ts")'))();
   const state=window as unknown as {queueInvalidations:number};state.queueInvalidations=0;
   events.subscribeSyncEvents('session','thread-a',()=>state.queueInvalidations++);
   const socket=new WebSocket(`ws://${location.host}/fixture-controls`);live.attachWorkspaceLive(socket,()=>'fixture-token');
   await new Promise<void>(resolve=>socket.addEventListener('message',()=>resolve(),{once:true}));
  });
  await expect.poll(()=>watches.length).toBe(3);
  const initial={queue:queueReads,questions:questionReads};
  await page.getByRole('button',{name:'撤回',exact:true}).click();
  await page.getByRole('button',{name:'撤回',exact:true}).waitFor({state:'detached'});
  await page.getByRole('button',{name:'仅允许这一次',exact:true}).click();
  await expect.poll(()=>answers).toEqual([{requestId:'approval',decision:'once',clientRequestId:expect.any(String)}]);
  await page.getByRole('button',{name:'仅允许这一次',exact:true}).waitFor({state:'detached'});
  await page.clock.fastForward(1000);
  expect(posts).toBe(1);expect({queue:queueReads,questions:questionReads}).toEqual(initial);
  expect(await page.evaluate(()=>(window as unknown as {queueInvalidations:number}).queueInvalidations)).toBe(0);
 }finally{await browser.close();for(const ws of sockets.clients)ws.terminate();await new Promise<void>(resolve=>sockets.close(()=>resolve()));await vite.close();}
},30000);
