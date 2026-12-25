import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it} from 'vitest';
import {createApp} from '../src/server/app';
import {CodexDeliveryService,CodexDeliveryStore} from '../src/server/codex-delivery';
import {CodexAdapter} from '../src/server/adapters/codex';
import {Store} from '../src/server/store';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {createPairedRoomPolicy} from '../src/server/paired-room-policy';

it('validates the paused turn and shares a single continuation receipt over HTTP and direct connections',async()=>{
 const root=mkdtempSync(join(tmpdir(),'session-continue-')),store=new Store(join(root,'state.sqlite'));
 const deliveries=new CodexDeliveryStore(':memory:'),threadId=crypto.randomUUID(),expectedTurnId='paused-1';
 const writes:unknown[]=[];
 const codexSync=new CodexDeliveryService({store:deliveries,
  adapter:{read:async id=>({session:{id,archived:false}}),readTurn:async()=>({status:'interrupted'})},
  bridge:{status:async()=>({state:'ready',canSend:true,reason:''}),request:async<T>(method:string,params:unknown)=>{
   if(method==='thread/resume'||method==='thread/read')return {thread:{id:threadId,status:{type:'idle'}}} as T;
   if(method==='thread/turns/list')return {data:[{id:expectedTurnId,status:'interrupted'}]} as T;
   if(method==='thread/queue/list')return {data:[],nextCursor:null} as T;
   if(method==='turn/start'){writes.push(params);return {turn:{id:'next',status:'inProgress'}} as T;}
   throw Error('Unexpected '+method);
  }}});
 const app=createApp({store,codexSync,adapter:new CodexAdapter({codexHome:root}),dataDir:root,projectRoot:root,credentialConfigured:false,token:'fixture',
  runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{
  const path='/api/apps/codex/sessions/'+threadId+'/continue',body={expectedTurnId};
  const url='http://127.0.0.1:'+(server.address() as {port:number}).port+path;
  const post=(value:unknown,token='fixture')=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify(value)});
  expect(isAllowedPublicRequest('POST',path)).toBe(true);
  expect(()=>createPairedRoomPolicy({roomIds:[],sessions:[]}).authorize({method:'POST',path,body})).toThrow();
  expect((await post(body,'wrong')).status).toBe(403);
  for(const text of ['草稿','继续','Continue',''])expect((await post({...body,text})).status).toBe(400);
  expect((await post({...body,expectedTurnId:'old'})).status).toBe(409);
  expect(writes).toHaveLength(0);
  const first=await post(body),receipt=await first.json();
  expect(first.status).toBe(202);expect(receipt).toMatchObject({expectedTurnId,threadId,status:'running'});
  const context={accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
  const second=await app.locals.executeRemote(matchRemoteCall('POST',path,{expectedTurnId}),context);
  expect(second).toMatchObject({kind:'json',status:202,body:receipt});
  expect(writes).toEqual([{threadId,turnTrigger:'resume_interrupted_task',input:[]}]);
  expect(codexSync.list(threadId,[receipt.requestId])).toEqual([]);
 }finally{
  server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  await app.locals.closeRoomCoordinator();await app.locals.closeUploadTransfers();deliveries.close();store.close();rmSync(root,{recursive:true,force:true});
 }
});
