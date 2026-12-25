import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {it,expect} from 'vitest';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {isAllowedPublicRequest} from '../src/server/public-policy';
it('exposes only scoped, authenticated creation routes and validates payloads before native writes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'workspace-http-')),store=new Store(join(root,'state.sqlite'));let writes=0;
 const workspace={projects:async()=>({projects:[],defaultDirectory:'/home/test/Projects'}),renameSession:async()=>{writes++;return {status:'renamed'};},deleteSession:async()=>{writes++;return {status:'deleted'};},forkSession:async()=>{writes++;return {id:'forked'};},createSession:async()=>{writes++;return {id:'created'};},createProject:async()=>{writes++;return {id:'project'};}};
 const server=createServer(createApp({store,adapter:new CodexAdapter({codexHome:root}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'test',codexWorkspace:workspace as any,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}));
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();if(!address||typeof address==='string')throw Error('port');
 const base=`http://127.0.0.1:${address.port}/api/apps/codex`;
 const post=(route:string,body:unknown,auth=true)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{'X-Butler-Token':'test'}:{})},body:JSON.stringify(body)});
 try{
  expect((await fetch(base+'/projects')).status).toBe(200);
  const body={requestId:randomUUID(),projectId:'p'};
  expect((await post('/sessions',body,false)).status).toBe(403);
  expect((await post('/sessions',{...body,approvalPolicy:'never'})).status).toBe(400);
  expect((await post('/projects',{requestId:randomUUID(),name:'new',path:'/home/test/new',createDirectory:true,shell:'anything'})).status).toBe(400);expect(writes).toBe(0);
  expect((await post('/sessions',body)).status).toBe(200);expect(writes).toBe(1);
  expect(isAllowedPublicRequest('GET','/api/apps/codex/projects')).toBe(true);expect(isAllowedPublicRequest('POST','/api/apps/codex/projects')).toBe(true);expect(isAllowedPublicRequest('POST','/api/apps/codex/sessions')).toBe(true);
  expect(isAllowedPublicRequest('POST','/api/apps/codex/project/delete')).toBe(false);
  const fork='/sessions/'+randomUUID()+'/fork',request={requestId:randomUUID()};
  expect((await post(fork,request,false)).status).toBe(403);
  for(const extra of [{approvalPolicy:'never'},{cwd:'/tmp'},{threadId:randomUUID()},{lastTurnId:'other'}])expect((await post(fork,{...request,...extra})).status).toBe(400);
  expect((await post('/sessions/not-a-uuid/fork',request)).status).toBe(400);expect(writes).toBe(1);
  expect((await post(fork,request)).status).toBe(200);expect(writes).toBe(2);
  expect(isAllowedPublicRequest('POST','/api/apps/codex'+fork)).toBe(true);
  expect(isAllowedPublicRequest('DELETE','/api/apps/codex'+fork)).toBe(false);
  for(const action of ['rename','delete']){
   const path=fork.replace('/fork','/'+action),payload={requestId:randomUUID(),...(action==='rename'?{title:'新名称'}:{confirmed:true})};
   expect((await post(path,payload,false)).status).toBe(403);expect((await post(path,{...payload,path:'/private/file'})).status).toBe(400);
   expect(isAllowedPublicRequest('POST','/api/apps/codex'+path)).toBe(true);
   expect((await post(path,payload)).status).toBe(200);
  }
  expect((await post(fork.replace('/fork','/delete'),{requestId:randomUUID(),confirmed:false})).status).toBe(400);
 }finally{await new Promise<void>(r=>server.close(()=>r()));store.close();rmSync(root,{recursive:true,force:true});}
});
