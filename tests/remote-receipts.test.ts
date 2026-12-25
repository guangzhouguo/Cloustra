import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createServer,request as httpRequest,type Server} from 'node:http';
import express from 'express';
import {afterEach,expect,it} from 'vitest';
import {privatePath} from '../src/shared/private-files.mjs';
import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';
import {RemoteReceipts} from '../src/server/remote/receipts.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {bindRemoteHttp} from '../src/server/remote/http.js';
import {createDomainUploadFinalizer} from '../src/server/remote/domain.js';
import {remoteContract,remoteReceiptOwner} from '../src/shared/remote/registry.js';
import type {RemoteCall} from '../src/shared/remote/contracts.js';
import type {RemoteContext,RemoteOutcome} from '../src/server/remote/types.js';
const cleanup:Array<()=>void|Promise<void>>=[];
const windowsTimeout=process.platform==='win32'?60000:undefined;
afterEach(async()=>{for(const run of cleanup.splice(0).reverse())await run();});
const principal={computerId:'computer-fixture',sessionId:'paired-fixture',origin:'https://fixture.example',preview:false};
const outcome:RemoteOutcome={kind:'json',status:200,body:{accepted:true}};
const context=(signal=new AbortController().signal):RemoteContext=>({accessMode:'public',principal,csrfToken:'fixture',signal,assertAuthorized(){}});
const call=(overrides:Partial<RemoteCall>={}):RemoteCall=>({operation:'core.stopTask',params:overrides.operation&&overrides.operation!=='core.stopTask'?{}:{id:'task-fixture'},query:{},body:{},requestId:randomUUID(),...overrides});
function fixture(temp:(prefix:string)=>string=mkdtempSync){const root=temp(join(tmpdir(),'remote-receipts-')),filename=join(root,'private','receipts.sqlite');cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const receipts=new RemoteReceipts(filename);cleanup.push(()=>receipts.close());return {filename,receipts};}

it.each(['Preview','Resolve'])('reads document %s for a paired reader without ledger admission, including old clients with a request ID',async(name)=>{
 const {receipts}=fixture(),operation='documents.postCodexSessionsByThreadIdDocuments'+name;let reads=0;
 const execute=createRemoteDispatcher({[operation]:async()=>({kind:'json',status:200,body:{preview:++reads}})},receipts);
 const preview={operation,params:{threadId:randomUUID()},query:{},body:{path:'/synthetic/SKILL.md'}},id=randomUUID();
 expect(await execute(preview,context())).toMatchObject({status:200,body:{preview:1}});
 expect(await execute({...preview,requestId:id},context())).toMatchObject({status:200,body:{preview:2}});
 expect(await receipts.lookup(principal,id)).toMatchObject({status:404,body:{state:'missing'}});
});

