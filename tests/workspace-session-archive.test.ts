import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it,vi} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {createApp,type AppOptions} from '../src/server/app';
import type {CodexServerService} from '../src/server/agent-workbench/service';
import {Store} from '../src/server/store';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {createPairedRoomPolicy} from '../src/server/paired-room-policy';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {applyWorkspaceDirectoryUpdate} from '../src/shared/workspace-directory-live';
import {EMPTY_SESSION_USAGE,type SessionDetail} from '../src/shared/types';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function fixture(worker=false){
 const root=mkdtempSync(join(tmpdir(),'session-archive-')),file=join(root,'workspace.sqlite');
 const store=new WorkspaceStore(file,{captureInWorker:worker});
 cleanup.push(async()=>{await store.close();rmSync(root,{recursive:true,force:true});});
 const id=randomUUID(),observedAt='2026-11-22T02:00:00Z';
 const detail:SessionDetail={
  session:{id,provider:'codex',title:'Study',cwd:root,model:null,updatedAt:observedAt,archived:false,state:'idle',
   stateSource:'persisted',capabilities:{read:true,send:true,interrupt:true}},
  latestTurn:{id:'turn-1',status:'completed',ordinal:1},
  items:[{id:'reply',kind:'agentMessage',role:'assistant',text:'Previous reply',timestamp:null}],
  observedAt,coverage:'complete',coverageNote:'',totalItems:1,usage:EMPTY_SESSION_USAGE,
 };
 return {store,file,root,detail,read:async()=>structuredClone(detail)};
}

it('keeps a local archive across sidebar and worker refreshes, restart and native archive changes',async()=>{
 const {store,file,root,detail,read}=fixture(true),threadId=detail.session.id;
 const first=store.importProject('first','First',[root]),second=store.importProject('second','Second',[root]);
 const {id}=store.importSession(detail.session,first.id);
 store.linkCodexSession(randomUUID(),second.id,'Linked',threadId);
 const changed=vi.fn(),service=new AppWorkspaceService({store,read,onSessionChanged:changed});
 const before=await service.list('live');
 expect(before.capabilities?.sessionArchive).toBe(true);
 const saved=await service.archiveSession(id,{archived:true});
 expect(saved).toMatchObject({id,archived:true,projectId:first.id,nativeThreadId:threadId,updatedAt:detail.observedAt});
 expect(saved.sourceArchived).toBeUndefined();
 expect(await service.archiveSession(id,{archived:true})).toEqual(saved);
 expect(changed.mock.calls).toEqual([[threadId]]);
 const update=await service.readDirectoryUpdate(before.liveCursor!);
 expect(applyWorkspaceDirectoryUpdate(before,update)?.sessions[0].archived).toBe(true);
 await expect(service.connect(id)).rejects.toMatchObject({status:409});
 await expect(service.read(id)).resolves.toMatchObject({session:{archived:true,capabilities:{send:false,interrupt:false}},items:detail.items});
 await store.captureKnownAsync(detail);
 store.refreshSidebar({
  sections:[{id:'recent',name:'Recent',kind:'threads',threads:[detail.session],projects:[]}],
  preferences:{grouping:'list',chatSort:'updated_at',projectSort:'manual',pinnedSort:'manual'},
  total:1,loaded:1,partial:false,observedAt:detail.observedAt,source:'codex-local-state',note:'',
 });
 expect(store.isNativeSessionArchived(threadId)).toBe(true);
 expect(store.savedSnapshot(threadId)?.session.archived).toBe(false);
 expect(store.getSession(id)?.archived).toBe(true);
 await store.close();
 const reopened=new WorkspaceStore(file),offline=new AppWorkspaceService({store:reopened,read:async()=>{throw Error('offline');}});
 cleanup.push(async()=>{await reopened.close();});
 expect((await offline.read(id)).session.archived).toBe(true);
 reopened.importSession({...detail.session,archived:true});
 expect(reopened.getSession(id)?.sourceArchived).toBe(true);
 await expect(offline.archiveSession(id,{archived:false})).rejects.toMatchObject({status:409});
 reopened.importSession(detail.session);
 expect(reopened.getSession(id)?.archived).toBe(true);
 const restored=await offline.archiveSession(id,{archived:false});
 expect(restored).toMatchObject({id,archived:false,projectId:first.id,nativeThreadId:threadId,linkedProjectIds:[second.id]});
 expect(reopened.savedMessages(threadId)).toEqual(detail.items);
 expect(reopened.isNativeSessionArchived(threadId)).toBe(false);
});

