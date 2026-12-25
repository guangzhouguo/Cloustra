import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
import {createRoomCoordinatorHandlers} from '../src/server/room-coordinator/routes';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import type {RoomExecutor} from '../src/server/room-coordinator/native-executor';
import type {RemoteContext} from '../src/server/remote/types';
const cleanup:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'room-routes-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));const store=new WorkspaceStore(join(dir,'workspace.sqlite'));cleanup.push(()=>store.close());const project=store.createProjectDraft(randomUUID(),'room',['/test']);store.publishProject(project.id);
 const nativeRead=vi.fn(async()=>{throw Error('must not read native');});const app=new AppWorkspaceService({store,read:nativeRead});
 const rooms=new RoomCoordinatorService({workspace:store,dataDir:join(dir,'rooms'),executor:{} as RoomExecutor,autoStart:false,router:{snapshot:()=>({model:'deepseek-flash',revision:'one'}),run:async()=>({decision:{action:'reply',text:'你好'},model:'deepseek-flash',connectionRevision:'one',usage:{inputTokens:1,outputTokens:1}})}});cleanup.push(()=>rooms.close());app.registerManaged('deepseek',rooms);
 const dispatch=createRemoteDispatcher({...createAgentWorkspaceHandlers({service:app,workspace:store,read:nativeRead}),...createRoomCoordinatorHandlers(rooms)});
 const context:RemoteContext={accessMode:'public',signal:new AbortController().signal,csrfToken:'fixture',assertAuthorized(){}};
 const call=(operation:string,id:string,body?:unknown,c=context)=>dispatch({operation,params:{id},query:{},...(body===undefined?{}:{body})},c);
 return {app,rooms,store,project,call,context,nativeRead};
}
it('creates one main through the shared remote contract and reads it through the workspace driver',async()=>{const f=fixture();const a=await f.call('workspace.roomMain',f.project.id,{}),b=await f.call('workspace.roomMain',f.project.id,{});expect(a).toEqual(b);const main=(a as any).body;expect(main.agent).toBe('deepseek');expect(main.nativeThreadId).toBeNull();expect((await f.app.list()).capabilities?.roomCoordinator).toBe(true);const result=await f.call('workspace.session',main.id);expect((result as any).body.session.provider).toBe('deepseek');expect(f.nativeRead).not.toHaveBeenCalled();});
it('syncs one original message across remote retries when a router attempts to answer directly',async()=>{const f=fixture(),main=f.rooms.ensure(f.project.id),body={requestId:randomUUID(),text:'你好'};expect((await f.call('workspace.roomMessage',main.id,body)).status).toBe(202);expect((await f.call('workspace.roomMessage',main.id,body)).status).toBe(202);await f.rooms.tick();expect(f.rooms.read(main.id).items.map(i=>[i.role,i.text])).toEqual([['user',body.text]]);expect(f.rooms.view(main.id).failedRequests).toBe(1);const sync=await f.app.sync(main.id,100);expect(sync.type==='snapshot'&&sync.detail.session.id).toBe(main.id);expect(f.nativeRead).not.toHaveBeenCalled();});
it('rejects revoked, aborted and wrong-room requests without writes',async()=>{const f=fixture(),main=f.rooms.ensure(f.project.id),body={requestId:randomUUID(),text:'不要保存'};const revoked={...f.context,assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}};expect((await f.call('workspace.roomMessage',main.id,body,revoked)).status).toBe(403);expect((await f.call('workspace.roomMessage',randomUUID(),body)).status).toBe(404);const aborted={...f.context,signal:AbortSignal.abort()};expect((await f.call('workspace.roomMessage',main.id,body,aborted)).status).not.toBe(202);expect(f.rooms.read(main.id).items).toHaveLength(0);});
it('retains native identity and refuses rebinding a managed main to Codex',async()=>{const f=fixture(),main=f.rooms.ensure(f.project.id);const connected=await f.app.connect(main.id);expect(connected.session.nativeThreadId).toBeNull();expect(connected.session.agent).toBe('deepseek');expect(f.nativeRead).not.toHaveBeenCalled();});
