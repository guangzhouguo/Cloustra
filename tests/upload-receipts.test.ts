import { createServer, request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import { MobileAccess, MOBILE_SESSION_COOKIE } from '../src/server/mobile-access.js';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.useRealTimers();for(const cleanup of cleanups.splice(0))await cleanup();});
const token='receipt-secret-token';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64');
const headers={'X-Butler-Token':token,'Content-Type':'application/octet-stream','X-File-Name':'private-photo.png'};
type Kind='codex-images'|'attachments';

async function fixture(){
  const root=mkdtempSync(join(tmpdir(),'upload-receipts-'));
  const filename=join(root,'state.sqlite'),dataDir=join(root,'.local');
  const access=new MobileAccess({dataDir});
  access.configure({host:'butler.example.ts.net:8443',ownerLogin:'owner@example.test'});
  const servers:Server[]=[],stores:Store[]=[],closeApps:Array<()=>void>=[];
  let uploads=0;
  async function start(store:Store){
    stores.push(store);
    const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir,token,mobileAccess:access,
      credentialConfigured:false,runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
    closeApps.push(()=>app.locals.closeUploadTransfers());
    const server=createServer((req,res)=>{
      if(req.method==='POST'&&['/api/codex-images','/api/attachments'].includes(req.url??''))uploads++;
      // Simulate the observed boundary: finish saving, then lose the entire
      // acknowledgement before any response bytes reach the HTTP client.
      if(req.headers['x-test-drop-response']==='yes')res.end=(()=>{res.destroy();return res;}) as typeof res.end;
      app(req,res);
    });servers.push(server);
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();if(!address||typeof address==='string')throw Error('No port');
    return {url:`http://127.0.0.1:${address.port}`,store,server};
  }
  cleanups.push(async()=>{
    for(const server of servers){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
    for(const close of closeApps)close();
    for(const store of stores)store.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  return {...await start(new Store(filename)),root,dataDir,access,uploads:()=>uploads,
    reopen:async()=>{stores.at(-1)!.close();return start(new Store(filename));}};
}

function request(url:string,init:{method?:string;headers?:Record<string,string>;body?:Buffer}={}){
  return new Promise<{status:number;body:string}>((resolve,reject)=>{
    const req=httpRequest(url,{method:init.method??'GET',headers:init.headers},res=>{
      const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode!,body:Buffer.concat(chunks).toString()}));
    });req.on('error',reject);req.end(init.body);
  });
}

it.each(['codex-images','attachments'] as Kind[])('recovers a saved %s upload after its HTTP response is lost and the Store is reopened',async kind=>{
  const f=await fixture(),id=randomUUID();
  await expect(request(f.url+'/api/'+kind,{method:'POST',headers:{...headers,'X-Butler-Upload-Id':id,'X-Test-Drop-Response':'yes'},body:png})).rejects.toThrow();
  const response=await fetch(`${f.url}/api/upload-receipts/${id}?kind=${kind}`);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const receipt=await response.json();
  expect(receipt).toMatchObject({status:'complete',attachment:{id:expect.any(String),name:'private-photo.png',size:png.length,url:expect.stringMatching(/^\/api\/attachments\//)}});
  expect(receipt.attachment.path).toBeUndefined();
  expect(Buffer.from(await(await fetch(f.url+receipt.attachment.url)).arrayBuffer())).toEqual(png);
  const reopened=await f.reopen();
  expect(await(await fetch(`${reopened.url}/api/upload-receipts/${id}?kind=${kind}`)).json()).toEqual(receipt);
  expect(f.uploads()).toBe(1);
});

it('requires phone pairing and rejects unknown, mismatched and malformed receipt lookups',async()=>{
  const f=await fixture(),id=randomUUID();
  const upload=await fetch(f.url+'/api/attachments',{method:'POST',headers:{...headers,'X-Butler-Upload-Id':id},body:png});
  expect(upload.status).toBe(201);
  const path=`/api/upload-receipts/${id}?kind=attachments`;
  const remote={Host:'butler.example.ts.net:8443',Origin:'https://butler.example.ts.net:8443','Tailscale-User-Login':'owner@example.test'};
  expect((await request(f.url+path,{headers:remote})).status).toBe(401);
  const pair=f.access.pair(f.access.createCode().code,'phone');
  const paired={...remote,Cookie:`${MOBILE_SESSION_COOKIE}=${pair.token}`};
  expect((await request(f.url+path,{headers:paired})).status).toBe(200);
  f.access.revoke(pair.session.id);
  expect((await request(f.url+path,{headers:paired})).status).toBe(401);
  expect((await fetch(`${f.url}/api/upload-receipts/${randomUUID()}?kind=attachments`)).status).toBe(404);
  expect((await fetch(`${f.url}/api/upload-receipts/${id}?kind=codex-images`)).status).toBe(404);
  for(const suffix of ['not-a-uuid?kind=attachments',`${id}?kind=anything`,`${id}?kind=attachments&filename=private`,id]){
    expect((await fetch(f.url+'/api/upload-receipts/'+suffix)).status).toBe(400);
  }
});

it('keeps the first receipt when its upload ID is reused and preserves legacy uploads without a header',async()=>{
  const f=await fixture(),id=randomUUID();
  const send=(kind:Kind,uploadId?:string)=>fetch(f.url+'/api/'+kind,{method:'POST',headers:{...headers,...(uploadId?{'X-Butler-Upload-Id':uploadId}:{})},body:png});
  const first=await send('attachments',id);expect(first.status).toBe(201);const attachment=await first.json();
  expect((await send('attachments',id)).status).toBe(409);
  expect((await send('codex-images',id)).status).toBe(409);
  expect(await(await fetch(`${f.url}/api/upload-receipts/${id}?kind=attachments`)).json()).toEqual({status:'complete',attachment});
  expect((await send('attachments','private-invalid-id')).status).toBe(400);
  const legacy=await send('attachments');expect(legacy.status).toBe(201);
  const otherAttachment=await legacy.json();
  // Exercise finalization's collision guard independently of the HTTP
  // pre-check: two requests may pass that check before either finishes saving.
  expect(()=>f.store.recordUploadReceipt(id,'attachments',otherAttachment.id)).toThrow(/上传编号/);
  expect(f.store.getUploadReceipt(id,'attachments')).toEqual(attachment);
  expect(readFileSync(f.store.getAttachment(otherAttachment.id)!.path)).toEqual(png);
});

it('expires receipt metadata after seven days without deleting the saved attachment',async()=>{
  const f=await fixture(),id=randomUUID();
  const response=await fetch(f.url+'/api/attachments',{method:'POST',headers:{...headers,'X-Butler-Upload-Id':id},body:png});
  const attachment=await response.json();
  expect((await fetch(`${f.url}/api/upload-receipts/${id}?kind=attachments`)).status).toBe(200);
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(Date.now()+8*24*60*60*1000);
  expect((await fetch(`${f.url}/api/upload-receipts/${id}?kind=attachments`)).status).toBe(404);
  expect(readFileSync(f.store.getAttachment(attachment.id)!.path)).toEqual(png);
  expect(Buffer.from(await(await fetch(f.url+attachment.url)).arrayBuffer())).toEqual(png);
});
