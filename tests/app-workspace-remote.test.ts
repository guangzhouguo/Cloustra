import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall,remoteContract,classifyRemoteRoute} from '../src/shared/remote/registry';
import {projectReceiptReference,resolveStaticReceipt} from '../src/server/remote/receipt-results';
import {RemoteReceipts} from '../src/server/remote/receipts';
import type {RemoteContext} from '../src/server/remote/types';
const cleanup:Array<()=>void>=[];afterEach(()=>cleanup.splice(0).forEach(fn=>fn()));
const context:RemoteContext={accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
function fixture(){const root=mkdtempSync(join(tmpdir(),'app-remote-')),store=new WorkspaceStore(join(root,'workspace.sqlite'));const service=new AppWorkspaceService({store,read:async()=>{throw Error('offline');}});cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});return {root,store,service,execute:createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:store,service,read:async()=>{throw Error('offline');}}))};}
it('registers each App business operation with typed validation and preserves the local-only boundary',async()=>{
 const f=fixture(),id=randomUUID();
 for(const [method,path,body] of [['GET','/directory'],['POST','/projects',{requestId:id,name:'App',path:f.root,createDirectory:false}],['POST','/sessions',{requestId:id,projectId:id,title:'App',agent:'codex'}],['POST',`/sessions/${id}/connect`,{}],['GET',`/sessions/${id}`],['GET',`/sessions/${id}/sync`],['GET',`/sessions/${id}/history?before=older`]] as const){
  const call=matchRemoteCall(method,'/api/workspace'+path,body);expect(call,path).not.toBeNull();expect(classifyRemoteRoute(method,('/api/workspace'+path).split('?')[0])).toBe('business');
  if(method==='POST')expect(remoteContract(call!.operation)?.receiptOwner).toBe('ledger');
 }
 expect(matchRemoteCall('GET','/api/workspace/directory?unknown=1')).toBeNull();
 expect(matchRemoteCall('POST','/api/workspace/projects',{requestId:id,name:'x',path:f.root,createDirectory:false,accessMode:'local'})).toBeNull();
 expect(matchRemoteCall('POST','/api/workspace/sessions/'+id+'/delete',{})).toBeNull();
 expect(classifyRemoteRoute('POST','/api/public/admin/revoke')).toBe('local-only');
});
it('creates the same durable App records through registered handlers while the adapter is unavailable',async()=>{
 const f=fixture();const post=async(path:string,body:unknown)=>{const call=matchRemoteCall('POST','/api/workspace'+path,body);expect(call).not.toBeNull();return f.execute(call!,context);};
 const p=await post('/projects',{requestId:randomUUID(),name:'论文',path:f.root,createDirectory:false});expect(p.status).toBe(200);const project=(p as any).body;
 const body={requestId:randomUUID(),projectId:project.id,title:'讨论',agent:'codex'};
 const first=await post('/sessions',body),again=await post('/sessions',body);expect(first).toEqual(again);expect((first as any).body).toMatchObject({connected:false,session:{projectId:project.id,nativeThreadId:null}});
 const call=matchRemoteCall('GET','/api/workspace/directory')!;const result=await f.execute(call,context);expect((result as any).body.sessions.map((s:any)=>s.id)).toEqual([(first as any).body.session.id]);
});
it('keeps a large durable directory under the wire cap with complete revision-checked pages',async()=>{
 const f=fixture(),project=f.store.createProjectDraft(randomUUID(),'项目',['/synthetic']);f.store.publishProject(project.id);
 for(let i=0;i<1500;i++){const s=f.store.createSessionDraft(randomUUID(),project.id,'文'.repeat(1800)+i,'/synthetic');f.store.publishSession(s.id);}
 const expected=(await f.service.list()).sessions.map(s=>s.id),seen:string[]=[];let cursor:string|undefined,firstCursor='';
 do{const call=matchRemoteCall('GET','/api/workspace/directory?pages=true'+(cursor?'&cursor='+cursor:''));expect(call).not.toBeNull();const result=await f.execute(call!,context) as any;expect(result.status).toBe(200);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8*1024*1024);seen.push(...result.body.sessions.map((s:any)=>s.id));cursor=result.body.page.nextCursor;firstCursor ||= cursor??'';}while(cursor);
 expect(seen).toEqual(expected);expect(new Set(seen).size).toBe(1500);
 const s=f.store.createSessionDraft(randomUUID(),project.id,'new','/synthetic');f.store.publishSession(s.id);
 const replay=await f.execute(matchRemoteCall('GET','/api/workspace/directory?pages=true&cursor='+firstCursor)!,context) as any;
 expect(replay.status).toBe(200);expect(replay.body.sessions.map((row:{id:string})=>row.id)).toEqual(expected.slice(99,199));
 expect(replay.body.page.totalSessions).toBe(1500);
},20000); // Exercises 1,500 durable writes and paging correctness, not a five-second benchmark.

