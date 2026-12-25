import {afterEach,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';
import {mkdtemp,realpath,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp,type AppOptions} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {CodexWorkspaceService} from '../src/server/codex-workspace.js';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store.js';
import {PublicAccess} from '../src/server/public-access.js';
import type {HostSetup} from '../src/server/host-capabilities.js';
import {matchRemoteCall,classifyRemoteRoute,validateRemoteCall} from '../src/shared/remote/registry.js';
import type {RemoteContext} from '../src/server/remote/types.js';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
const context:RemoteContext={accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
const id='11111111-1111-4111-8111-111111111111';
const setup:HostSetup={observedAt:'fixture',archived:0,installation:{executable:null,desktop:null,bundle:null},automatic:{state:'fixture',message:'fixture'}};
async function fixture(configure?:(root:string)=>Partial<AppOptions>){
 const root=await realpath(await mkdtemp(join(tmpdir(),'remote-extension-'))),store=new Store(join(root,'state.sqlite'));
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'none')}),runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}},projectRoot:root,dataDir:root,hostFilesHome:root,token:'fixture',credentialConfigured:false,...configure?.(root)});
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanups.push(async()=>{await app.locals.directManager.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));store.close();await rm(root,{recursive:true,force:true});});
 const http=(method:string,path:string,body?:unknown)=>fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Butler-Token':'fixture'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const direct=(method:string,path:string,body?:unknown,trusted=context)=>app.locals.executeRemote(matchRemoteCall(method,path,body),trusted);
 return {root,app,http,direct};
}
it('registers strict native actions while keeping host repair and recheck local-only',()=>{
 for(const path of ['/api/host/recheck','/api/host/codex-connection']){expect(matchRemoteCall('POST',path,{})).toBeNull();expect(classifyRemoteRoute('POST',path)).toBe('local-only');}
 for(const [suffix,body] of [['fork',{requestId:randomUUID()}],['rename',{requestId:randomUUID(),title:'new'}],['delete',{requestId:randomUUID(),confirmed:true}]] as const){
  const call=matchRemoteCall('POST',`/api/apps/codex/sessions/${id}/${suffix}`,body);expect(call).not.toBeNull();
  expect(()=>validateRemoteCall({...call,requestId:randomUUID()})).toThrow();
  expect(matchRemoteCall('POST',`/api/apps/codex/sessions/${id}/${suffix}`,{...body,scope:'all'})).toBeNull();
 }
 expect(matchRemoteCall('POST',`/api/apps/codex/sessions/${id}/interactions/auto-approval`,{enabled:'true'})).toBeNull();
 expect(matchRemoteCall('POST',`/api/apps/codex/sessions/${id}/interactions/activity`,{threadId:id})).toBeNull();
});
it('serves the same bounded host directory, previews, exact bytes and stale-revision errors through HTTP and direct',async()=>{
 const f=await fixture(),path=join(f.root,'笔记.txt'),bytes=Buffer.from('Shared native file');await writeFile(path,bytes);
 const listing='/api/host/files?search='+encodeURIComponent('笔记');
 expect((await f.direct('GET',listing)).body).toEqual(await(await f.http('GET',listing)).json());
 const previewPath='/api/host/files/preview?path='+encodeURIComponent(path),preview=(await f.direct('GET',previewPath)).body;
 expect(preview).toEqual(await(await f.http('GET',previewPath)).json());expect(preview.text).toBe('Shared native file');
 const download='/api/host/files/download?path='+encodeURIComponent(path)+'&revision='+preview.revision;
 const file=await f.direct('GET',download);expect(file.kind).toBe('file');expect(Buffer.from(file.file.bytes)).toEqual(bytes);
 expect(Buffer.from(await(await f.http('GET',download)).arrayBuffer())).toEqual(bytes);
 await writeFile(path,'Changed');const stale=await f.http('GET',download);expect(await f.direct('GET',download)).toEqual({kind:'json',status:409,body:await stale.json()});
 const denied='/api/host/files/preview?path='+encodeURIComponent(join(f.root,'.private'));
 expect((await f.direct('GET',denied)).status).toBe(403);expect((await f.http('GET',denied)).status).toBe(403);
});
it('shares native fork, rename and deletion receipts and preserves the App deletion tombstone across transports',async()=>{
 let workspace!:WorkspaceStore,service!:CodexWorkspaceService,renames=0,forks=0,deletions=0,name='Original';const child=randomUUID();
 const f=await fixture(root=>{
  workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
  const project=workspace.importProject('codex:project','project',[root],'project'),session=workspace.createSessionDraft(randomUUID(),project.id,name,root);workspace.bindSession(session.id,id);
  const bridge={status:async()=>({state:'ready',canSend:true,reason:'fixture'}),request:async(method:string,raw:any)=>{
   if(method==='thread/read')return {thread:{id:raw.threadId,name,status:{type:'idle'}}};
   if(method==='thread/name/set'){renames++;name=raw.name;return {};}
   if(method==='thread/fork'){forks++;return {thread:{id:child,forkedFromId:id,cwd:root,projectId:'project'}};}
   if(method==='thread/delete'){deletions++;return {};}
   throw Error(method);
  }};
  service=new CodexWorkspaceService({dataDir:root,bridge:bridge as any,workspace});return {workspace,codexWorkspace:service};
 });
 cleanups.push(async()=>{service.close();workspace.close();});
 for(const [suffix,body] of [['rename',{requestId:randomUUID(),title:'Renamed'}],['fork',{requestId:randomUUID()}],['delete',{requestId:randomUUID(),confirmed:true}]] as const){
  const path=`/api/apps/codex/sessions/${id}/${suffix}`,direct=await f.direct('POST',path,body),http=await f.http('POST',path,body);
  expect(direct).toEqual({kind:'json',status:200,body:await http.json()});
 }
 expect(forks).toBe(1);expect(renames).toBe(2);expect(deletions).toBe(1);
 expect(workspace.directory().sessions.map(session=>session.nativeThreadId)).toEqual([child]);
});
it('shares host capabilities, desktop mode, automatic approval and native discussion guards',async()=>{
 let chatStore!:UwChatGptStore;let enabled=false,activities=0,mode='work';const revision='a'.repeat(64);
 const f=await fixture(root=>{
  chatStore=new UwChatGptStore(join(root,'chat.sqlite'));
  const auto=()=>({enabled,idleSeconds:30 as const,observedAt:'fixture',nextAt:null});
  return {hostCapabilities:{report:async()=>({capabilities:['fixture']} as any),prepare:async()=>setup},gptDesktopMode:{read:async()=>({scope:'desktop',mode,revision,canEdit:true} as any),update:async(body:any)=>{mode=body.mode;return {status:'updated',view:{scope:'desktop',mode,revision,canEdit:true}} as any;}},
   codexControls:{list:async()=>({threadId:id,items:[]}),answer:async()=>{throw Error('unused');},queue:async()=>({threadId:id,items:[],activeTurnId:null,canSteer:false}),actOnQueue:async()=>{throw Error('unused');},setAutoApproval:async(_id,value)=>{enabled=value;return auto();},approvalActivity:()=>{activities++;return auto();}},
   uwChatGpt:{get:async sessionId=>({sessionId,requests:chatStore.list(sessionId)} as any),send:async(sessionId,input)=>chatStore.create(sessionId,input,'native'),stop:async()=>{throw Error('unused');},select:async()=>({selected:true})}};
 });
 cleanups.push(async()=>chatStore.close());
 for(const path of ['/api/host/capabilities','/api/apps/codex/desktop-mode',`/api/uw/chatgpt/sessions/${id}`])expect((await f.direct('GET',path)).body).toEqual(await(await f.http('GET',path)).json());
 const modePath='/api/apps/codex/desktop-mode',modeBody={mode:'codex',revision};expect((await f.direct('POST',modePath,modeBody)).body).toEqual(await(await f.http('POST',modePath,modeBody)).json());
 const autoPath=`/api/apps/codex/sessions/${id}/interactions/auto-approval`;expect((await f.direct('POST',autoPath,{enabled:true})).body).toEqual(await(await f.http('POST',autoPath,{enabled:true})).json());expect(enabled).toBe(true);
 const activity=`/api/apps/codex/sessions/${id}/interactions/activity`;await f.direct('POST',activity,{});await f.http('POST',activity,{});expect(activities).toBe(2);
 const send=`/api/uw/chatgpt/sessions/${id}/messages`,body={requestId:randomUUID(),text:'One discussion message'};expect((await f.direct('POST',send,body)).body).toEqual(await(await f.http('POST',send,body)).json());expect(chatStore.list(id)).toHaveLength(1);
 const retired='/api/uw/chatgpt/connection/api-key';expect((await f.direct('POST',retired,{apiKey:'fixture'})).status).toBe(410);expect((await f.http('POST',retired,{apiKey:'fixture'})).status).toBe(410);
 const localHealth=await f.direct('GET','/api/health'),publicHealth=await f.direct('GET','/api/health',undefined,{...context,accessMode:'public'});expect(localHealth.body.instanceId).toBeTypeOf('string');expect(publicHealth.body.instanceId).toBeUndefined();
 const blocked=await f.direct('POST',send,{requestId:randomUUID(),text:'blocked'},{...context,assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}});expect(blocked.status).toBe(403);expect(chatStore.list(id)).toHaveLength(1);
});
it('fences paired desktop and native-selection mutations after a lost result without replaying the effect',async()=>{
 const computerId=randomUUID(),origin='https://extensions.example.test',basePath=`/computers/${computerId}`;
 let access!:PublicAccess,modeChanges=0,selections=0;
 const f=await fixture(root=>{
  writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'a'.repeat(43)}),{mode:0o600});
  access=new PublicAccess({dataDir:root,origin,basePath});
  return {publicAccess:access,gptDesktopMode:{read:async()=>({scope:'desktop',mode:'work',revision:'a'.repeat(64),canEdit:true}),update:async()=>{modeChanges++;return {status:'updated',view:{scope:'desktop',mode:'codex',revision:'b'.repeat(64),canEdit:true}};}},uwChatGpt:{get:async()=>{throw Error('unused');},send:async()=>{throw Error('unused');},stop:async()=>{throw Error('unused');},select:async()=>{selections++;return {selected:true};}}};
 });
 const paired=access.pair(access.createInvite().token,'fixture'),principal={computerId,sessionId:paired.session.id,origin,preview:false};
 const trusted:RemoteContext={...context,accessMode:'public',principal,csrfToken:paired.session.csrfToken};
 for(const [path,body] of [['/api/apps/codex/desktop-mode',{mode:'codex',revision:'a'.repeat(64)}],[`/api/uw/chatgpt/sessions/${id}/native`,{kind:'new-work'}]] as const){
  const call={...matchRemoteCall('POST',path,body)!,requestId:randomUUID()};
  expect((await f.app.locals.executeRemote(call,trusted)).status).toBe(200);
  expect(await f.app.locals.remoteReceipts.lookup(principal,call.requestId)).toMatchObject({status:409,body:{state:'uncertain',reconcileRequired:true}});
  expect(await f.app.locals.executeRemote(call,trusted)).toMatchObject({status:409,body:{state:'uncertain'}});
 }
 expect(modeChanges).toBe(1);expect(selections).toBe(1);
});
it('keeps the local host repair body bound ahead of the shared HTTP parser',async()=>{
 let prepared=0,repaired=0;
 const f=await fixture(()=>({hostCapabilities:{report:async()=>({capabilities:[]} as any),prepare:async()=>{prepared++;return setup;},repairCodexConnection:async()=>{repaired++;}}}));
 for(const path of ['/api/host/recheck','/api/host/codex-connection']){
  expect((await f.http('POST',path,{unexpected:'x'.repeat(2000)})).status).toBe(413);
  expect((await f.http('POST',path,{unexpected:true})).status).toBe(400);
  expect((await f.http('POST',path,{})).status).toBe(200);
 }
 expect(prepared).toBe(1);expect(repaired).toBe(1);
});
