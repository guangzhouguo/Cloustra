import {afterEach,expect,it,vi} from 'vitest';
import {createServer,request as httpRequest,type IncomingHttpHeaders} from 'node:http';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {boardPayload,CLIPBOARD_TEXT_LIMIT} from '../src/shared/clipboard';
import {matchRemoteCall,remoteContract,classifyRemoteRoute} from '../src/shared/remote/registry';
import type {RemoteContext} from '../src/server/remote/types';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
const origin='https://clipboard.example.test';
function request(url:string,method:string,headers:Record<string,string>,body?:unknown):Promise<{status:number;body:any;headers:IncomingHttpHeaders}>{
 return new Promise((resolve,reject)=>{
  const req=httpRequest(url,{method,headers},res=>{
   const parts:Buffer[]=[];res.on('data',part=>parts.push(part));
   res.on('end',()=>{const text=Buffer.concat(parts).toString();resolve({status:res.statusCode!,body:text?JSON.parse(text):undefined,headers:res.headers});});
  });
  req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
 });
}
async function fixture(){
 // This legacy pair has a cloud tunnel, but no owning account. Make that
 // explicit rather than depending on a network failure to choose storage.
 const send=globalThis.fetch;
 vi.stubGlobal('fetch',async (url:RequestInfo|URL,init?:RequestInit)=>{
  if(String(url).endsWith('/api/hub/clipboard')&&String(url).startsWith(origin+'/computers/')){
   return new Response(null,{status:204,headers:{'X-Board-Standalone':'1'}});
  }
  return send(url,init);
 });
 cleanups.push(async()=>{vi.unstubAllGlobals();});
 const root=mkdtempSync(join(tmpdir(),'clipboard-remote-')),computerId=randomUUID(),basePath=`/computers/${computerId}`;
 writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'a'.repeat(43)}),{mode:0o600});
 const access=new PublicAccess({dataDir:root,origin,basePath}),paired=access.pair(access.createInvite().token,'fixture'),store=new Store(join(root,'state.sqlite'));
 let text='  Private text 中文\n🙂 ',reads=0,writes=0;
 const clipboard={available:true,readText:async()=>{reads++;return text;},writeText:async(value:string)=>{writes++;text=value;}};
 const app=createApp({clipboard,publicAccess:access,store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,token:'fixture',credentialConfigured:false,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const local=createServer(app),server=createPublicServer(app);for(const item of [local,server])await new Promise<void>(done=>item.listen(0,'127.0.0.1',done));
 const url=(item:typeof server)=>`http://127.0.0.1:${(item.address() as {port:number}).port}`;
 const headers={Host:'clipboard.example.test',Origin:origin,Cookie:`__Host-butler-public=${paired.token}`,'Content-Type':'application/json','X-Butler-Token':paired.session.csrfToken};
 const principal={computerId,sessionId:paired.session.id,origin,preview:false};
 const context:RemoteContext={accessMode:'public',principal,csrfToken:paired.session.csrfToken,signal:new AbortController().signal,assertAuthorized(){if(!access.getActiveSession(paired.session.id))throw Object.assign(Error('revoked'),{status:403});}};
 cleanups.push(async()=>{for(const item of [local,server]){item.closeAllConnections();await new Promise<void>(done=>item.close(()=>done()));}await app.locals.directManager.close();app.locals.closeUploadTransfers();store.close();rmSync(root,{recursive:true,force:true});});
 return {app,root,clipboard,access,principal,context,get text(){return text;},get reads(){return reads;},get writes(){return writes;},setText(value:string){text=value;},
  http:(method:string,path:string,body?:unknown,id?:string)=>request(url(server)+path,method,{...headers,...(id?{'X-Butler-Request-Id':id}:{})},body),
  local:(method:string,path:string,body?:unknown)=>request(url(local)+path,method,{'Content-Type':'application/json','X-Butler-Token':'fixture'},body),
  direct:(method:string,path:string,body?:unknown,id?:string)=>app.locals.executeRemote({...matchRemoteCall(method,path,body)!,...(id?{requestId:id}:{})},context),
 };
}
it('registers explicit clipboard methods without persisting read results or enabling content GETs',()=>{
 expect(remoteContract('clipboard.read')).toMatchObject({method:'POST',mutation:'non-replayable',receiptOwner:'none'});
 expect(remoteContract('clipboard.write')).toMatchObject({method:'POST',mutation:'non-replayable',receiptOwner:'ledger'});
 for(const action of ['read','write'])for(const method of ['GET','HEAD','PUT','DELETE'])expect(matchRemoteCall(method,'/api/clipboard/'+action)).toBeNull();
 expect(classifyRemoteRoute('GET','/api/clipboard/status')).toBe('business');
 expect(classifyRemoteRoute('POST','/api/clipboard/read')).toBe('business');
 expect(matchRemoteCall('POST','/api/clipboard/read',{extra:true})).toBeNull();
 expect(matchRemoteCall('POST','/api/clipboard/write',{text:'hello',command:'x'})).toBeNull();
});
it('keeps status metadata-only and returns the same exact text over explicit HTTP and direct reads',async()=>{
 const f=await fixture();
 const status=await f.http('GET','/api/clipboard/status');
 expect((await f.direct('GET','/api/clipboard/status')).body).toEqual(status.body);expect(f.reads).toBe(0);expect(f.writes).toBe(0);
 const readId=randomUUID(),first=await f.direct('POST','/api/clipboard/read',{},readId);
 expect(first.body).toEqual((await f.http('POST','/api/clipboard/read',{})).body);expect(first.body.text).toBe(f.text);
 f.setText('New explicit read');expect((await f.direct('POST','/api/clipboard/read',{},readId)).body.text).toBe('New explicit read');
 expect(await f.app.locals.remoteReceipts.lookup(f.principal,readId)).toMatchObject({status:404,body:{state:'missing'}});
});
it('reconciles a lost write response across HTTP and direct without replacing a later clipboard value or retaining text',async()=>{
 const f=await fixture(),id=randomUUID(),text='private-clipboard-'+randomUUID()+' 中文🙂';
 expect((await f.direct('POST','/api/clipboard/write',{text},id)).status).toBe(204);expect(f.text).toBe(text);
 f.setText('Later native copy');
 expect((await f.http('POST','/api/clipboard/write',{text},id)).status).toBe(204);expect(f.writes).toBe(1);expect(f.text).toBe('Later native copy');
 expect((await f.http('GET',`/api/mutation-receipts/${id}`)).status).toBe(204);expect(f.reads).toBe(0);
 const db=new DatabaseSync(join(f.root,'remote-receipts','mutations.sqlite'));try{
  const rows=db.prepare('SELECT fingerprint,result FROM remote_mutation_receipts').all();expect(rows).toHaveLength(1);expect(JSON.stringify(rows)).not.toContain(text);
  expect(JSON.parse(String(rows[0].result)).locator).toEqual({kind:'empty'});
 }finally{db.close();}
 expect((await f.direct('POST','/api/clipboard/write',{text:'different'},id)).status).toBe(409);expect(f.writes).toBe(1);
});
it('preserves UTF-8 limits and escaped text on both transports, and withholds a read revoked while awaiting native text',async()=>{
 const f=await fixture(),escaped='\0'.repeat(CLIPBOARD_TEXT_LIMIT);
 expect((await f.local('POST','/api/clipboard/write',{text:escaped})).status).toBe(204);expect(f.text).toBe(escaped);
 expect((await f.direct('POST','/api/clipboard/write',{text:escaped},randomUUID())).status).toBe(204);expect(f.text).toBe(escaped);
 const before=f.writes,tooLarge={text:'界'.repeat(CLIPBOARD_TEXT_LIMIT/2)};
 expect((await f.local('POST','/api/clipboard/write',tooLarge)).status).toBe(413);
 expect((await f.app.locals.executeRemote(matchRemoteCall('POST','/api/clipboard/write',tooLarge),{...f.context,accessMode:'local',principal:undefined})).status).toBe(413);expect(f.writes).toBe(before);
 f.setText('');expect((await f.direct('POST','/api/clipboard/read',{})).status).toBe(422);
 let release!:(text:string)=>void;f.clipboard.readText=()=>new Promise<string>(done=>release=done);
 const pending=f.direct('POST','/api/clipboard/read',{});await Promise.resolve();f.access.revoke(f.principal.sessionId);release('must not disclose');
 const result=await pending;expect(result.status).toBe(403);expect(JSON.stringify(result)).not.toContain('must not disclose');
 expect((await f.direct('POST','/api/clipboard/write',{text:'blocked'},randomUUID())).status).toBe(403);expect(f.writes).toBe(before);
});
it('shares only explicitly submitted items across authorized devices, caps at five and makes retries harmless',async()=>{
 const f=await fixture(),url='/api/clipboard/board';
 const send=(value:string,id=randomUUID())=>f.local('POST',url+'/text',{requestId:id,text:value});
 const list=async()=> (await f.direct('POST',url,{})).body.items;
 expect((await f.http('POST',url,{})).body.items).toEqual([]);
 const id=randomUUID();
 for(let n=0;n<100;n++)expect((await send('条目'+n,n===0?id:undefined)).status).toBe(200);
 const items=await list();
 expect(items.map((r:{text:string})=>r.text)).toEqual(['条目99','条目98','条目97','条目96','条目95']);
 await send('条目0',id);expect(await list()).toEqual(items);
 expect((await send('冲突',id)).status).toBe(409);
 expect((await send('界'.repeat(90000))).status).toBe(413);
 expect(await list()).toEqual(items);
 const removed=await f.http('POST',url+'/remove',{ids:[items[0].id]});
 expect(removed.status).toBe(200);expect(await list()).toEqual(items.slice(1));
 expect(f.writes+f.reads).toBe(0);
 f.access.revoke(f.principal.sessionId);
 expect((await f.direct('POST',url,{})).status).toBe(403);
});
it('round-trips a paired board attachment through the actual resumable transfer service',async()=>{
 const f=await fixture(),path='/api/clipboard/board',id=randomUUID();
 const service=f.app.locals.directTransfers,ctx=f.context;
 const original=Buffer.from('跨设备传输原件');
 const bytes=Buffer.from(await boardPayload('',[new File([original],'原件.txt')]).arrayBuffer());
 const purpose=matchRemoteCall('POST',path+'/upload?requestId='+randomUUID()+'&uploadId='+id)!;
 const metadata={id,purpose,name:'clipboard.bin',mime:'application/octet-stream',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
 await service.createUpload(ctx,metadata);
 await service.writeChunk(ctx,id,0,bytes,metadata.sha256);
 const result=await service.completeUpload(ctx,id);
 expect(result).toMatchObject({status:200,body:{saved:true}});
 expect(await service.completeUpload(ctx,id)).toEqual(result);
 const rows=(await f.direct('POST',path,{})).body.items;
 expect(rows).toHaveLength(1);
 const call=matchRemoteCall('POST',path+'/items/'+rows[0].id,{})!;
 const manifest=await service.openDownload(ctx,call);
 const block=await service.readDownload(ctx,manifest.id,0);
 expect(Buffer.from(block.bytes)).toEqual(original);
 await service.releaseDownload(ctx,manifest.id);
});
