import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {WebSocketServer} from 'ws';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ExecuteRemote} from '../src/server/remote/types';
import {bindWorkspaceLive} from '../src/server/workspace-live-socket';
import {bindSessionSyncSocket} from '../src/server/session-sync-socket';
import {bindSessionFileSocket} from '../src/server/session-file-socket';
import {DirectTransfers} from '../src/server/direct-transfers';
import {offlineSession} from '../src/client/cloud-session';
import type {RemoteCall} from '../src/shared/remote/contracts';

it.each(['chrome','webkit'] as const)('refreshes questions/history on WebSocket events and transfers files without HTTP in %s',async engine=>{
 const threadId='44444444-4444-4444-8444-444444444444',now=new Date().toISOString(),detail=offlineSession({id:threadId,title:'同步测试'});
 detail.observedAt=now;let question=false,revision=0,httpReads:string[]=[],ready=false,saved:Buffer|undefined;const calls:string[]=[];
 const read=(operation:string,source?:string)=>{
  if(operation==='codex.sidebar')return {sections:[],total:0,loaded:0,partial:false,observedAt:now,source:'fixture',note:''};
  if(operation==='codex.bridge')return {state:'ready',canSend:true,reason:''};
  if(operation==='codex.sync')return {type:'snapshot',cursor:String(revision),detail};
  if(operation==='codex.deliveries'||operation==='documents.getCodexSessionsByIdArtifacts')return [];
  if(operation==='codex.queue')return {threadId,activeTurnId:null,canSteer:true,items:[]};
  if(operation==='codex.interactions')return {threadId,source,items:question&&source!=='history'?[{id:'approval',threadId,turnId:'turn',kind:'approval',title:'需要访问文件',blocking:true,decisions:[{id:'once',label:revision>1?'以更新权限继续':'允许本次'},{id:'deny',label:'拒绝'}]}]:[],questionHistory:[]};
  return {};
 };
 const live=new Set<ReturnType<typeof bindWorkspaceLive>>();
 const root=await mkdtemp(join(tmpdir(),'ws-browser-files-')),bytes=Buffer.from('session file over websocket');
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPmQAAAAASUVORK5CYII=','base64');
 const transfers=new DirectTransfers({dataDir:root,finalize:async(_call,source)=>{saved=source.path?await readFile(source.path):Buffer.from(source.bytes!);return {status:201,body:{id:'saved'}};},lookupReceipt:async()=>undefined,resolveFile:async call=>call.operation==='core.sessionImage'?{name:'image',mime:'image/png',size:png.length,bytes:png}:{name:'session.txt',mime:'text/plain',size:bytes.length,bytes}});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const syncSockets=new WebSocketServer({noServer:true,maxPayload:16384}),fileSockets=new WebSocketServer({noServer:true,maxPayload:131072});
 vite.httpServer!.on('upgrade',(request,socket,head)=>{
  if(!request.url?.startsWith('/events'))return;
  if(request.headers['sec-websocket-protocol']==='butler-files-v1'){fileSockets.handleUpgrade(request,socket,head,ws=>bindSessionFileSocket(ws,{transfers,authorize:()=>({accessMode:'local',csrfToken:'synthetic-compaction-token',principal:{computerId:'local',sessionId:'local',origin:'local',preview:false}})}));return;}
  syncSockets.handleUpgrade(request,socket,head,ws=>{
    const authorize=()=>({accessMode:'local' as const,csrfToken:'synthetic-compaction-token'});
    const execute:ExecuteRemote=async(call:RemoteCall,context)=>{context.assertAuthorized();calls.push(call.operation);return {kind:'json',status:200,body:read(call.operation,call.query.source)};};
    bindSessionSyncSocket(ws,{authorize,execute});
    const notify=bindWorkspaceLive(ws,{authorize,execute,nativeThread:id=>id,readDirectory:async cursor=>({cursor,type:'unchanged'})});
    live.add(notify);ws.once('close',()=>live.delete(notify));
  });
 });
 const browser=await (engine==='chrome'?chromium.launch({channel:'chrome',headless:true}):webkit.launch({headless:true}));
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(10000);
  let probes=0;
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/browser/human')return route.fulfill({json:{requests:[]}});
   if(path==='/api/upload-diagnostics')return route.fulfill({status:204});
   if(ready)httpReads.push(path);
   if(path.endsWith('/documents/inputs/capabilities')){probes++;return route.fulfill({json:{sessionFiles:true,preparedInputs:true}});}
   const operation=path.endsWith('/sidebar')?'codex.sidebar':path.endsWith('/bridge')?'codex.bridge':path.endsWith('/sync')?'codex.sync':path.endsWith('/deliveries')?'codex.deliveries':path.endsWith('/queue')?'codex.queue':path.endsWith('/interactions')?'codex.interactions':undefined;
   return operation?route.fulfill({json:read(operation,new URL(route.request().url()).searchParams.get('source')??undefined)}):route.fulfill({status:404,json:{error:'No fixture HTTP route'}});
  });
  const port=(vite.httpServer!.address()as {port:number}).port;await page.goto(`http://127.0.0.1:${port}/tests/fixtures/compaction-message.html`);
  await page.locator('.codex-composer textarea').waitFor();
  await page.evaluate(async id=>{
   const wire=await(new Function('return import("/src/client/session-sync-socket.ts")'))(),events=await(new Function('return import("/src/client/sync-events.ts")'))(),api=await(new Function('return import("/src/client/api.ts")'))();
   const live=await(new Function('return import("/src/client/workspace-live-client.ts")'))();
   const socket=new WebSocket(`ws://${location.host}/events`);live.attachWorkspaceLive(socket,()=>api.getToken());wire.attachSessionSyncSocket(socket,api.captureAccessCheck(),events.dispatchSyncReconnect);socket.addEventListener('message',event=>events.dispatchSyncEvent(JSON.parse(event.data)));
   await new Promise<void>(resolve=>socket.addEventListener('message',()=>resolve(),{once:true}));
   // Finish the composer's one-time capability probe before measuring HTTP
   // traffic. Later probes and file transfers are still counted.
   await api.sessionFilesAvailable(id);
  },threadId);
  await expect.poll(()=>calls.includes('codex.interactions')).toBe(true);ready=true;httpReads=[];question=true;revision++;
  detail.items=[{id:'answer',turnId:'turn',role:'assistant',kind:'agentMessage',text:'来自实时连接的新回复',timestamp:now}];
  for(const notify of live){notify({type:'session.changed',app:'codex',threadId});notify({type:'controls.changed',threadId});}
  for(const ws of syncSockets.clients)ws.send(JSON.stringify({type:'session.changed',app:'codex',threadId}));
  await page.getByText('来自实时连接的新回复',{exact:true}).waitFor();
  await page.getByRole('button',{name:'会话交互 · 1 项待处理',exact:true}).click();
  const controls=page.getByRole('dialog',{name:'会话交互 · 同步测试',exact:true})
    .getByRole('region',{name:'当前会话待处理事项',exact:true});
  await controls.getByRole('button',{name:'允许本次',exact:true}).waitFor();
  // Opening the panel can introduce additional readers with their own initial
  // HTTP snapshot. Once mounted, a second revision must arrive without one.
  const before=calls.filter(op=>op==='codex.interactions').length;
  httpReads=[];revision++;
  detail.items=[{...detail.items[0],text:'正文第二次修订'}];
  for(const notify of live){notify({type:'session.changed',app:'codex',threadId});notify({type:'controls.changed',threadId});}
  await page.getByText('正文第二次修订',{exact:true}).waitFor();
  await controls.getByRole('button',{name:'以更新权限继续',exact:true}).waitFor();
  expect(calls.filter(op=>op==='codex.interactions').length).toBeGreaterThan(before);
  expect(httpReads.filter(path=>/\/(sync|interactions)$/.test(path))).toEqual([]);
  httpReads=[];
  const file=await page.evaluate(async()=>{
   const api=await(new Function('return import("/src/client/api.ts")'))(),transport=await(new Function('return import("/src/client/remote-transport.ts")'))();
   const notices:string[]=[];
   const unsubscribe=transport.subscribeRemoteTransfers(()=>{for(const row of transport.getRemoteTransfers())notices.push(row.name);});
   const image=new Image();
   try{
    image.src=URL.createObjectURL(await api.apiImage('/api/session-images/'+crypto.randomUUID()+'?quality=thumbnail'));
    await image.decode();
   }finally{unsubscribe();URL.revokeObjectURL(image.src);}
   const uploaded=await api.uploadAttachment(new File(['exact browser bytes'],'browser.txt',{type:'text/plain'}));
   const download=await transport.readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}},{retainDownload:true});
   return {width:image.naturalWidth,notices,uploaded,text:await new Response(download.stream).text()};
  });
  expect(file).toEqual({width:1,notices:[],uploaded:{id:'saved'},text:bytes.toString()});expect(saved?.toString()).toBe('exact browser bytes');expect(httpReads).toEqual([]);expect(probes).toBe(1);
 }finally{await browser.close();for(const server of [syncSockets,fileSockets]){for(const ws of server.clients)ws.terminate();await new Promise<void>(resolve=>server.close(()=>resolve()));}await vite.close();transfers.close();await rm(root,{recursive:true,force:true});}
},40000);
