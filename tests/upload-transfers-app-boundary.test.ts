import {createServer,request as httpRequest} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {Applications} from '../src/server/applications.js';
import {CodexImages} from '../src/server/codex-images.js';
import {MobileAccess,MOBILE_SESSION_COOKIE} from '../src/server/mobile-access.js';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();vi.restoreAllMocks();});
const csrf='isolated-transfer-review-csrf';
function send(url:string,method:string,headers:Record<string,string>,bytes?:Buffer){
  return new Promise<{status:number;value:any}>((resolve,reject)=>{
    const request=httpRequest(url,{method,headers},response=>{
      const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(chunk));response.on('error',reject);
      response.on('end',()=>{try{resolve({status:response.statusCode!,value:JSON.parse(Buffer.concat(chunks).toString())});}catch(error){reject(error);}});
    });request.on('error',reject);request.end(bytes);
  });
}

async function fixture(){
  const root=mkdtempSync(join(tmpdir(),'transfer-app-review-')),store=new Store(join(root,'state.sqlite'));
  const access=new MobileAccess({dataDir:root});access.configure({host:'review.example.ts.net:8443',ownerLogin:'owner@example.test'});
  const phoneA=access.pair(access.createCode().code,'phone A'),phoneB=access.pair(access.createCode().code,'phone B');
  const remote={Host:'review.example.ts.net:8443',Origin:'https://review.example.ts.net:8443','Tailscale-User-Login':'owner@example.test','X-Butler-Token':csrf};
  const a={...remote,Cookie:`${MOBILE_SESSION_COOKIE}=${phoneA.token}`},b={...remote,Cookie:`${MOBILE_SESSION_COOKIE}=${phoneB.token}`};
  const adapter=new CodexAdapter({codexHome:join(root,'empty-codex')}),sendMessage=vi.fn(async()=>{throw Error('sending disabled in review');});
  const app=createApp({store,adapter,applications:new Applications({projectRoot:root,sources:{codex:adapter}}),projectRoot:root,dataDir:root,mobileAccess:access,credentialConfigured:false,token:csrf,runtime:{send:sendMessage,stop:async()=>{},close:async()=>{}}});
  const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));app.locals.closeUploadTransfers();store.close();rmSync(root,{recursive:true,force:true});});
  return {url:`http://127.0.0.1:${(server.address() as {port:number}).port}`,a,b,store,sendMessage,app,root};
}

it('prevents a different paired device from completing a reserved chunk transfer through the legacy upload route',async()=>{
  const {url,a,b,sendMessage}=await fixture(),id=randomUUID(),original=Buffer.from('phone A original bytes');
  const metadata={id,kind:'attachments',name:'original.bin',mime:'application/octet-stream',size:original.length,sha256:createHash('sha256').update(original).digest('hex')};
  expect((await send(url+'/api/upload-transfers','POST',{...a,'Content-Type':'application/json'},Buffer.from(JSON.stringify(metadata)))).status).toBe(201);
  expect((await send(url+`/api/upload-transfers/${id}`,'GET',b)).status).toBe(403);
  const legacy=await send(url+'/api/attachments','POST',{...b,'Content-Type':'application/octet-stream','X-Butler-Upload-Id':id,'X-File-Name':'different.bin'},Buffer.from('different'));
  const status=await send(url+`/api/upload-transfers/${id}`,'GET',a);
  expect({legacyStatus:legacy.status,status:status.value.status,receivedBytes:status.value.receivedBytes,attachment:status.value.attachment??null}).toEqual({legacyStatus:409,status:'uploading',receivedBytes:0,attachment:null});
  expect(sendMessage).not.toHaveBeenCalled();
});