it('returns the original committed result on restart and hashes the validated canonical business payload',async()=>{
 const {filename,receipts}=fixture(privateTemp),input=call({operation:'core.settings',params:{},body:{model:'deepseek-v4-pro'}});let writes=0;
 const first=await receipts.execute(principal,input,()=>{writes++;return {kind:'json',status:200,body:{model:'deepseek-v4-pro'}};});
 receipts.close();const reopened=new RemoteReceipts(filename);cleanup.push(()=>reopened.close());
 expect(await reopened.execute(principal,{...input,body:{ignored:'stripped by business schema',model:'deepseek-v4-pro'}},()=>{writes++;return {kind:'json',status:201,body:{changed:true}};})).toEqual(first);
 expect(writes).toBe(1);
 if(process.platform==='win32'){
  expect(privatePath(filename)).toBe(true);
  expect(privatePath(join(filename,'..'))).toBe(true);
 }else{
  expect(statSync(filename).mode&0o777).toBe(0o600);
  expect(statSync(join(filename,'..')).mode&0o777).toBe(0o700);
 }
},windowsTimeout);
it('rejects ID reuse with different content, operation, target or uploaded bytes before the effect',async()=>{
 const {receipts}=fixture(),input=call();await receipts.execute(principal,input,()=>outcome);
 for(const changed of [{...input,body:{model:'deepseek-v4-flash'}},{...input,operation:'core.stopTask',params:{id:'other'},body:{} }]){
  expect(await receipts.execute(principal,changed,()=>{throw Error('must not run');})).toMatchObject({status:409,body:{state:'conflict'}});
 }
 const binary=call({operation:'paint.postPaintLibraryUpload',body:undefined});
 await receipts.execute(principal,binary,()=>outcome,{sha256:'a'.repeat(64),size:1});
 expect(await receipts.execute(principal,binary,()=>{throw Error('must not run');},{sha256:'b'.repeat(64),size:1})).toMatchObject({status:409});
});
it('does not reveal another principal’s receipt and separates computer, pairing, origin and preview scopes',async()=>{
 const {receipts}=fixture(),input=call();await receipts.execute(principal,input,()=>outcome);
 for(const changed of [{sessionId:'other'},{computerId:'other'},{origin:'https://other.example'},{preview:true}]){
  expect(await receipts.lookup({...principal,...changed},input.requestId!)).toMatchObject({status:404,body:{state:'missing',reconcileRequired:true}});
 }
 expect(await receipts.lookup(principal,input.requestId!)).toEqual(outcome);
});
it('serializes task changes and survives acceptance followed by transport cancellation without a second change',async()=>{
 const {receipts}=fixture(),abort=new AbortController(),input=call({operation:'core.stopTask',params:{id:'task-1'},body:{}});
 const database=new DatabaseSync(':memory:');cleanup.push(()=>database.close());database.exec('CREATE TABLE changes(value INTEGER); INSERT INTO changes VALUES(0)');
 let finish!:()=>void,entered!:()=>void;const started=new Promise<void>(resolve=>entered=resolve),gate=new Promise<void>(resolve=>finish=resolve);
 const execute=createRemoteDispatcher({'core.stopTask':async()=>{database.exec('UPDATE changes SET value=value+1');entered();await gate;return outcome;}},receipts);
 const first=execute(input,context(abort.signal));await started;abort.abort();
 const retry=execute(input,context());finish();expect(await first).toEqual(outcome);expect(await retry).toEqual(outcome);
 expect(database.prepare('SELECT value FROM changes').get()?.value).toBe(1);
 const order:string[]=[];let release!:()=>void,startedA!:()=>void;const inA=new Promise<void>(resolve=>startedA=resolve),wait=new Promise<void>(resolve=>release=resolve);
 const a=receipts.execute(principal,{...input,requestId:randomUUID()},async()=>{order.push('a-start');startedA();await wait;order.push('a-end');return outcome;});await inA;
 const b=receipts.execute(principal,{...input,requestId:randomUUID()},()=>{order.push('b');return outcome;});
 await Promise.resolve();expect(order).toEqual(['a-start']);release();await Promise.all([a,b]);expect(order).toEqual(['a-start','a-end','b']);
});
it('restarts an unfinished effect as uncertain and never automatically executes it again',async()=>{
 const {filename,receipts}=fixture(),input=call();let entered!:()=>void;const started=new Promise<void>(resolve=>entered=resolve);
 void receipts.execute(principal,input,async()=>{entered();return new Promise<RemoteOutcome>(()=>{});});await started;receipts.close();
 const reopened=new RemoteReceipts(filename);cleanup.push(()=>reopened.close());
 expect(await reopened.lookup(principal,input.requestId!)).toMatchObject({status:409,body:{state:'uncertain',reconcileRequired:true}});
 expect(await reopened.execute(principal,input,()=>{throw Error('must not replay');})).toMatchObject({status:409,body:{state:'uncertain'}});
});
it('fences thrown external effects as uncertain without retaining private errors',async()=>{
 const {receipts}=fixture(),input=call();
 expect(await receipts.execute(principal,input,()=>{throw Error('fixture private error');})).toMatchObject({status:409,body:{state:'uncertain'}});
 expect(JSON.stringify(await receipts.lookup(principal,input.requestId!))).not.toContain('fixture private error');
});
it('commits same-store state and its receipt together and rolls both back on failure',async()=>{
 const {filename,receipts}=fixture(),database=new DatabaseSync(filename);cleanup.push(()=>database.close());database.exec('CREATE TABLE business(value INTEGER); INSERT INTO business VALUES(0)');
 const input=call();expect(await receipts.executeAtomic(principal,input,db=>{db.exec('UPDATE business SET value=1');return outcome;})).toEqual(outcome);
 expect(await receipts.executeAtomic(principal,input,()=>{throw Error('must not repeat');})).toEqual(outcome);
 const failed=call();await expect(receipts.executeAtomic(principal,failed,db=>{db.exec('UPDATE business SET value=2');throw Error('rollback fixture');})).rejects.toThrow('rollback fixture');
 expect(database.prepare('SELECT value FROM business').get()?.value).toBe(1);
 expect(await receipts.lookup(principal,failed.requestId!)).toMatchObject({status:404,body:{state:'missing'}});
});
it('retains completed results for seven days, preserves pending/uncertain entries, and makes expired reconciliation read-only',async()=>{
 let now=0;const {filename,receipts:initial}=fixture();initial.close();const receipts=new RemoteReceipts(filename,{now:()=>now});cleanup.push(()=>receipts.close());
 const complete=call(),uncertain=call({params:{id:'task-x'},operation:'core.stopTask',body:{}});await receipts.execute(principal,complete,()=>outcome);await receipts.execute(principal,uncertain,()=>{throw Error('lost');});
 const pending=call({operation:'core.stopTask',params:{id:'pending'},body:{}});let entered!:()=>void;const started=new Promise<void>(resolve=>entered=resolve);void receipts.execute(principal,pending,async()=>{entered();return new Promise<RemoteOutcome>(()=>{});});await started;
 now=7*24*60*60*1000-1;expect(await receipts.lookup(principal,complete.requestId!)).toEqual(outcome);
 now++;expect(await receipts.execute(principal,complete,()=>{throw Error('must not resubmit');})).toMatchObject({status:410,body:{state:'expired'}});
 expect(await receipts.lookup(principal,complete.requestId!)).toMatchObject({status:410,body:{state:'expired',reconcileRequired:true}});
 receipts.prune();expect(await receipts.lookup(principal,complete.requestId!)).toMatchObject({status:404,body:{state:'missing',reconcileRequired:true}});
 expect(await receipts.lookup(principal,uncertain.requestId!)).toMatchObject({body:{state:'uncertain'}});expect(await receipts.lookup(principal,pending.requestId!)).toMatchObject({body:{state:'pending'}});
});
it('rejects the 10001st admission before running its handler without evicting unresolved receipts',async()=>{
 const {receipts}=fixture();for(let i=0;i<10000;i++)await receipts.execute(principal,call(),()=>{throw Error('unknown');});
 expect(await receipts.execute(principal,call(),()=>{throw Error('must not run');})).toMatchObject({status:503,body:{state:'full'}});
},windowsTimeout);
it('preserves domain request identities and rejects missing identities on principal-bearing added-ledger writes',async()=>{
 const {receipts}=fixture(),execute=createRemoteDispatcher({'codex.send':async input=>({kind:'json',status:202,body:input.body}),'core.stopTask':async()=>outcome},receipts);
 const id=randomUUID();expect(await execute(call({operation:'codex.send',params:{id:randomUUID()},requestId:undefined,body:{requestId:id,text:'fixture'}}),context())).toMatchObject({status:202,body:{requestId:id}});
 expect(await receipts.lookup(principal,id)).toMatchObject({status:404});
 expect(await execute(call({requestId:undefined}),context())).toMatchObject({status:400});
 expect(await execute(call({requestId:undefined}),{...context(),principal:undefined})).toEqual(outcome);
 expect(remoteContract('codex.queueAction')?.receiptOwner).toBe('domain');
 expect(remoteReceiptOwner({operation:'codex.answer',body:{requestId:'question'}})).toBe('ledger');
 expect(remoteReceiptOwner({operation:'codex.answer',body:{requestId:'question',clientRequestId:crypto.randomUUID()}})).toBe('domain');
});
it('binds a single opt-in HTTP identity while preserving legacy calls and rejecting malformed IDs',async()=>{
 const {receipts}=fixture();let value=0;const app=express();app.use(express.json());
 const execute=createRemoteDispatcher({'core.settings':async()=>{value++;return {kind:'json',status:200,body:{model:'deepseek-v4-pro'}};}},receipts);
 bindRemoteHttp(app,execute,req=>({...context(),principal:req.header('X-Butler-Request-Id')?principal:undefined}),[remoteContract('core.settings')!]);
 const server:Server=createServer(app);cleanup.push(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('port');
 const send=(id?:string)=>fetch(`http://127.0.0.1:${address.port}/api/settings`,{method:'POST',headers:{'Content-Type':'application/json',...(id?{'X-Butler-Request-Id':id}:{})},body:JSON.stringify({model:'deepseek-v4-pro'})});
 const id=randomUUID();expect(await(await send(id)).json()).toEqual({model:'deepseek-v4-pro'});expect(await(await send(id)).json()).toEqual({model:'deepseek-v4-pro'});expect(value).toBe(1);expect((await send('malformed')).status).toBe(400);expect(await(await send()).json()).toEqual({model:'deepseek-v4-pro'});expect(value).toBe(2);
});
it('fingerprints binary finalization content and preserves the original domain upload owner',async()=>{
 const {receipts}=fixture();let saves=0;const input=call({operation:'paint.postPaintLibraryUpload',body:undefined});
 const finalize=createDomainUploadFinalizer({'paint.postPaintLibraryUpload':async()=>({kind:'json',status:201,body:{id:++saves}})},receipts);
 expect(await finalize(input,Buffer.from('a'),context())).toEqual({status:201,body:{id:1}});
 expect(await finalize(input,Buffer.from('a'),context())).toMatchObject({status:409,body:{state:'uncertain'}});
 expect(await finalize(input,Buffer.from('b'),context())).toMatchObject({status:409,body:{state:'conflict'}});expect(saves).toBe(1);
 expect(remoteContract('core.uploadAttachment')?.receiptOwner).toBe('domain');
});

import {writeFileSync} from 'node:fs';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {PublicAccess,PUBLIC_SESSION_COOKIE} from '../src/server/public-access.js';
import {createPublicServer} from '../src/server/public-routes.js';
it('reconciles a direct receipt over trusted paired HTTP and rejects cross-principal reads, revoked and spoofed writes',async()=>{
 const root=privateTemp(join(tmpdir(),'remote-http-receipts-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const computerId=randomUUID(),origin='https://fixture.example',basePath=`/computers/${computerId}`;
 writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'a'.repeat(43)}),{mode:0o600});
 const access=new PublicAccess({dataDir:root,origin,basePath}),store=new Store(join(root,'state.sqlite'));cleanup.push(()=>store.close());
 let stops=0;const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,token:'fixture-token',credentialConfigured:false,publicAccess:access,runtime:{send:async input=>store.createTask(input).task,stop:async()=>{stops++;},close:async()=>{}}});cleanup.push(()=>closeTestApp(app));
 const server=createPublicServer(app);cleanup.push(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('port');const url=`http://127.0.0.1:${address.port}`;
 const pair=()=>access.pair(access.createInvite().token,'fixture');const a=pair(),b=pair(),id=randomUUID();
 const headers=(paired= a)=>({Host:'fixture.example',Origin:origin,Cookie:`${PUBLIC_SESSION_COOKIE}=${paired.token}`,'Content-Type':'application/json','X-Butler-Token':paired.session.csrfToken});
 const input=call({operation:'core.stopTask',params:{id:'task-fixture'},body:{},requestId:id});
 expect(await app.locals.executeRemote(input,{...context(),principal:{...principal,computerId,sessionId:a.session.id,origin}})).toMatchObject({status:200});
 const http=(path:string,method:string,values:Record<string,string>,body?:string)=>new Promise<{status:number;body:unknown}>((resolve,reject)=>{const request=httpRequest(url+path,{method,headers:values},response=>{let text='';response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve({status:response.statusCode!,body:JSON.parse(text)}));});request.on('error',reject);request.end(body);});
 const response=await http(`/api/mutation-receipts/${id}`,'GET',headers());expect(response).toEqual({status:200,body:{accepted:true}});
 expect((await http(`/api/mutation-receipts/${id}`,'GET',headers(b))).status).toBe(404);
 const send=(extra:Record<string,string>={},paired=a)=>http('/api/tasks/task-fixture/stop','POST',{...headers(paired),'X-Butler-Request-Id':id,...extra},'{}');
 expect((await send()).status).toBe(200);expect(stops).toBe(1);
 expect((await send({'X-Butler-Token':'wrong'})).status).toBe(403);
 access.revoke(a.session.id);expect((await send()).status).toBe(401);expect(stops).toBe(1);
},windowsTimeout);
it('rechecks authorization after task serialization before the next handler starts',async()=>{
 const {receipts}=fixture(),input=call({operation:'core.stopTask',params:{id:'authorization-task'},body:{}});let started!:()=>void,finish!:()=>void,writes=0,authorized=true;
 const entered=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>finish=resolve);
 const execute=createRemoteDispatcher({'core.stopTask':async()=>{writes++;if(writes===1){started();await gate;}return outcome;}},receipts);
 const a=execute(input,context());await entered;
 const b=execute({...input,requestId:randomUUID()},{...context(),assertAuthorized(){if(!authorized)throw Object.assign(Error('revoked'),{status:403});}});
 await Promise.resolve();authorized=false;finish();await a;expect((await b).status).toBeGreaterThanOrEqual(400);expect(writes).toBe(1);
});
it('canonicalizes object order and schema defaults without replacing a domain body request ID',async()=>{
 const {receipts}=fixture(),input=call({operation:'paint.postPaintRegions',body:{source:{paintId:randomUUID()},revision:'a'.repeat(64),rect:{x:0,y:0,width:2,height:2}}});
 await receipts.execute(principal,input,()=>outcome);
 expect(await receipts.execute(principal,{...input,body:{rect:{height:2,width:2,y:0,x:0},revision:'a'.repeat(64),scale:1,source:(input.body as {source:unknown}).source}},()=>{throw Error('must not run');})).toMatchObject({status:409,body:{state:'uncertain'}});
 const execute=createRemoteDispatcher({'codex.send':async()=>outcome},receipts);
 expect((await execute(call({operation:'codex.send',params:{id:randomUUID()},body:{requestId:randomUUID(),text:'fixture'}}),context())).status).toBe(400);
});
it('keeps a missing committed result fenced as uncertain across cleanup and restart',async()=>{
 const {filename,receipts}=fixture(),input=call();await receipts.execute(principal,input,()=>outcome);receipts.close();
 const database=new DatabaseSync(filename);database.exec('UPDATE remote_mutation_receipts SET result=NULL');database.close();
 const reopened=new RemoteReceipts(filename,{now:()=>Date.now()+8*24*60*60*1000});cleanup.push(()=>reopened.close());reopened.prune();
 expect(await reopened.lookup(principal,input.requestId!)).toMatchObject({status:409,body:{state:'uncertain'}});
 expect(await reopened.execute(principal,input,()=>{throw Error('must not replay missing result');})).toMatchObject({status:409,body:{state:'uncertain'}});
});
it('requires the existing core uploadId on principal-bearing finalization instead of inventing a second identity',async()=>{
 const root=privateTemp(join(tmpdir(),'remote-core-upload-id-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const store=new Store(join(root,'state.sqlite'));cleanup.push(()=>store.close());
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,token:'fixture',credentialConfigured:false,runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});cleanup.push(()=>closeTestApp(app));
 const upload={operation:'core.uploadAttachment',params:{},query:{name:'fixture.txt',mime:'text/plain'}};
 expect(await app.locals.finalizeRemoteUpload(upload,Buffer.from('fixture'),context())).toMatchObject({status:400});
 const id=randomUUID(),identified={...upload,query:{...upload.query,uploadId:id}};
 expect(await app.locals.finalizeRemoteUpload(identified,Buffer.from('fixture'),context())).toMatchObject({status:201});
 expect(store.getUploadReceipt(id,'attachments')).not.toBeNull();
 expect(await app.locals.finalizeRemoteUpload(identified,Buffer.from('fixture'),context())).toMatchObject({status:409});
},windowsTimeout);
it('stores only a strict operation locator and digest, never arbitrary nested normal JSON payloads or paths',async()=>{
 const {filename,receipts}=fixture(),input=call({operation:'core.settings',params:{},body:{model:'deepseek-v4-pro'}});
 const body={model:'deepseek-v4-pro',nested:{path:'/synthetic/private/payload-secret',text:'private-response-secret'}};
 expect(await receipts.execute(principal,input,()=>({kind:'json',status:200,body}))).toMatchObject({status:200,body});
 const database=new DatabaseSync(filename);cleanup.push(()=>database.close());const saved=JSON.stringify(database.prepare('SELECT * FROM remote_mutation_receipts').all());
 expect(saved).not.toContain('private-response-secret');expect(saved).not.toContain('/synthetic/private');expect(saved).not.toContain('nested');
 expect(await receipts.execute(principal,input,()=>{throw Error('must not replay');})).toMatchObject({status:409,body:{state:'uncertain'}});
 expect(await receipts.lookup(principal,input.requestId!)).toMatchObject({status:409,body:{state:'uncertain'}});
});
it('scrubs legacy whole-response rows and fences them instead of migrating response snapshots elsewhere',async()=>{
 const {filename,receipts}=fixture(),input=call();await receipts.execute(principal,input,()=>outcome);receipts.close();
 const database=new DatabaseSync(filename);database.prepare('UPDATE remote_mutation_receipts SET result=?').run(JSON.stringify({kind:'json',status:200,body:{path:'/synthetic/old/private-secret'}}));database.close();
 const reopened=new RemoteReceipts(filename);cleanup.push(()=>reopened.close());
 expect(await reopened.lookup(principal,input.requestId!)).toMatchObject({status:409,body:{state:'uncertain'}});
 const inspect=new DatabaseSync(filename);cleanup.push(()=>inspect.close());expect(JSON.stringify(inspect.prepare('SELECT * FROM remote_mutation_receipts').all())).not.toContain('private-secret');
});
it('looks up binary receipts only with the original purpose, target and exact bytes without executing',async()=>{
 const {receipts}=fixture(),input=call({operation:'paint.postPaintRegionsByIdCompose',params:{id:randomUUID()},body:undefined}),content={sha256:'a'.repeat(64),size:1};let effects=0;
 await receipts.execute(principal,input,()=>{effects++;return outcome;},content);
 for(const [changed,bytes] of [[input,{...content,sha256:'b'.repeat(64)}],[input,{...content,size:2}],[{...input,params:{id:randomUUID()}},content],[{...input,operation:'paint.postPaintLibraryUpload',params:{}},content]] as const){
  expect(await receipts.lookupUpload(principal,changed,bytes)).toMatchObject({status:409,body:{state:'conflict'}});
 }
 expect(await receipts.lookupUpload(principal,input,content)).toEqual(await receipts.lookup(principal,input.requestId!));expect(effects).toBe(1);
});
