import {afterEach,expect,it,vi} from 'vitest';
import {z} from 'zod';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {Applications} from '../src/server/applications.js';
import {directOperationSchema,type DirectOperation} from '../src/shared/direct-protocol.js';
function fixtureContext(accessMode:'local'|'public',csrfToken:string){
 return {accessMode,csrfToken,signal:new AbortController().signal,assertAuthorized(){}};
}
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const c of cleanup.splice(0))await c();});
it('uses identical concrete handlers for all HTTP/direct operations including projection, history, sync, IDs and current CSRF',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'direct-ops-')),store=new Store(join(dir,'state.sqlite')),id=randomUUID(),requestId=randomUUID();
 const session={id,provider:'codex' as const,title:'Fixture',capabilities:{send:false}};
 class Adapter extends CodexAdapter {override available(){return true;}override async list(){return {sessions:[session],total:1,offset:0,limit:30} as any;}override async read(){return {session,items:[{id:'item',kind:'agentMessage',role:'assistant',text:'hello',timestamp:null}]} as any;}override async readHistoryPage(){return {threadId:id,items:[],nextCursor:null,hasMore:false,observedAt:'now'};}}
 // Compare transports against one fixture catalog, never the runner's live ZCode database.
 const adapter=new Adapter({codexHome:join(dir,'empty')});
 const applications=new Applications({projectRoot:dir,dataDir:dir,sources:{codex:adapter},exists:()=>false});
 const sends:any[]=[];const watch=vi.fn();const app=createApp({store,adapter,applications,projectRoot:dir,dataDir:dir,token:'local-token',credentialConfigured:false,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}},codexSync:{status:async()=>({state:'ready',canSend:true} as any),list:(threadId,ids)=>[{threadId,ids}] as any,send:async(threadId,request)=>{sends.push({threadId,request});return {requestId:request.requestId,state:'accepted'} as any;}},codexSidebar:{read:async query=>({query}) as any},codexActivity:{watch,snapshot:()=>({state:'idle'} as any)}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cleanup.push(async()=>{await app.locals.directManager?.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));store.close();rmSync(dir,{recursive:true,force:true});});
 expect(app.locals.sessionOperations).toBeDefined();
 const base=`http://127.0.0.1:${(server.address() as any).port}`;
 const cases:[DirectOperation,string][]=[
 [{type:'bootstrap'},'/api/bootstrap'],[{type:'bridge'},'/api/apps/codex/bridge'],[{type:'sessions',query:{}},'/api/apps/codex/sessions'],[{type:'sidebar',query:{}},'/api/apps/codex/sidebar'],[{type:'session',sessionId:id,query:{}},`/api/apps/codex/sessions/${id}`],[{type:'history',sessionId:id,query:{}},`/api/apps/codex/sessions/${id}/history`],[{type:'sync',sessionId:id,query:{}},`/api/apps/codex/sessions/${id}/sync`],[{type:'deliveries',sessionId:id,query:{requestIds:requestId}},`/api/apps/codex/sessions/${id}/deliveries?requestIds=${requestId}`],[{type:'send',sessionId:id,request:{requestId,text:'fixture'}},`/api/apps/codex/sessions/${id}/messages`]];
 for(const [wire,path] of cases){const response=await fetch(base+path,wire.type==='send'?{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'local-token'},body:JSON.stringify(wire.request)}:{});const body=await response.json();const result=await app.locals.sessionOperations.execute(directOperationSchema.parse(wire),fixtureContext('local','local-token'));expect(result.status,wire.type).toBe(response.status);if(wire.type==='bootstrap'){expect(result.body.csrfToken).toBe(body.csrfToken);delete result.body.system;delete body.system;}expect(result.body,wire.type).toEqual(body);}
 expect((await app.locals.sessionOperations.execute({type:'bootstrap'},fixtureContext('public','fresh-public-csrf'))).body.csrfToken).toBe('fresh-public-csrf');expect(sends).toHaveLength(2);expect(sends[0]).toEqual(sends[1]);expect(watch).toHaveBeenCalledWith(id);
 expect((await app.locals.sessionOperations.execute({type:'toString'},fixtureContext('public','fresh'))).status).toBe(400);
 expect((await app.locals.sessionOperations.execute({type:'proxy',url:'/api/files'},fixtureContext('public','fresh'))).status).toBe(400);
});

it('preserves identical error status mapping and redaction for direct operations and general HTTP middleware',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'direct-errors-')),store=new Store(join(dir,'state.sqlite'));let failure:unknown;
 const fail=async():Promise<never>=>{throw failure;};
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,token:'local-token',credentialConfigured:false,runtime:{send:fail,stop:fail,close:async()=>{}},codexSync:{status:fail,list:()=>[],send:fail}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cleanup.push(async()=>{await app.locals.directManager.close();app.locals.closeUploadTransfers();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));store.close();rmSync(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${(server.address() as any).port}`,message='fixture sk-secretValue Bearer privateValue; x-api-key=privateKey';
 const redacted='fixture [密钥已隐藏] Bearer [已隐藏]; x-api-key=[已隐藏]';
 const errors:[unknown,number,string][]=[
  [new SyntaxError(message),400,redacted],
  [z.string().safeParse(1).error,400,'请求参数不正确。'],
  [Object.assign(Error(message),{type:'entity.too.large',status:409}),413,redacted],
  ...[400,403,404,409,413,415,422,502,503].map(status=>[Object.assign(Error(message),{status}),status,redacted] as [unknown,number,string]),
  [Object.assign(Error(message),{status:429}),500,redacted],
  [Error(message),500,redacted],
 ];
 for(const [error,status,text] of errors){failure=error;const direct=await app.locals.sessionOperations.execute({type:'bridge'},fixtureContext('public','current'));const response=await fetch(base+'/api/tasks/fixture/stop',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'local-token'},body:'{}'});expect(direct).toEqual({status,body:{error:text}});expect(response.status).toBe(status);expect(await response.json()).toEqual(direct.body);}
});
