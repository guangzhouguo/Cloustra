import {classifyRemoteRoute,matchRemoteCall} from '../src/shared/remote/registry';
import {randomUUID} from 'node:crypto';
import {createServer,request} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,it,expect,vi} from 'vitest';
import {Applications} from '../src/server/applications';
import {MobileAccess,mobileSessionCookie} from '../src/server/mobile-access';

import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {CodexAdapter} from '../src/server/adapters/codex';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import type {SessionDetail} from '../src/shared/types';
const id='11111111-1111-4111-8111-111111111111';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
it('serves App-owned creation and history behind the same phone CSRF boundary',async()=>{
 const root=mkdtempSync(join(tmpdir(),'app-workspace-http-')),store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const adapter={read:async()=>{throw Error('Agent offline');}} as unknown as CodexAdapter;
 const app=createApp({store,workspace,adapter,projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();workspace.close();store.close();rmSync(root,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/api/workspace`;
 const post=(path:string,body:unknown,auth=true)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...auth?{'X-Butler-Token':'fixture-token'}:{}},body:JSON.stringify(body)});
 expect((await fetch(base+'/directory')).status).toBe(200);
 expect((await post('/projects',{requestId:id,name:'论文',path:root,createDirectory:false},false)).status).toBe(403);
 const created=await post('/projects',{requestId:id,name:'论文',path:root,createDirectory:false});expect(created.status).toBe(200);const project=await created.json();
 const directContext={accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const directProject=await app.locals.executeRemote(matchRemoteCall('POST','/api/workspace/projects',{requestId:id,name:'论文',path:root,createDirectory:false}),directContext);expect(directProject).toEqual({kind:'json',status:200,body:project});
 const session=await post('/sessions',{requestId:'22222222-2222-4222-8222-222222222222',projectId:project.id,title:'讨论',agent:'codex'});expect(session.status).toBe(200);const result=await session.json();
 expect(result).toMatchObject({connected:false,session:{projectId:project.id,nativeThreadId:null}});
 const directory=await (await fetch(base+'/directory')).json();expect(directory.sessions[0].id).toBe(result.session.id);
 expect((await post(`/projects/${project.id}/remove`,{},false)).status).toBe(403);
 expect((await post(`/projects/${project.id}/remove`,{})).status).toBe(200);
 const ungrouped=await (await fetch(base+'/directory')).json();expect(ungrouped.projects[0].systemGroup).toBe('ungrouped');expect(ungrouped.sessions[0].id).toBe(result.session.id);
 expect((await post(`/projects/${project.id}/restore`,{},false)).status).toBe(403);
 expect((await post(`/projects/${project.id}/restore`,{})).status).toBe(200);
 expect(isAllowedPublicRequest('POST',`/api/workspace/projects/${project.id}/remove`)).toBe(true);expect(isAllowedPublicRequest('POST',`/api/workspace/projects/${project.id}/restore`)).toBe(true);
 expect((await post('/sessions',{requestId:id,projectId:project.id,title:'x',agent:'zcode',mode:'server'})).status).toBe(400);
 expect((await post('/sessions',{requestId:id,projectId:project.id,title:'x',agent:'zcode'},false)).status).toBe(403);
 expect(isAllowedPublicRequest('GET','/api/workspace/zcode/status')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/workspace/zcode/connect')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/workspace/sessions/'+result.session.id+'/zcode/messages')).toBe(true);
 expect((await post('/zcode/connect',{},false)).status).toBe(403);
 expect((await post('/sessions/'+result.session.id+'/zcode/stop',{},false)).status).toBe(403);
 expect((await post('/sessions/'+result.session.id+'/zcode/messages',{text:'no',attachments:[{type:'image',path:'/tmp/not-allowed'}]})).status).toBe(400);
 expect((await post('/sessions/'+result.session.id+'/zcode/messages',{text:'no'},false)).status).toBe(403);
 expect((await post('/sessions/'+result.session.id+'/zcode/messages',{text:'no'})).status).toBe(409);
 expect((await fetch(base+'/folders?path=..')).status).toBe(400);
 expect((await fetch(base+`/sessions/${id}/sync?limit=201`)).status).toBe(400);
 expect((await fetch(base+'/directory?unknown=1')).status).toBe(400);
 for(const path of ['/api/workspace/directory',`/api/workspace/sessions/${id}`,`/api/workspace/sessions/${id}/sync`,`/api/workspace/sessions/${id}/history`])expect(isAllowedPublicRequest('GET',path)).toBe(true);
 for(const path of ['/api/workspace/projects','/api/workspace/sessions',`/api/workspace/sessions/${id}/connect`])expect(isAllowedPublicRequest('POST',path)).toBe(true);
 expect(isAllowedPublicRequest('POST',`/api/workspace/sessions/${id}/delete`)).toBe(false);
 workspace.bindSession(result.session.id,id);
 const snapshot:SessionDetail={session:{id,provider:'codex',title:'讨论',cwd:root,model:'gpt',updatedAt:'2026-10-18T01:00:00Z',archived:false,state:'idle',stateSource:'test',capabilities:{read:true,send:true,interrupt:true}},items:Array.from({length:100},(_,i)=>({id:`item-${i}`,role:'assistant',kind:'agentMessage',text:`已保存 ${i}`,timestamp:null})),historyPage:{before:'older-window',hasMore:true},coverage:'partial',coverageNote:'部分历史',totalItems:200,observedAt:'2026-10-18T01:00:00Z',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'test',note:''}};
 workspace.capture(snapshot);
 adapter.read=async()=>({...snapshot,items:snapshot.items.slice(-1),historyPage:{before:'settings-window',hasMore:true},observedAt:'2026-10-18T02:00:00Z'});
 expect((await fetch(base+`/codex/sessions/${id}/settings`)).status).toBe(200);
 adapter.read=async()=>{throw Error('source offline');};
 const recent=await (await fetch(base+`/sessions/${result.session.id}/sync`)).json();
 expect(recent.detail.workspace.source).toBe('saved');
 expect(recent.detail.items).toHaveLength(20);
 expect(recent.detail.historyPage.hasMore).toBe(true);
 const before=encodeURIComponent(recent.detail.historyPage.before);
 const previous=await (await fetch(base+`/sessions/${result.session.id}/history?before=${before}&limit=100`)).json();
 expect(previous.items).toHaveLength(80);
 expect(previous.nextCursor).toBe('older-window');
 const saved=await (await fetch(base+`/sessions/${result.session.id}/sync?limit=100`)).json();
 expect(saved.detail.items).toHaveLength(100);expect(saved.detail.workspace.source).toBe('saved');
 expect(saved.detail.historyPage.before).toBe('older-window');
 expect([...previous.items,...recent.detail.items]).toEqual(saved.detail.items);
 for(const suffix of ['/directory?pages=true',`/sessions/${result.session.id}`,`/sessions/${result.session.id}/sync`,`/sessions/${id}/sync`]){
  const response=await fetch(base+suffix),http=await response.json(),direct=await app.locals.executeRemote(matchRemoteCall('GET','/api/workspace'+suffix),directContext);
  expect(direct.status).toBe(response.status);
  if(suffix.startsWith('/directory')){delete http.observedAt;delete direct.body.observedAt;}
  expect(direct.body).toEqual(http);
 }
 const denied=await app.locals.executeRemote(matchRemoteCall('POST','/api/workspace/projects',{requestId:'33333333-3333-4333-8333-333333333333',name:'denied',path:root,createDirectory:false}),{...directContext,assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}});expect(denied.status).toBe(403);expect(workspace.directory().projects).toHaveLength(1);


});

it('opens only the bound desktop session in its own directory through the local workspace id',async()=>{
 const root=mkdtempSync(join(tmpdir(),'zcode-workspace-http-'));
 const store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const source='sess_'+randomUUID(),project=workspace.createProjectDraft(randomUUID(),'Project',[root]);
 workspace.publishProject(project.id);
 const draft=(agent:'codex'|'zcode')=>{
  const row=workspace.createSessionDraft(randomUUID(),project.id,'Room',root,undefined,undefined,agent==='zcode'?{}:undefined);
  workspace.publishSession(row.id);return row.id;
 };
 const bound=draft('zcode'),unbound=draft('zcode'),other=draft('codex');
 workspace.reserveDesktop(bound,root,'zcode');workspace.finishDesktop(bound,root,'zcode',source);
 const adapter=new CodexAdapter({codexHome:join(root,'empty')});
 const launch=vi.fn();
 const applications=new Applications({platform:'darwin',projectRoot:root,sources:{codex:adapter},exists:()=>true,launch});
 const generic=vi.spyOn(applications,'openOriginal').mockRejectedValue(Error('Unexpected generic desktop launch'));
 const open=vi.fn(async()=>{});
 const zcode={desktop:true,open,available:()=>true,list:()=>[],create:vi.fn(),send:vi.fn(),history:vi.fn()};
 const mobileAccess=new MobileAccess({dataDir:root}),host='butler.example.ts.net:8443',ownerLogin='owner@example.test';
 mobileAccess.configure({host,ownerLogin});
 const cookie=mobileSessionCookie(mobileAccess.pair(mobileAccess.createCode().code).token).split(';')[0];
 const app=createApp({store,workspace,adapter,applications,zcode,mobileAccess,projectRoot:root,dataDir:root,credentialConfigured:false,
  token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 cleanup.push(async()=>{
  server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));
  app.locals.closeUploadTransfers();workspace.close();store.close();rmSync(root,{recursive:true,force:true});
 });
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port,endpoint=base+'/api/apps/zcode/open';
 // Native HTTP preserves the simulated paired phone Host header.
 const mobile=(path:string,body?:unknown)=>new Promise<number|undefined>((resolve,reject)=>{
  const req=request(base+path,{method:body?'POST':'GET',headers:{Host:host,Origin:'https://'+host,Cookie:cookie,
   'Tailscale-User-Login':ownerLogin,'Content-Type':'application/json','X-Butler-Token':'fixture-token'}},
   res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 expect(await mobile('/api/workspace/directory')).toBe(200);
 expect(await mobile('/api/apps/zcode/open',{sessionId:bound})).toBe(403);
 for(const action of ['extension-install','extension-folder','open-project']){
  const path='/api/apps/zcode/'+action;
  // Never call a retired installer, even if it is accidentally reintroduced.
  expect(app.router.stack.some((layer:{route?:{path:string}})=>layer.route?.path===path)).toBe(false);
 }
 expect(launch).not.toHaveBeenCalled();
 const post=(sessionId:string,auth=true)=>fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json',
  ...auth?{'X-Butler-Token':'fixture-token'}:{}},body:JSON.stringify({sessionId})});
 expect((await post(bound,false)).status).toBe(403);
 for(const sessionId of [unbound,other])expect((await post(sessionId)).status).toBe(409);
 expect(open).not.toHaveBeenCalled();
 const response=await post(bound);
 expect(response.status).toBe(200);
 expect(await response.json()).toEqual({opened:true,exactSession:true});
 expect(open.mock.calls).toEqual([[source,root]]);
 expect(generic).not.toHaveBeenCalled();
});

it.each(['open','extension-install','extension-folder','open-project'])('keeps ZCode desktop %s out of remote transports',action=>{
 const path='/api/apps/zcode/'+action;
 expect(classifyRemoteRoute('POST',path)).toBe(action==='open'?'local-only':null);
 expect(isAllowedPublicRequest('POST',path)).toBe(false);
 expect(matchRemoteCall('POST',path,{})).toBeNull();
});

it('only exposes the approved managed operations, provider and canonical IDs',()=>{
 for(const provider of ['codex','deepseek','unsupported','constructor','__proto__','%7Acode']){
  expect(isAllowedPublicRequest('GET','/api/workspace/'+provider+'/status')).toBe(false);
  expect(isAllowedPublicRequest('POST','/api/workspace/sessions/'+id+'/'+provider+'/messages')).toBe(false);
 }
 for(const provider of ['zcode','antigravity']){
  expect(isAllowedPublicRequest('GET','/api/workspace/projects/'+id+'/'+provider)).toBe(true);
  expect(isAllowedPublicRequest('POST','/api/workspace/sessions/'+id+'/'+provider+'/messages')).toBe(true);
  expect(isAllowedPublicRequest('GET','/api/workspace/'+provider+'/status')).toBe(true);
  expect(isAllowedPublicRequest('GET','/api/workspace/'+provider+'/native/status')).toBe(true);
  expect(isAllowedPublicRequest('POST','/api/workspace/'+provider+'/native/connect')).toBe(true);
  expect(isAllowedPublicRequest('POST','/api/workspace/'+provider+'/native/status')).toBe(false);
  expect(isAllowedPublicRequest('GET','/api/workspace/'+provider+'/native/connect')).toBe(false);
 }
 expect(isAllowedPublicRequest('POST','/api/workspace/sessions/'+id+'/zcode/stop')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/workspace/sessions/'+'-'.repeat(36)+'/zcode/stop')).toBe(false);
 expect(isAllowedPublicRequest('POST','/api/workspace/zcode/open')).toBe(false);
 expect(isAllowedPublicRequest('POST','/api/workspace/zcode/status')).toBe(false);
 expect(isAllowedPublicRequest('GET','/api/workspace/zcode/connect')).toBe(false);
});