it('recovers creation results with metadata-only receipts and never replays an uncertain mutation',async()=>{
 const f=fixture(),principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.test',preview:false};
 const {createReceiptResultReader}=await import('../src/server/remote/receipt-results');
 const receipts=new RemoteReceipts(join(f.root,'receipts.sqlite'),{resultReader:createReceiptResultReader({workspace:f.store,dataDir:f.root,projectRoot:f.root})});cleanup.unshift(()=>receipts.close());
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:f.store,service:f.service,read:async()=>{throw Error('offline');}}),receipts),ctx={...context,accessMode:'public' as const,principal};
 const call={...matchRemoteCall('POST','/api/workspace/projects',{requestId:randomUUID(),name:'private name',path:f.root,createDirectory:false})!,requestId:randomUUID()};
 const first=await execute(call,ctx);expect(first.status).toBe(200);expect(await receipts.lookup(principal,call.requestId)).toEqual(first);
 expect(await execute(call,ctx)).toEqual(first);expect(f.store.directory().projects).toHaveLength(1);
 const project=(first as any).body;
 const session={...matchRemoteCall('POST','/api/workspace/sessions',{requestId:randomUUID(),projectId:project.id,title:'private title',agent:'codex'})!,requestId:randomUUID()};
 const result=await execute(session,ctx);expect(result.status).toBe(200);expect(await receipts.lookup(principal,session.requestId)).toEqual(result);
 let calls=0;const uncertain=createRemoteDispatcher({'workspace.connect':async()=>{calls++;throw Error('lost after native admission');}},receipts);
 const connect={...matchRemoteCall('POST',`/api/workspace/sessions/${(result as any).body.session.id}/connect`,{})!,requestId:randomUUID()};
 expect((await uncertain(connect,ctx)).status).toBe(409);expect((await uncertain(connect,ctx)).status).toBe(409);expect(calls).toBe(1);
 expect((await receipts.lookup({...principal,sessionId:randomUUID()},call.requestId)).status).toBe(404);
 f.store.bindSession((result as any).body.session.id,randomUUID());
 expect(await receipts.lookup(principal,session.requestId)).toMatchObject({status:409,body:{reconcileRequired:true}});
 expect((await receipts.lookup(principal,session.requestId) as any).body.session).toBeUndefined();
});
it('offers a revision-bound full catalog record when one imported project exceeds a wire response',async()=>{
 const f=fixture(),roots=Array.from({length:3000},(_,i)=>'/synthetic/'+i+'文'.repeat(1200));const p=f.store.importProject('large','项目',roots,'native-project');
 const call=matchRemoteCall('GET','/api/workspace/directory?pages=true')!,result=await f.execute(call,context) as any;
 expect(result.status).toBe(200);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(4*1024*1024);
 const shown=result.body.projects[0];expect(shown.recordUrl).toContain(`/api/workspace/projects/${p.id}/record`);
 const source=await f.execute(matchRemoteCall('GET',shown.recordUrl)!,context) as any;expect(source.kind).toBe('file');expect(JSON.parse(Buffer.from(source.file.bytes).toString()).roots).toEqual(roots);
 f.store.importProject('large','changed',roots,'native-project');expect((await f.execute(matchRemoteCall('GET',shown.recordUrl)!,context)).status).toBe(409);
});
it('authorizes remove/restore on both transports, recovers a lost result without replay, and keeps system groups protected',async()=>{
 const f=fixture(),p=await f.service.createProject({requestId:randomUUID(),name:'synthetic',path:f.root,createDirectory:false});
 const session=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'保留会话',agent:'codex'});
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.test',preview:false};
 const {createReceiptResultReader}=await import('../src/server/remote/receipt-results');
 const receipts=new RemoteReceipts(join(f.root,'remove-receipts.sqlite'),{resultReader:createReceiptResultReader({workspace:f.store,dataDir:f.root,projectRoot:f.root})});cleanup.unshift(()=>receipts.close());
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:f.store,service:f.service,read:async()=>{throw Error('offline');}}),receipts),ctx={...context,accessMode:'public' as const,principal};
 const call=matchRemoteCall('POST',`/api/workspace/projects/${p.id}/remove`,{});expect(call).not.toBeNull();
 expect(remoteContract(call!.operation)?.receiptOwner).toBe('ledger');
 const remove={...call!,requestId:randomUUID()};
 const denied=await execute(remove,{...ctx,assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}});expect(denied.status).toBe(403);expect(f.store.directory().projects[0].id).toBe(p.id);
 const result=await execute(remove,ctx);expect(result).toEqual({kind:'json',status:200,body:{projectId:p.id,removed:true,preservedSessions:1}});
 expect(await receipts.lookup(principal,remove.requestId)).toEqual(result);expect(await execute(remove,ctx)).toEqual(result);
 const list=await f.execute(matchRemoteCall('GET','/api/workspace/directory?pages=true')!,context) as any;
 expect(list.body.capabilities.projectRemoval).toBe(true);expect(list.body.sessions[0]).toMatchObject({id:session.session.id,projectId:list.body.projects[0].id});
 const system=matchRemoteCall('POST',`/api/workspace/projects/${list.body.projects[0].id}/remove`,{})!;expect((await f.execute(system,context)).status).toBe(409);
 const restore={...matchRemoteCall('POST',`/api/workspace/projects/${p.id}/restore`,{})!,requestId:randomUUID()};
 expect(await execute(restore,ctx)).toMatchObject({status:200,body:{projectId:p.id,removed:false,preservedSessions:1}});
 expect(await receipts.lookup(principal,remove.requestId)).toEqual(result); // Original result survives an undo.
 expect(f.store.directory().projects[0].id).toBe(p.id);
});

it('replays the original room request ID alongside the merged ID on a recovered undo',()=>{
 const requestedProjectId=randomUUID(),projectId=randomUUID();
 const call=matchRemoteCall('POST','/api/workspace/projects/'+requestedProjectId+'/restore',{})!;
 for(const body of [{projectId:requestedProjectId,removed:false,preservedSessions:1},{projectId,requestedProjectId,removed:false,preservedSessions:1}]){
  const result=projectReceiptReference(call,{kind:'json',status:200,body});
  expect(resolveStaticReceipt(result.locator)).toEqual({resolved:true,body});
 }
});