it('reserves the same canonical identity before an asynchronous legacy image save can race a chunk transfer',async()=>{
  const {url,a,b,store,sendMessage,app}=await fixture(),id=randomUUID();
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64');
  let entered!:()=>void,release!:()=>void;
  const started=new Promise<void>(resolve=>entered=resolve),gate=new Promise<void>(resolve=>release=resolve);
  const save=CodexImages.prototype.save,adds=vi.spyOn(store,'addAttachment');
  vi.spyOn(CodexImages.prototype,'save').mockImplementation(async function(this:CodexImages,body:Buffer,name:string){entered();await gate;return save.call(this,body,name);});
  const legacy=send(url+'/api/codex-images','POST',{...a,'Content-Type':'image/png','X-Butler-Upload-Id':id.toUpperCase(),'X-File-Name':'original.png'},bytes);
  await started;
  const directContext={accessMode:'public' as const,principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://example.test',preview:false},csrfToken:csrf,signal:new AbortController().signal,assertAuthorized(){}};
  await expect(app.locals.directTransfers.createUpload(directContext,{id:randomUUID(),purpose:{operation:'core.uploadCodexImage',params:{},query:{uploadId:id}},name:'direct.png',mime:'image/png',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')})).rejects.toThrow();
  const metadata={id,kind:'codex-images',name:'original.png',mime:'image/png',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  let result:Awaited<ReturnType<typeof send>>;
  try{result=await send(url+'/api/upload-transfers','POST',{...b,'Content-Type':'application/json'},Buffer.from(JSON.stringify(metadata)));}
  finally{release();}
  expect((await legacy).status).toBe(201);
  expect(result!.status).toBe(409);
  // The completed legacy receipt must fence the lowercase form too.
  expect((await send(url+'/api/upload-transfers','POST',{...b,'Content-Type':'application/json'},Buffer.from(JSON.stringify(metadata)))).status).toBe(409);
  expect(adds).toHaveBeenCalledTimes(1);expect(sendMessage).not.toHaveBeenCalled();
});

it('reserves the original direct uploadId across HTTP admissions and resolves that exact receipt once',async()=>{
  const {url,a,b,store,app}=await fixture(),transferId=randomUUID(),uploadId=randomUUID(),bytes=Buffer.from('direct original');
  const context={accessMode:'public' as const,principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://example.test',preview:false},csrfToken:csrf,signal:new AbortController().signal,assertAuthorized(){}};
  const direct=app.locals.directTransfers,metadata={id:transferId,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId}},name:'direct.bin',mime:'application/octet-stream',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  await direct.createUpload(context,metadata);
  const legacy=await send(url+'/api/attachments','POST',{...b,'Content-Type':'application/octet-stream','X-Butler-Upload-Id':uploadId,'X-File-Name':'different.bin'},Buffer.from('different'));
  expect(legacy.status).toBe(409);
  const chunkMetadata={id:uploadId,kind:'attachments',name:'other.bin',mime:'application/octet-stream',size:bytes.length,sha256:metadata.sha256};
  expect((await send(url+'/api/upload-transfers','POST',{...a,'Content-Type':'application/json'},Buffer.from(JSON.stringify(chunkMetadata)))).status).toBe(409);
  await direct.writeChunk(context,transferId,0,bytes,metadata.sha256);
  const completed=await direct.completeUpload(context,transferId);expect(completed.status).toBe(201);
  expect(store.getUploadReceipt(uploadId,'attachments')).toEqual(completed.body);expect(store.getUploadReceipt(transferId,'attachments')).toBeNull();
  expect(await direct.completeUpload(context,transferId)).toEqual(completed);
  expect((await direct.status(context,transferId)).result).toEqual(completed);
  await expect(direct.createUpload(context,{...metadata,id:randomUUID()})).rejects.toThrow();
});

it('rejects direct claims after HTTP chunk reservation or a legacy receipt without adopting their results',async()=>{
  const {url,a,app}=await fixture(),bytes=Buffer.from('http first'),sha256=createHash('sha256').update(bytes).digest('hex');
  const context={accessMode:'public' as const,principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://example.test',preview:false},csrfToken:csrf,signal:new AbortController().signal,assertAuthorized(){}};
  for(const mode of ['chunk','legacy']){
    const uploadId=randomUUID();
    if(mode==='chunk')expect((await send(url+'/api/upload-transfers','POST',{...a,'Content-Type':'application/json'},Buffer.from(JSON.stringify({id:uploadId,kind:'attachments',name:'http.bin',mime:'application/octet-stream',size:bytes.length,sha256})))).status).toBe(201);
    else expect((await send(url+'/api/attachments','POST',{...a,'Content-Type':'application/octet-stream','X-Butler-Upload-Id':uploadId},bytes)).status).toBe(201);
    await expect(app.locals.directTransfers.createUpload(context,{id:randomUUID(),purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId}},name:'direct.bin',mime:'application/octet-stream',size:bytes.length,sha256})).rejects.toThrow();
  }
});