it('rejects active turns, queued messages, revoked authorization and hidden or protected rows',async()=>{
 const {store,detail,read,root}=fixture();
 const {id,projectId}=store.importSession(detail.session);
 const latest={...detail,latestTurn:{id:'turn-2',status:'inProgress' as const,ordinal:2}};
 let pending=true,active=true;
 const service=new AppWorkspaceService({store,read,nativePending:()=>pending,readNativeForArchive:async()=>active?latest:detail});
 const archive=(check?:()=>void)=>service.archiveSession(id,{archived:true},check);
 await expect(archive()).rejects.toMatchObject({status:409});
 active=false;
 await expect(archive()).rejects.toMatchObject({status:409});
 pending=false;
 let checks=0;
 await expect(archive(()=>{if(++checks>1)throw Object.assign(Error('revoked'),{status:403});})).rejects.toMatchObject({status:403});
 expect(store.getSession(id)?.archived).toBe(false);
 const draft=store.createSessionDraft(randomUUID(),projectId,'Unpublished',root);
 await expect(service.archiveSession(draft.id,{archived:true})).rejects.toMatchObject({status:409});
 const main=store.ensureRoomMain(projectId);
 await expect(service.archiveSession(main.id,{archived:true})).rejects.toMatchObject({status:409});
 expect((await archive()).archived).toBe(true);
});

it('migrates existing native archives without claiming ownership of the source flag',async()=>{
 const {file,store,detail}=fixture();
 const {id}=store.importSession({...detail.session,archived:true});
 await store.close();
 const previous=new DatabaseSync(file);
 try{previous.exec('ALTER TABLE sessions DROP COLUMN workspaceArchived');}finally{previous.close();}
 const migrated=new WorkspaceStore(file);
 cleanup.push(async()=>{await migrated.close();});
 expect(migrated.getSession(id)).toMatchObject({archived:true,sourceArchived:true});
 expect(migrated.isNativeSessionArchived(detail.session.id)).toBe(false);
 migrated.importSession(detail.session);
 expect(migrated.getSession(id)?.archived).toBe(false);
});

it('does not archive a managed session while the original send is pending',async()=>{
 const {store,read,root}=fixture(),project=store.importProject('first','First',[root]);
 const {id}=store.createSessionDraft(randomUUID(),project.id,'Chat',root,undefined,undefined,{agent:'zcode'});
 store.publishSession(id);
 const service=new AppWorkspaceService({store,read});
 cleanup.push(async()=>service.closeDeliveries());
 let finish!:(success:boolean)=>void;
 const finished=new Promise<boolean>(resolve=>{finish=resolve;});
 service.registerManaged('zcode',{read,history:()=>{throw Error('unused');},sendMessage:async()=>({finished})});
 const receipt=await service.sendManaged('zcode',id,{text:'Request'});
 expect(receipt.status).toBe('accepted');
 await expect(service.archiveSession(id,{archived:true})).rejects.toMatchObject({status:409});
 finish(true);
 await finished;
 expect((await service.archiveSession(id,{archived:true})).archived).toBe(true);
});

