import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {createReceiptResultReader} from '../src/server/remote/receipt-results';
import {RemoteReceipts} from '../src/server/remote/receipts';
import {workspaceDirectoryPage} from '../src/server/workspace-display';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import type {CodexAdapter} from '../src/server/adapters/codex';
const cleanup:Array<()=>unknown|Promise<unknown>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'project-order-')),file=join(root,'workspace.sqlite'),store=new WorkspaceStore(file);
 cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const projects=['同名','同名','第三个'].map((name,i)=>store.importProject(`test:${i}`,name,[`/project-${i}`]));
 const [a,b,c]=projects.map(p=>p.id);
 const input=(projectIds:string[])=>({projectIds,revision:store.directory().projectOrderRevision!});
 return {root,file,store,projects,a,b,c,input};
}
it('persists a manually ordered same-name catalog across restart without changing project data',()=>{
 const f=fixture(),before=f.store.directory().projects;
 expect(f.store.directory().projectOrderRevision).toMatch(/^[a-f0-9]{64}$/);
 const result=f.store.reorderProjects(f.input([f.c,f.a,f.b]));
 expect(result.projectIds).toEqual([f.c,f.a,f.b]);
 expect(f.store.directory().projects).toEqual([before[2],before[0],before[1]]);
 f.store.close();const reopened=new WorkspaceStore(f.file);cleanup.unshift(()=>reopened.close());
 expect(reopened.directory().projects.map(p=>p.id)).toEqual([f.c,f.a,f.b]);
});
it('appends new projects and restores removed projects at their saved relative position',()=>{
 const f=fixture();f.store.reorderProjects(f.input([f.c,f.a,f.b]));
 f.store.removeProject(f.a);const extra=f.store.importProject('new','新增',['/new']);
 expect(f.store.directory().projects.map(p=>p.id)).toEqual([f.c,f.b,extra.id]);
 f.store.reorderProjects(f.input([extra.id,f.b,f.c]));f.store.restoreProject(f.a);
 expect(f.store.directory().projects.map(p=>p.id)).toEqual([extra.id,f.a,f.b,f.c]);
});
it('rejects stale or incomplete ordering without partially changing the catalog',()=>{
 const f=fixture(),stale=f.input([f.a,f.c,f.b]);
 f.store.reorderProjects(f.input([f.c,f.b,f.a]));
 expect(()=>f.store.reorderProjects(stale)).toThrow(/排序.*变化/);
 for(const ids of [[f.c,f.b],[f.c,f.b,f.b],[f.c,f.b,randomUUID()]])expect(()=>f.store.reorderProjects(f.input(ids))).toThrow();
 expect(f.store.directory().projects.map(p=>p.id)).toEqual([f.c,f.b,f.a]);
 const next=f.input([f.a,f.b,f.c]);f.store.importProject('new','新增',['/new']);
 expect(()=>f.store.reorderProjects(next)).toThrow(/排序.*变化/);
});
it('retains ordering when native binding merges a saved project identity',()=>{
 const f=fixture(),own=f.store.createProjectDraft('own','独立',['/own']);f.store.publishProject(own.id);
 const imported=f.store.importProject('codex:native','独立',['/own'],'native');
 f.store.reorderProjects(f.input([f.c,imported.id,f.a,own.id,f.b]));f.store.bindProject(own.id,'native');
 expect(f.store.directory().projects.map(p=>p.id)).toEqual([f.c,own.id,f.a,f.b]);
 expect(f.store.directory().projects).toHaveLength(4);
});
it('recovers a cloud sorting receipt without replay and enforces the direct authorization boundary',async()=>{
 const f=fixture(),service=new AppWorkspaceService({store:f.store,read:async()=>{throw Error('offline');}});
 const receipts=new RemoteReceipts(join(f.root,'receipts.sqlite'),{resultReader:createReceiptResultReader({workspace:f.store,dataDir:f.root,projectRoot:f.root})});cleanup.unshift(()=>receipts.close());
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:f.store,service,read:async()=>{throw Error('offline');}}),receipts);
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.test',preview:false};
 const ctx={accessMode:'public' as const,csrfToken:'fixture',signal:new AbortController().signal,principal,assertAuthorized(){}};
 const matched=matchRemoteCall('POST','/api/workspace/projects/reorder',f.input([f.c,f.a,f.b]));expect(matched).not.toBeNull();
 const call={...matched!,requestId:randomUUID()};
 const first=await execute(call,ctx);expect(first.status).toBe(200);expect(await receipts.lookup(principal,call.requestId)).toEqual(first);
 expect(await execute(call,ctx)).toEqual(first);
 const denied=await execute({...matchRemoteCall('POST','/api/workspace/projects/reorder',f.input([f.a,f.b,f.c]))!,requestId:randomUUID()},{...ctx,assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}});
 expect(denied.status).toBe(403);expect(f.store.directory().projects.map(p=>p.id)).toEqual([f.c,f.a,f.b]);
 const page=workspaceDirectoryPage(f.store.directory(),{pages:'true'});expect(page.projectOrderRevision).toBe(f.store.directory().projectOrderRevision);
});
it('requires HTTP CSRF and rejects malformed ordering before writing',async()=>{
 const f=fixture(),store=new Store(join(f.root,'state.sqlite'));
 const app=createApp({store,workspace:f.store,adapter:{read:async()=>{throw Error('offline');}} as unknown as CodexAdapter,projectRoot:f.root,dataDir:f.root,credentialConfigured:false,token:'fixture-token',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 cleanup.unshift(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();store.close();});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const post=(body:unknown,auth=true)=>fetch(base+'/api/workspace/projects/reorder',{method:'POST',headers:{'Content-Type':'application/json',...(auth?{'X-Butler-Token':'fixture-token'}:{})},body:JSON.stringify(body)});
 expect((await post(f.input([f.c,f.b,f.a]),false)).status).toBe(403);
 expect((await post({...f.input([f.c,f.b,f.a]),projectIds:[f.c,f.c,f.a]})).status).toBe(400);
 expect((await post(f.input([f.c,f.b,f.a]))).status).toBe(200);
 expect((await (await fetch(base+'/api/workspace/directory')).json()).projects.map((p:{id:string})=>p.id)).toEqual([f.c,f.b,f.a]);
});
