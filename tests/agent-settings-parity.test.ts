import {afterEach,expect,it,vi} from 'vitest';
import {request as httpRequest} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {PublicAccess,PUBLIC_SESSION_COOKIE} from '../src/server/public-access.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {matchRemoteCall} from '../src/shared/remote/registry.js';
import type {RemoteCall} from '../src/shared/remote/contracts.js';
import type {RemoteContext} from '../src/server/remote/types.js';
import type {SessionDetail} from '../src/shared/types.js';
import type {CodexSidebar} from '../src/shared/codex-sidebar.js';
import {SessionAttentionStore} from '../src/client/session-attention.js';
const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const path=`/api/workspace/codex/sessions/${id}/settings`;
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanup.splice(0))await close();});
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'agent-parity-')),computerId=randomUUID(),origin='https://fixture.example';
 writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath:`/computers/${computerId}`,secret:'a'.repeat(43)}),{mode:0o600});
 const store=new Store(join(root,'state.sqlite')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const access=new PublicAccess({dataDir:root,origin,basePath:`/computers/${computerId}`});
 const source:SessionDetail={session:{id,provider:'codex',title:'private-title-marker',cwd:root,model:null,updatedAt:'2026-10-17T12:00:00Z',archived:false,state:'idle',stateSource:'fixture',capabilities:{read:true,send:false,interrupt:false}},items:[{id:'item',turnId:'turn',role:'assistant',kind:'agentMessage',text:'private-history-marker',timestamp:null}],totalItems:1,coverage:'complete',coverageNote:'',observedAt:'2026-10-17T12:00:00Z',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}};
 class Adapter extends CodexAdapter {
  override available(){return true;}
  override async read(){return structuredClone(source);}
  override async readHistoryPage(){return {threadId:id,items:[{...source.items[0],id:'older'}],nextCursor:null,hasMore:false,observedAt:source.observedAt};}
 }
 const adapter=new Adapter({codexHome:join(root,'empty')}),changed=vi.fn();
 const sidebar:CodexSidebar={sections:[{id:'projects',name:'Projects',kind:'projects',projects:[{id:'native-project',name:'Project',rootPaths:[root],threads:[source.session],count:1,source:'codex-project'}],threads:[]}],preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'updated_at'},total:1,loaded:1,partial:false,observedAt:source.observedAt,source:'codex-local-state',note:''};
 workspace.importSidebar(sidebar); // Explicit fixture selection; reads must not enroll native tasks.
 const app=createApp({store,workspace,adapter,publicAccess:access,codexSidebar:{read:async()=>structuredClone(sidebar)},onChange:changed,projectRoot:root,dataDir:root,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cleanup.push(async()=>{await app.locals.directManager.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));workspace.close();store.close();rmSync(root,{recursive:true,force:true});});
 const paired=access.pair(access.createInvite().token,'fixture'),second=access.pair(access.createInvite().token,'fixture-other');
 const principal={computerId,sessionId:paired.session.id,origin,preview:false};
 const context:RemoteContext={accessMode:'public',principal,csrfToken:paired.session.csrfToken,signal:new AbortController().signal,assertAuthorized(){if(!access.getActiveSession(principal.sessionId))throw Object.assign(Error('revoked'),{status:403});}};
 async function http(method:string,destination:string,body?:unknown,requestId?:string,options:{csrf?:string;pair?:typeof paired}={}){
  const pairing=options.pair??paired;
  return new Promise<{kind:'json';status:number;body:any}>((resolve,reject)=>{
   const request=httpRequest(`http://127.0.0.1:${(server.address() as {port:number}).port}${destination}`,{method,headers:{Host:'fixture.example',Origin:origin,Cookie:`${PUBLIC_SESSION_COOKIE}=${pairing.token}`,'Content-Type':'application/json','X-Butler-Token':options.csrf??pairing.session.csrfToken,...(requestId?{'X-Butler-Request-Id':requestId}:{})}},response=>{let text='';response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve({kind:'json',status:response.statusCode!,body:JSON.parse(text||'null')}));});request.on('error',reject);request.end(body===undefined?undefined:JSON.stringify(body));
  });
 }
 const direct=(method:string,destination:string,body?:unknown,requestId?:string)=>app.locals.executeRemote({...matchRemoteCall(method,destination,body),...(requestId?{requestId}:{})},context);
 return {root,workspace,source,adapter,app,http,direct,context,principal,access,paired,second,changed};
}
it.each(['http','direct'] as const)('preserves directory task indicators when %s settings refreshes interleave with conversation reads',async transport=>{
 const f=await fixture(),attention=new SessionAttentionStore();
 const current=()=>f.workspace.directory().sessions.find(session=>session.nativeThreadId===id)!.summary!;
 const request=transport==='http'?f.http:f.direct;
 f.source.session.state='inProgress';
 f.source.latestTurn={id:'active-turn',status:'inProgress',ordinal:7};
 f.workspace.capture(f.source);
 attention.observe([current()],f.source.observedAt);
 expect(attention.indicator(current())).toBe('running');
 // Real adapters put the turn on SessionDetail, not detail.session. Reading
 // settings must not erase a previously captured conversation's lifecycle.
 for(let i=0;i<2;i++){
  const read=await request('GET',path);expect(read.status).toBe(200);
  expect(current().latestTurn).toEqual({id:'active-turn',status:'inProgress',ordinal:7});
  expect(attention.indicator(current())).toBe('running');
  const saved=await request('POST',path,{revision:read.body.revision,collaboration:i?'execute_reply':'execute_wait_reply'},randomUUID());
  expect(saved.status).toBe(200);expect(attention.indicator(current())).toBe('running');
 }
 f.source.session.state='completed';
 f.source.latestTurn={id:'active-turn',status:'completed',ordinal:7,completedAt:'2026-10-17T12:01:00Z'};
 const completed=await request('GET',path);expect(completed.status).toBe(200);
 expect(current().latestTurn).toEqual({id:'active-turn',status:'completed',ordinal:7,completedAt:'2026-10-17T12:01:00Z'});
 expect(attention.indicator(current())).toBe('unread');
 attention.markViewed({...f.source,session:{...f.source.session,id:current().id}},true);
 expect(attention.indicator(current())).toBeUndefined();
 for(const [index,status] of (['failed','interrupted'] as const).entries()){
  f.source.session.state='inProgress';
  f.source.latestTurn={id:`stopped-${status}`,status:'inProgress',ordinal:8+index};
  f.workspace.capture(f.source);expect(attention.indicator(current())).toBe('running');
  f.source.session.state=status;
  f.source.latestTurn={...f.source.latestTurn,status};
  expect((await request('GET',path)).status).toBe(200);
  expect(current().latestTurn?.status).toBe(status);
  expect(attention.indicator(current())).toBeUndefined();
 }
});
it.each(['http','direct'] as const)('retains legacy summary turns but honors an explicit empty detail turn through %s settings',async transport=>{
 const f=await fixture(),request=transport==='http'?f.http:f.direct;
 f.source.session.latestTurn={id:'legacy-turn',status:'inProgress',ordinal:1};
 expect((await request('GET',path)).status).toBe(200);
 const current=()=>f.workspace.directory().sessions.find(session=>session.nativeThreadId===id)!.summary!;
 expect(current().latestTurn).toEqual({id:'legacy-turn',status:'inProgress',ordinal:1});
 f.source.latestTurn=null;
 expect((await request('GET',path)).status).toBe(200);
 expect(current().latestTurn).toBeNull();
});
it('shares real settings state and all exact-session guards across paired HTTP and direct',async()=>{
 const f=await fixture(),initial=await f.direct('GET',path);expect(initial.status).toBe(200);
 expect(await f.http('GET',path)).toEqual(initial);const before=initial.body;
 const saved=await f.direct('POST',path,{revision:0,collaboration:'execute_reply'},randomUUID());
 expect(saved).toMatchObject({status:200,body:{sessionId:before.sessionId,projectId:before.projectId,revision:1,collaboration:'execute_reply'}});
 expect(await f.http('GET',path)).toEqual(saved);
 const next=await f.http('POST',path,{revision:1,collaboration:'execute_wait_reply'},randomUUID());
 expect(next.status).toBe(200);expect(await f.direct('GET',path)).toEqual(next);
 const guards=[{revision:0,collaboration:'no_execute'},{revision:2,agent:'zcode'}];
 for(const body of guards){const direct=await f.direct('POST',path,body,randomUUID()),http=await f.http('POST',path,body,randomUUID());expect(direct.status).toBe(409);expect(http).toEqual(direct);}
 for(const body of [{revision:-1,agent:'codex'},{revision:2,agent:'codex',approvalPolicy:'never'}]){
  const call:RemoteCall={operation:'codex.updateAgentSettings',params:{id},query:{},body,requestId:randomUUID()};
  expect((await f.app.locals.executeRemote(call,f.context)).status).toBe(400);expect((await f.http('POST',path,body,randomUUID())).status).toBe(400);
 }
 expect((await f.direct('POST',path,{revision:2,agent:'codex'})).status).toBe(400);
 expect((await f.http('POST',path,{revision:2,agent:'codex'},randomUUID(),{csrf:'wrong'})).status).toBe(403);
 for(const identity of [{id:other,provider:'codex' as const},{id,provider:'zcode' as const}]){
  Object.assign(f.source.session,identity);
  const body={revision:2,collaboration:'no_execute'};
  const direct=await f.direct('POST',path,body,randomUUID());expect(direct.status).toBe(409);expect(await f.http('POST',path,body,randomUUID())).toEqual(direct);
  expect((await f.direct('GET',path)).status).toBe(409);expect((await f.http('GET',path)).status).toBe(409);
 }
 Object.assign(f.source.session,{id,provider:'codex',archived:true});
 const body={revision:2,collaboration:'no_execute'},archived=await f.direct('POST',path,body,randomUUID());
 expect(archived.status).toBe(409);expect(await f.http('POST',path,body,randomUUID())).toEqual(archived);
 expect(f.workspace.settings(id)).toMatchObject({revision:2,collaboration:'execute_wait_reply',sessionId:before.sessionId});expect(f.changed).toHaveBeenCalledTimes(2);
});
it('recovers exact unchanged Agent receipts across HTTP/direct with stable ownership and metadata only, then fences later changes',async()=>{
 const f=await fixture(),update=vi.spyOn(f.workspace,'updateSettings');await f.direct('GET',path);
 const requestId=randomUUID(),body={revision:0,collaboration:'execute_reply'};
 const first=await f.direct('POST',path,body,requestId);expect(first.status).toBe(200);
 expect(await f.http('GET',`/api/mutation-receipts/${requestId}`)).toEqual(first);
 expect(await f.http('POST',path,body,requestId)).toEqual(first);expect(update).toHaveBeenCalledTimes(1);
 expect((await f.http('GET',`/api/mutation-receipts/${requestId}`,undefined,undefined,{pair:f.second})).status).toBe(404);
 expect((await f.http('POST',path,{revision:1,collaboration:'no_execute'},requestId)).body.state).toBe('conflict');
 const db=new DatabaseSync(join(f.root,'remote-receipts/mutations.sqlite'));
 try{
  const rows=db.prepare('SELECT * FROM remote_mutation_receipts').all();expect(rows).toHaveLength(1);
  const encoded=JSON.stringify(rows);expect(encoded).not.toContain('private-title-marker');expect(encoded).not.toContain('private-history-marker');expect(encoded).not.toContain(f.root);expect(encoded).not.toContain('execute_reply');
  expect(JSON.parse(String(rows[0].result))).toMatchObject({operation:'codex.updateAgentSettings',digest:expect.stringMatching(/^[a-f0-9]{64}$/),locator:{kind:'agent-settings',id}});
 }finally{db.close();}
 const secondId=randomUUID(),secondBody={revision:1,collaboration:'execute_wait_reply'},second=await f.http('POST',path,secondBody,secondId);
 expect(second.status).toBe(200);expect(await f.direct('POST',path,secondBody,secondId)).toEqual(second);expect(update).toHaveBeenCalledTimes(2);
 expect(await f.app.locals.remoteReceipts.lookup(f.principal,secondId)).toEqual(second);
 expect(await f.http('GET',`/api/mutation-receipts/${requestId}`)).toMatchObject({status:409,body:{state:'uncertain',reconcileRequired:true}});
 expect(await f.direct('POST',path,body,requestId)).toMatchObject({status:409,body:{state:'uncertain'}});expect(update).toHaveBeenCalledTimes(2);
 f.access.revoke(f.paired.session.id);expect((await f.http('GET',`/api/mutation-receipts/${secondId}`)).status).toBe(401);
 await expect(f.app.locals.remoteReceipts.lookup(f.principal,secondId)).rejects.toMatchObject({status:403});
});
it('leaves missing Agent result material uncertain without capturing or mutating again',async()=>{
 const f=await fixture(),requestId=randomUUID(),body={revision:0,collaboration:'execute_reply'};
 const first=await f.http('POST',path,body,requestId);expect(first.status).toBe(200);
 const capture=vi.spyOn(f.workspace,'capture'),update=vi.spyOn(f.workspace,'updateSettings');f.workspace.close();
 expect(await f.http('GET',`/api/mutation-receipts/${requestId}`)).toMatchObject({status:409,body:{state:'uncertain'}});
 expect(await f.direct('POST',path,body,requestId)).toMatchObject({status:409,body:{state:'uncertain'}});
 expect(capture).not.toHaveBeenCalled();expect(update).not.toHaveBeenCalled();
});
it('captures shared full/sync/sidebar/history reads in both transports and bounds unavailable mirror warnings',async()=>{
 const f=await fixture();
 for(const transport of [f.http,f.direct]){
  expect((await transport('GET','/api/apps/codex/sidebar')).status).toBe(200);
  expect(f.workspace.settings(id).projectId).toBe(f.workspace.projectForNative('native-project')?.id);
  expect((await transport('GET',`/api/apps/codex/sessions/${id}`)).status).toBe(200);
  expect((await transport('GET',`/api/apps/codex/sessions/${id}/sync`)).status).toBe(200);
  expect((await transport('GET',`/api/apps/codex/sessions/${id}/history`)).status).toBe(200);
 }
 expect(f.workspace.savedMessages(id).map(item=>item.id)).toEqual(['item','older']);expect(f.workspace.savedPages(id)).toHaveLength(1);expect(f.workspace.savedSnapshot(id)?.session.id).toBe(id);
 const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});f.workspace.close();
 for(const transport of [f.http,f.direct])for(const suffix of ['', '/sync','/history'])expect((await transport('GET',`/api/apps/codex/sessions/${id}${suffix}`)).status).toBe(200);
 expect((await f.direct('GET','/api/apps/codex/sidebar')).status).toBe(200);expect(warn).toHaveBeenCalledTimes(1);
});
it('keeps paired older HTTP clients working without opt-in request metadata',async()=>{
 const f=await fixture(),before=await f.http('GET',path);
 const saved=await f.http('POST',path,{revision:before.body.revision,collaboration:'execute_reply'});
 expect(saved).toMatchObject({status:200,body:{revision:1,collaboration:'execute_reply'}});
 expect(await f.direct('GET',path)).toEqual(saved);
 const db=new DatabaseSync(join(f.root,'remote-receipts/mutations.sqlite'));
 try{expect(db.prepare('SELECT COUNT(*) AS count FROM remote_mutation_receipts').get()?.count).toBe(0);}finally{db.close();}
});
it('rechecks current authorization after an awaited native read before updating settings',async()=>{
 const f=await fixture();await f.direct('GET',path);
 const update=vi.spyOn(f.workspace,'updateSettings');
 vi.spyOn(f.adapter,'read').mockImplementation(async()=>{f.access.revoke(f.paired.session.id);return structuredClone(f.source);});
 expect((await f.direct('POST',path,{revision:0,collaboration:'execute_reply'},randomUUID())).status).toBeGreaterThanOrEqual(400);
 expect(update).not.toHaveBeenCalled();expect(f.workspace.settings(id).revision).toBe(0);
});