it.each(['zcode','antigravity'] as const)('preserves read-only %s history and the original execution binding on restore',async agent=>{
 const {store,read,detail,root}=fixture(),project=store.importProject('first','First',[root]);
 const source=agent==='zcode'?'sess_'+randomUUID():randomUUID();
 const {id}=store.createSessionDraft(randomUUID(),project.id,'Chat',root,undefined,undefined,{agent,sessionId:source});
 store.publishSession(id);
 const observe=vi.fn(),send=vi.fn(async()=>{}),history=vi.fn(()=>({items:detail.items,totalItems:1,coverage:'visible',coverageNote:''}));
 const service=new AppWorkspaceService({store,read,[agent]:{create:vi.fn(),history,observe,send,list:()=>[{id:source,title:'Chat'}],available:()=>true}});
 cleanup.push(async()=>service.closeDeliveries());
 await service.archiveSession(id,{archived:true});
 expect(await service.read(id)).toMatchObject({session:{archived:true,capabilities:{read:true,send:false,interrupt:false}},items:detail.items});
 expect(history).toHaveBeenCalledWith(source,root,100,id);
 expect(observe).not.toHaveBeenCalled();
 await expect(service.sendManaged(agent,id,{text:'No send'})).rejects.toMatchObject({status:409});
 expect(send).not.toHaveBeenCalled();
 await service.archiveSession(id,{archived:false});
 expect(store.desktopBinding(id,agent).id).toBe(source);
 expect((await service.read(id)).session.capabilities.send).toBe(true);
});

it('keeps Codex Server state read-only in the projected catalog and detail even when its own summary is writable',async()=>{
 const {store,read,detail,root}=fixture(),project=store.importProject('first','First',[root]);
 const {id}=store.createSessionDraft(randomUUID(),project.id,'Chat',root);
 store.bindServerSession(id);store.publishSession(id);
 const summary={...detail.session,id,state:'sending',stateSource:'codex-server'};
 const codexServer={hasSession:()=>true,catalogSession:()=>({summary,pendingInteractionCount:0}),fileDetail:()=>({...detail,session:summary})} as unknown as CodexServerService;
 const service=new AppWorkspaceService({store,read,codexServer});
 await expect(service.archiveSession(id,{archived:true})).rejects.toMatchObject({status:409});
 summary.state='completed';
 await service.archiveSession(id,{archived:true});
 expect(store.archivedServerSessionIds()).toEqual(new Set([id]));
 expect((await service.list()).sessions[0]).toMatchObject({archived:true,summary:{archived:true,capabilities:{send:false}}});
 expect((await service.read(id)).session.capabilities.interrupt).toBe(false);
 await service.archiveSession(id,{archived:false});
 expect((await service.read(id)).session.capabilities.send).toBe(true);
});

it('uses the same validated operation for HTTP and direct, with CSRF and restricted-room checks',async()=>{
 const {store:workspace,detail,root,read}=fixture();
 const {id,projectId}=workspace.importSession(detail.session),store=new Store(join(root,'state.sqlite'));
 const adapter={read,readNotificationState:read} as unknown as AppOptions['adapter'];
 const app=createApp({workspace,store,adapter,dataDir:root,projectRoot:root,credentialConfigured:false,token:'fixture',
  runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await app.locals.closeRoomCoordinator();await app.locals.closeUploadTransfers();store.close();});
 const path='/api/workspace/sessions/'+id+'/archive',body={archived:true};
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const post=(value:unknown,token='fixture')=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify(value)});
 const context={accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 expect(isAllowedPublicRequest('POST',path)).toBe(true);
 expect(()=>createPairedRoomPolicy({roomIds:[projectId],sessions:workspace.directory().sessions}).authorize({method:'POST',path,body})).toThrow();
 expect((await post(body,'invalid')).status).toBe(403);
 expect((await post({archived:'false'})).status).toBe(400);
 expect(matchRemoteCall('POST',path,{...body,projectId})).toBeNull();
 expect((await post(body)).status).toBe(200);
 const native=await (await fetch(base+'/api/workspace/sessions/'+id)).json();
 expect(native.session).toMatchObject({archived:true,capabilities:{send:false,interrupt:false}});
 const restored=await app.locals.executeRemote(matchRemoteCall('POST',path,{archived:false}),context);
 expect(restored).toMatchObject({kind:'json',status:200,body:{id,archived:false}});
 expect(workspace.getSession(id)?.archived).toBe(false);
});
