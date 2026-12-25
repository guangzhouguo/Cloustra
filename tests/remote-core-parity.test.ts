import {afterEach,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {CodexSessionSettingsService} from '../src/server/codex-settings.js';
import {Applications} from '../src/server/applications.js';
import {CodexQuestionDismissals} from '../src/server/codex-question-dismissals.js';
import {CodexAsyncQuestions} from '../src/server/codex-async-questions.js';
import {CodexDeliveryService,CodexDeliveryStore} from '../src/server/codex-delivery.js';
import {matchRemoteCall} from '../src/shared/remote/registry.js';
import type {RemoteContext} from '../src/server/remote/types.js';
import type {SessionDetail} from '../src/shared/types.js';
const id='11111111-1111-4111-8111-111111111111',requestId='22222222-2222-4222-8222-222222222222';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0))await close();});
async function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'remote-core-')),store=new Store(join(dir,'state.sqlite')),receipts=new CodexDeliveryStore(join(dir,'receipts.sqlite')),dismissals=new CodexQuestionDismissals(join(dir,'dismissals.sqlite'));
 const detail:SessionDetail={session:{id,provider:'codex',archived:false,title:'Fixture',cwd:dir,model:null,updatedAt:'fixture',state:'idle',stateSource:'fixture',capabilities:{read:true,send:false,interrupt:false}},items:[{id:'source',turnId:'turn',turnStatus:'completed',kind:'agentMessage',role:'assistant',text:'hello',timestamp:null,asyncQuestions:[{title:'Choose?',options:['A','B']}]}],latestTurn:{id:'turn',status:'completed'},coverage:'complete',coverageNote:'fixture',totalItems:1,observedAt:'fixture',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:'fixture'}};
 class Adapter extends CodexAdapter {
  override available(){return true;}
  override async list(){return {items:[detail.session],total:1,offset:0,limit:30,scope:'fixture',observedAt:'fixture'};}
  override async read(){return structuredClone(detail);}
  override async readTurn(){return {status:'completed',items:[],observedAt:'fixture'};}
  override async readInteractionHistory(){return structuredClone(detail);}
  override async readHistoryPage(){return {threadId:id,items:structuredClone(detail.items),nextCursor:null,hasMore:false,observedAt:'fixture'};}
 }
 const adapter=new Adapter({codexHome:join(dir,'empty')});
 let queue=[{id:'queue-fixture',clientUserMessageId:requestId,input:[{type:'text',text:'queued',text_elements:[]}]}];
 receipts.create(id,{requestId,text:'queued'});receipts.update(requestId,{status:'queued',queueId:'queue-fixture'});
 const nativeSettings={model:'fixture-model',reasoningEffort:'high'};
 const bridge={subscribeThread:async()=>{},onEvent:()=>()=>{},status:async()=>({state:'ready',canSend:true,reason:'fixture'} as const),request:async<T>(method:string,params?:unknown):Promise<T>=>{
  if(method==='thread/read')return {thread:{id,status:{type:'idle'},...nativeSettings}} as T;
  if(method==='model/list')return {data:[{id:'fixture-model',model:'fixture-model',displayName:'Fixture',description:'',hidden:false,defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:''},{reasoningEffort:'low',description:''}]}],nextCursor:null} as T;
  if(method==='thread/settings/update'){const body=params as {model?:string;effort?:string};if(body.model)nativeSettings.model=body.model;if(body.effort)nativeSettings.reasoningEffort=body.effort;return {} as T;}
  if(method==='thread/queue/list')return {data:queue,nextCursor:null} as T;
  if(method==='thread/items/list')return {data:[],nextCursor:null} as T;
  if(method==='thread/queue/delete'){expect(params).toEqual({threadId:id,queuedSubmissionId:'queue-fixture'});queue=[];return {deleted:true} as T;}
  throw Error('Unexpected fixture native request '+method);
 }};
 const settings=new CodexSessionSettingsService({bridge,codexHome:join(dir,'empty'),assertThread:async thread=>{if(thread!==id)throw Error('Wrong fixture thread');}});
 const delivery=new CodexDeliveryService({store:receipts,bridge,adapter});
 const questions=new CodexAsyncQuestions({adapter,receipts,delivery,dismissals});
 const app=createApp({store,adapter,applications:new Applications({projectRoot:dir,platform:'linux',environment:{},sources:{codex:adapter,zcode:adapter}}),projectRoot:dir,dataDir:dir,token:'fixture-token',credentialConfigured:false,codexSync:delivery,codexSettings:settings,codexControls:{list:thread=>questions.list(thread),answer:(thread,body)=>questions.answer(thread,body),dismiss:(thread,body)=>questions.dismiss(thread,body),queue:thread=>delivery.queue(thread),actOnQueue:(thread,body)=>delivery.actOnQueue(thread,body)},runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 cleanups.push(async()=>{await app.locals.directManager.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));settings.close();receipts.close();dismissals.close();store.close();rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const context:RemoteContext={accessMode:'local',csrfToken:'fixture-token',signal:new AbortController().signal,assertAuthorized(){}};
 async function http(method:string,path:string,body?:unknown){const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-token'},...(body===undefined?{}:{body:JSON.stringify(body)})});return {kind:'json',status:response.status,body:await response.json()};}
 const direct=(method:string,path:string,body?:unknown)=>app.locals.executeRemote(matchRemoteCall(method,path,body),context);
 return {dir,app,store,receipts,questions,delivery,settings,context,http,direct};
}
it('HTTP and direct bootstrap, history, non-Codex sessions and settings share results and real store changes',async()=>{
 const f=await fixture();expect(f.app.locals.executeRemote).toBeTypeOf('function');
 for(const path of ['/api/bootstrap','/api/developer/status',`/api/apps/codex/sessions/${id}/history`,'/api/apps/zcode/sessions',`/api/apps/zcode/sessions/${id}`]){
  const http=await f.http('GET',path),direct=await f.direct('GET',path);
  if(path==='/api/bootstrap'){delete (http.body as any).system;delete direct.body.system;}
  expect(direct).toEqual(http);
 }
 const body={model:'deepseek-v4-pro'};
 expect(await f.direct('POST','/api/settings',body)).toEqual(await f.http('POST','/api/settings',body));
 expect(f.store.getModel()).toBe('deepseek-v4-pro');
 expect((await f.direct('POST','/api/apps/zcode/context',{sessionId:id})).body.text).toContain('hello');
 const bootstrap=await f.app.locals.executeRemote(matchRemoteCall('GET','/api/bootstrap'),{...f.context,accessMode:'public',csrfToken:'fresh-csrf'});
 expect(bootstrap.body.csrfToken).toBe('fresh-csrf');
 const developer=await f.app.locals.executeRemote(matchRemoteCall('GET','/api/developer/status'),{...f.context,accessMode:'public'});
 expect(developer.body.canManage).toBe(false);
});
it('HTTP and direct queue deletion and question dismissal independently persist equivalent business state',async()=>{
 const direct=await fixture(),http=await fixture(),fixtures=[direct,http];
 const queued=await Promise.all(fixtures.map(f=>f.delivery.queue(id)));expect(queued.map(q=>q.items.length)).toEqual([1,1]);
 const actions=queued.map(q=>({queueId:q.items[0].id,revision:q.items[0].revision,expectedTurnId:null,action:'delete'}));
 const path=`/api/apps/codex/sessions/${id}/queue/action`;
 expect(await direct.direct('POST',path,actions[0])).toEqual(await http.http('POST',path,actions[1]));
 for(const f of fixtures){expect(f.receipts.get(requestId)?.status).toBe('cancelled');expect((await f.delivery.queue(id)).items).toEqual([]);}
 const prompts=await Promise.all(fixtures.map(async f=>(await f.questions.list(id)).questionHistory![0]));expect(prompts.map(p=>p.state)).toEqual(['unanswered','unanswered']);
 const dismissPath=`/api/apps/codex/sessions/${id}/interactions/dismiss`;
 expect(await direct.direct('POST',dismissPath,{requestIds:[prompts[0].id]})).toEqual(await http.http('POST',dismissPath,{requestIds:[prompts[1].id]}));
 for(const f of fixtures)expect((await f.questions.list(id)).questionHistory![0].state).toBe('ignored');
 expect(await direct.direct('POST',dismissPath,{requestIds:[prompts[0].id],restore:true})).toEqual(await http.http('POST',dismissPath,{requestIds:[prompts[1].id],restore:true}));
 for(const f of fixtures)expect((await f.questions.list(id)).questionHistory![0].state).toBe('unanswered');
});
it('rechecks trusted authorization and never dispatches local administration',async()=>{
 const f=await fixture();
 expect((await f.app.locals.executeRemote({operation:'local.open',params:{},query:{}},{...f.context,accessMode:'public'})).status).toBe(400);
 const denied={...f.context,accessMode:'public',assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}};
 expect((await f.app.locals.executeRemote(matchRemoteCall('POST','/api/settings',{model:'deepseek-v4-pro'}),denied)).status).toBe(403);
 expect(f.store.getModel()).toBe('deepseek-v4-flash');
 const aborted=new AbortController();aborted.abort();
 expect((await f.app.locals.executeRemote(matchRemoteCall('POST','/api/settings',{model:'deepseek-v4-pro'}),{...f.context,signal:aborted.signal})).status).toBeGreaterThanOrEqual(400);
 expect(f.store.getModel()).toBe('deepseek-v4-flash');
});
it('uses shared binary finalizers, keeps short calls bounded and returns server-only file sources',async()=>{
 const f=await fixture(),bytes=new TextEncoder().encode('synthetic attachment');
 const call=matchRemoteCall('POST','/api/attachments?name=fixture.txt&mime=text%2Fplain&uploadId='+requestId)!;
 expect(call).not.toBeNull();
 expect((await f.app.locals.executeRemote(call,f.context)).status).toBe(400);
 expect(f.app.locals.finalizeRemoteUpload).toBeTypeOf('function');
 const saved=await f.app.locals.finalizeRemoteUpload(call,bytes,f.context);
 expect(saved).toMatchObject({status:201,body:{name:'fixture.txt',mimeType:'text/plain',size:bytes.length}});
 const receipt=f.store.getUploadReceipt(requestId,'attachments');expect(receipt?.id).toBe(saved.body.id);expect(saved.body.path).toBeUndefined();
 const file=await f.direct('GET','/api/attachments/'+saved.body.id);
 expect(file).toMatchObject({kind:'file',status:200,file:{name:'fixture.txt',mime:'text/plain',size:bytes.length}});
 expect(file.file.path).toBeTypeOf('string');expect(file.body).toBeUndefined();
 expect((await f.app.locals.finalizeRemoteUpload(call,bytes,f.context)).status).toBe(409);
 expect((await f.app.locals.finalizeRemoteUpload({...call,query:{...call.query,uploadId:undefined}},new Uint8Array(),f.context)).status).toBe(400);
});

it('keeps missing authorized files at 404 and sanitizes server-only file metadata',async()=>{
 const f=await fixture();
 f.store.addAttachment({id:'missing',name:'missing.txt',mimeType:'text/plain',size:1,path:join(f.dir,'missing')});
 expect((await f.direct('GET','/api/attachments/missing')).status).toBe(404);
 expect((await f.http('GET','/api/attachments/missing')).status).toBe(404);
 const path=join(f.dir,'unsafe-metadata');writeFileSync(path,'fixture');
 f.store.addAttachment({id:'unsafe',name:'../bad\\name\r.txt',mimeType:'text/plain\r\nX-Test: injected',size:7,path});
 const result=await f.direct('GET','/api/attachments/unsafe');
 expect(result.file.mime).toBe('application/octet-stream');expect(result.file.name).not.toMatch(/[\\/\r\n]/);
});

it('runs real Codex settings validation and readback identically over HTTP and dispatch',async()=>{
 const direct=await fixture(),http=await fixture(),path=`/api/apps/codex/sessions/${id}/settings`;
 const before=await direct.settings.list(id),body={revision:before.revision,effort:'low'};
 expect(await direct.direct('POST',path,body)).toEqual(await http.http('POST',path,body));
 expect((await direct.settings.list(id)).reasoningEffort).toBe('low');
 expect((await http.settings.list(id)).reasoningEffort).toBe('low');
 const stale=await direct.direct('POST',path,body);expect(stale.status).toBe(409);
 expect(await http.http('POST',path,body)).toEqual(stale);
 const invalid={revision:(await direct.settings.list(id)).revision,effort:'high',sandboxPolicy:'injected'};
 expect((await direct.direct('POST',path,invalid)).status).toBe(400);
 expect((await http.http('POST',path,invalid)).status).toBe(400);
 expect((await direct.settings.list(id)).reasoningEffort).toBe('low');
});
it('lets the browser recover a stop after a lost HTTP reply under the original session and request',async()=>{
 const f=await fixture(),path='/api/apps/codex/sessions/'+id+'/stop',turnId='running-turn';
 let interrupts=0;
 f.delivery.interrupt=async(thread,turn,check)=>{check();expect([thread,turn]).toEqual([id,turnId]);interrupts++;return {accepted:true};};
 const expected={status:200,body:{threadId:id,turnId,requestId,status:'accepted'}};
 expect(await f.http('POST',path,{expectedTurnId:turnId,requestId})).toMatchObject(expected);
 expect(await f.http('GET',path+'/'+requestId)).toMatchObject(expected);
 expect(await f.direct('POST',path,{expectedTurnId:turnId,requestId})).toMatchObject(expected);
 expect((await f.http('GET',path.replace(id,requestId)+'/'+requestId)).status).toBe(404);
 expect(interrupts).toBe(1);
});
