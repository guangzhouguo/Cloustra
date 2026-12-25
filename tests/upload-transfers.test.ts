import express from 'express';
import {createServer,request,type Server} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {chmodSync,mkdtempSync,mkdirSync,readFileSync,rmSync,existsSync,symlinkSync,writeFileSync,linkSync,readdirSync,lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {Store} from '../src/server/store.js';
import {CodexImages} from '../src/server/codex-images.js';
import {UploadTransfers,uploadTransferRoutes} from '../src/server/upload-transfers.js';
import {saveDownloadToHost} from '../native/desktop/downloads.mjs';

const CHUNK=65536,hash=(body:Buffer)=>createHash('sha256').update(body).digest('hex');
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0))await fn();});
async function fixture(options:Record<string,unknown>={}) {
  const root=mkdtempSync(join(tmpdir(),'resumable-uploads-')),store=new Store(join(root,'state.sqlite'));
  const adds=vi.spyOn(store,'addAttachment'),codexImages=new CodexImages({dataDir:root,store});
  const transfers:UploadTransfers[]=[],servers:Server[]=[];
  const start=async()=>{
    const manager=new UploadTransfers({dataDir:root,store,codexImages,...options});transfers.push(manager);
    const app=express();
    app.use('/api/upload-transfers',uploadTransferRoutes(manager,req=>req.header('X-Test-Owner')??'phone-a',{bodyTimeoutMs:options.bodyTimeoutMs as number|undefined}));
    app.use(((_error:any,_req:any,res:any,_next:any)=>res.status(500).json({error:'outside transfer router'})) as express.ErrorRequestHandler);
    const server=createServer((req,res)=>{
      if(req.headers['x-test-drop-response']==='yes')res.end=(()=>{res.destroy();return res;}) as typeof res.end;
      app(req,res);
    });servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const addr=server.address();if(!addr||typeof addr==='string')throw Error('port');
    return {url:`http://127.0.0.1:${addr.port}/api/upload-transfers`,manager};
  };
  cleanup.push(async()=>{for(const server of servers){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}for(const transfer of transfers)transfer.close();store.close();rmSync(root,{recursive:true,force:true});});
  return {...await start(),root,store,adds,start};
}
const metadata=(bytes:Buffer,extra:object={})=>({id:randomUUID(),kind:'attachments',name:'exact.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes),...extra});
const create=(url:string,meta:object,headers:Record<string,string>={})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(meta)});
const put=(url:string,id:string,index:number,body:Buffer,headers:Record<string,string>={})=>fetch(`${url}/${id}/chunks/${index}`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','X-Butler-Chunk-SHA256':hash(body),...headers},body:new Uint8Array(body)});
const complete=(url:string,id:string,headers:Record<string,string>={})=>fetch(`${url}/${id}/complete`,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:'{}'});

it('saves a browser PDF on the host and recovers its receipt after a lost response without overwriting another file',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'browser-host-downloads-'));cleanup.push(async()=>{rmSync(directory,{recursive:true,force:true});});
 const f=await fixture({downloadsDirectory:directory}),bytes=Buffer.from('%PDF-1.7\noriginal downloaded bytes'),meta=metadata(bytes,{kind:'browser-downloads',name:'../../research.pdf',mime:'application/pdf'});
 expect((await create(f.url,meta)).status).toBe(201);
 await put(f.url,meta.id,0,bytes);
 await expect(complete(f.url,meta.id,{'X-Test-Drop-Response':'yes'})).rejects.toThrow();
 f.manager.close();const again=await f.start(),result=await(await fetch(`${again.url}/${meta.id}`)).json();
 expect(result.status).toBe('complete');expect(result.savedPath.startsWith(directory+'/')).toBe(true);expect(result.savedPath.endsWith('research.pdf')).toBe(true);
 expect(readFileSync(result.savedPath)).toEqual(bytes);
 expect((await complete(again.url,meta.id)).status).toBe(200);expect(f.adds).toHaveBeenCalledTimes(1);
 const other=metadata(bytes,{kind:'browser-downloads',name:'research.pdf'});await create(again.url,other);await put(again.url,other.id,0,bytes);
 const second=await(await complete(again.url,other.id)).json();expect(second.savedPath).not.toBe(result.savedPath);expect(readFileSync(result.savedPath)).toEqual(bytes);
 expect((await fetch(`${again.url}/${meta.id}`,{headers:{'X-Test-Owner':'another-device'}})).status).toBe(403);
});

it('native download delivery resumes confirmed bytes after a lost chunk and final response',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'browser-delivery-'));cleanup.push(async()=>{rmSync(directory,{recursive:true,force:true});});
 const f=await fixture({downloadsDirectory:join(directory,'host')}),path=join(directory,'client.bin'),bytes=Buffer.alloc(CHUNK*2+21,53);writeFileSync(path,bytes);
 const job={id:randomUUID(),path,name:'original.bin'},chunks:number[]=[];let dropChunk=true,dropComplete=true;
 const request=async(path:string,options:any)=>{
  const index=/\/chunks\/(\d+)$/.exec(path);if(index)chunks.push(Number(index[1]));
  let drop=false;if(index&&index[1]==='1'&&dropChunk){drop=true;dropChunk=false;}if(path.endsWith('/complete')&&dropComplete){drop=true;dropComplete=false;}
  const response=await fetch(f.url+path,{...options,headers:{'Content-Type':'application/json',...options.headers,...(drop?{'X-Test-Drop-Response':'yes'}:{})}});
  const data=await response.json();if(!response.ok)throw Error(data.error);return data;
 };
 const signal=new AbortController().signal;
 await expect(saveDownloadToHost(job,request,signal)).rejects.toThrow();
 await expect(saveDownloadToHost(job,request,signal)).rejects.toThrow();
 const result=await saveDownloadToHost(job,request,signal);expect(readFileSync(result.savedPath)).toEqual(bytes);
 expect(chunks).toEqual([0,1,2]);expect(f.adds).toHaveBeenCalledTimes(1);
});

it.skipIf(process.platform==='win32'||process.getuid?.()===0).each([false,true])('pauses denied browser saves without leaking a path or discarding chunks (existing directory: %s)',async existing=>{
 const root=mkdtempSync(join(tmpdir(),'browser-denied-')),directory=existing?root:join(root,'Cloustra');
 cleanup.push(async()=>{chmodSync(root,0o700);rmSync(root,{recursive:true,force:true});});
 const f=await fixture({downloadsDirectory:directory}),bytes=Buffer.from('exact download'),meta=metadata(bytes,{kind:'browser-downloads'});
 await create(f.url,meta);await put(f.url,meta.id,0,bytes);
 chmodSync(root,0o500);
 const denied=await complete(f.url,meta.id);
 expect(denied.status).toBe(403);
 const body=await denied.json();
 expect(body.code).toBe('DOWNLOAD_ACCESS_DENIED');expect(body.error).not.toContain(root);
 expect(f.adds).not.toHaveBeenCalled();
 chmodSync(root,0o700);
 const resumed=await(await complete(f.url,meta.id)).json();
 expect(readFileSync(resumed.savedPath)).toEqual(bytes);expect(f.adds).toHaveBeenCalledTimes(1);
});

it('retries a browser download after the host directory is repaired and after a missing receipt',async()=>{
 const root=mkdtempSync(join(tmpdir(),'browser-retry-')),directory=join(root,'downloads');cleanup.push(async()=>{rmSync(root,{recursive:true,force:true});});
 writeFileSync(directory,'temporarily not a directory');
 const f=await fixture({downloadsDirectory:directory}),bytes=Buffer.from('exact original download'),meta=metadata(bytes,{kind:'browser-downloads'});
 await create(f.url,meta);await put(f.url,meta.id,0,bytes);
 expect((await complete(f.url,meta.id)).status).toBe(500);
 rmSync(directory);mkdirSync(directory);
 const receipt=vi.spyOn(f.store,'recordUploadReceipt').mockImplementationOnce(()=>{throw Error('transient receipt failure');});
 expect((await complete(f.url,meta.id)).status).toBe(500);
 f.manager.close();const again=await f.start();
 const result=await(await complete(again.url,meta.id)).json();
 expect(result.status).toBe('complete');expect(readFileSync(result.savedPath)).toEqual(bytes);expect(f.adds).toHaveBeenCalledTimes(1);receipt.mockRestore();
});

it('recovers a browser download interrupted between publishing the file and removing its staging link',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'browser-publish-crash-'));cleanup.push(async()=>{rmSync(directory,{recursive:true,force:true});});
 const f=await fixture({downloadsDirectory:directory}),bytes=Buffer.from('complete bytes before process exit'),meta=metadata(bytes,{kind:'browser-downloads'});
 await create(f.url,meta);await put(f.url,meta.id,0,bytes);f.manager.close();
 const temporary=join(directory,`.pending-${meta.id}-${randomUUID()}`),savedPath=join(directory,`${meta.id}-${meta.name}`);
 writeFileSync(temporary,bytes);linkSync(temporary,savedPath);
 const db=new DatabaseSync(join(f.root,'upload-transfers','transfers.sqlite'));
 db.prepare("UPDATE transfers SET state='finalizing' WHERE id=?").run(meta.id);db.close();
 const again=await f.start(),response=await complete(again.url,meta.id),result=await response.json();
 expect(response.status,JSON.stringify(result)).toBe(200);expect(result).toMatchObject({status:'complete',savedPath});
 expect(readFileSync(savedPath)).toEqual(bytes);expect(lstatSync(savedPath).nlink).toBe(1);
 expect(readdirSync(directory)).toEqual([`${meta.id}-${meta.name}`]);expect(f.adds).toHaveBeenCalledTimes(1);
});

it.each(['modified','unowned-link'])('does not overwrite or unlink a conflicting browser download (%s)',async conflict=>{
 const directory=mkdtempSync(join(tmpdir(),'browser-download-conflict-'));cleanup.push(async()=>{rmSync(directory,{recursive:true,force:true});});
 const f=await fixture({downloadsDirectory:directory}),bytes=Buffer.from('original bytes'),meta=metadata(bytes,{kind:'browser-downloads'});
 await create(f.url,meta);await put(f.url,meta.id,0,bytes);
 const savedPath=join(directory,`${meta.id}-${meta.name}`),existing=conflict==='modified'?Buffer.from('user replacement'):bytes;
 writeFileSync(savedPath,existing);if(conflict==='unowned-link')linkSync(savedPath,join(directory,'user-copy'));
 expect((await complete(f.url,meta.id)).status).toBe(409);expect(readFileSync(savedPath)).toEqual(existing);
 if(conflict==='unowned-link')expect(readFileSync(join(directory,'user-copy'))).toEqual(bytes);
 expect(f.adds).not.toHaveBeenCalled();
});

it('continues after an actual mid-chunk disconnect without repeating confirmed chunks and preserves all bytes',async()=>{
  const f=await fixture(),bytes=Buffer.alloc(CHUNK*2+13,71),meta=metadata(bytes);
  expect((await create(f.url,meta)).status).toBe(201);
  expect(await(await put(f.url,meta.id,0,bytes.subarray(0,CHUNK))).json()).toMatchObject({nextIndex:1,receivedBytes:CHUNK});
  const req=request(`${f.url}/${meta.id}/chunks/1`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','Content-Length':String(CHUNK),'X-Butler-Chunk-SHA256':hash(bytes.subarray(CHUNK,CHUNK*2))}});
  req.on('error',()=>{});req.write(bytes.subarray(CHUNK,CHUNK+17));
  await new Promise(resolve=>setTimeout(resolve,20));req.destroy();
  expect(await(await fetch(`${f.url}/${meta.id}`)).json()).toMatchObject({nextIndex:1,receivedBytes:CHUNK});
  expect((await put(f.url,meta.id,1,bytes.subarray(CHUNK,CHUNK*2))).status).toBe(200);
  expect((await put(f.url,meta.id,2,bytes.subarray(CHUNK*2))).status).toBe(200);
  const result=await(await complete(f.url,meta.id)).json();
  expect(result).toMatchObject({id:meta.id,status:'complete',nextIndex:3,receivedBytes:bytes.length});
  expect(readFileSync(f.store.getAttachment(result.attachment.id)!.path)).toEqual(bytes);expect(f.adds).toHaveBeenCalledTimes(1);
});

it('reclaims both chunk body slots when a proxy leaves incomplete request bodies open',async()=>{
  const f=await fixture({bodyTimeoutMs:150}),bytes=Buffer.alloc(CHUNK,8),meta=metadata(bytes);
  await create(f.url,meta);
  const pending=Array.from({length:2},()=>new Promise<void>(resolve=>{
    const req=request(`${f.url}/${meta.id}/chunks/0`,{method:'PUT',headers:{'Content-Type':'application/octet-stream','Content-Length':String(CHUNK),'X-Butler-Chunk-SHA256':hash(bytes)}});
    req.on('error',()=>resolve());req.write(bytes.subarray(0,17));
  }));
  await new Promise(resolve=>setTimeout(resolve,30));
  expect((await put(f.url,meta.id,0,bytes)).status).toBe(503);
  expect(await Promise.race([Promise.all(pending).then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),400))])).toBe(true);
  expect((await put(f.url,meta.id,0,bytes)).status).toBe(200);
  expect(await(await fetch(`${f.url}/${meta.id}`)).json()).toMatchObject({nextIndex:1,receivedBytes:CHUNK});
});

it('recovers a lost final response across transfer-manager restart without creating a second attachment',async()=>{
  const f=await fixture(),bytes=Buffer.from('preserved original'),meta=metadata(bytes);
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);
  await expect(complete(f.url,meta.id,{'X-Test-Drop-Response':'yes'})).rejects.toThrow();
  const before=await(await fetch(`${f.url}/${meta.id}`)).json();expect(before.status).toBe('complete');
  f.manager.close();const reopened=await f.start();
  expect(await(await complete(reopened.url,meta.id)).json()).toEqual(before);
  expect(await(await create(reopened.url,meta)).json()).toEqual(before);expect(f.adds).toHaveBeenCalledTimes(1);
});

it('reclaims completed staging left by a crash before admitting another transfer',async()=>{
  const f=await fixture(),bytes=Buffer.from('original'),meta=metadata(bytes);
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);await complete(f.url,meta.id);
  const directory=join(f.root,'upload-transfers',meta.id);mkdirSync(directory,{mode:0o700});writeFileSync(join(directory,'0'),bytes);
  f.manager.close();const reopened=await f.start();
  expect((await fetch(`${reopened.url}/${meta.id}`)).status).toBe(200);
  expect((await create(reopened.url,metadata(bytes))).status).toBe(201);
  expect(existsSync(directory)).toBe(false);expect(f.adds).toHaveBeenCalledTimes(1);
});

it('validates identity, metadata, chunk ordering and hashes before saving anything',async()=>{
  const f=await fixture(),bytes=Buffer.alloc(CHUNK+4,42),meta=metadata(bytes);
  await create(f.url,meta);
  expect((await create(f.url,{...meta,name:'different.bin'})).status).toBe(409);
  expect((await fetch(`${f.url}/${meta.id}`,{headers:{'X-Test-Owner':'phone-b'}})).status).toBe(403);
  expect((await put(f.url,meta.id,1,bytes.subarray(CHUNK))).status).toBe(409);
  expect((await put(f.url,meta.id,0,bytes.subarray(0,CHUNK),{'X-Butler-Chunk-SHA256':'0'.repeat(64)})).status).toBe(409);
  await put(f.url,meta.id,0,bytes.subarray(0,CHUNK));
  expect((await put(f.url,meta.id,0,Buffer.alloc(CHUNK,43))).status).toBe(409);
  expect((await put(f.url,meta.id,0,bytes.subarray(0,CHUNK))).status).toBe(200);
  expect((await complete(f.url,meta.id)).status).toBe(409);expect(f.adds).not.toHaveBeenCalled();
});

it('serializes finalization and never expires a finalizing upload while its saver is active',async()=>{
  let now=100000,release!:()=>void,started!:()=>void;
  const ready=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>release=resolve);
  const f=await fixture({now:()=>now,ttlMs:1000,maxTransfers:1,codexImages:{save:async(bytes:Buffer,name:string)=>{started();await gate;return f.store.addAttachment({id:randomUUID(),name,mimeType:'image/png',size:bytes.length,path:join(f.root,'fixture')});}}});
  const bytes=Buffer.from('original'),meta=metadata(bytes,{kind:'codex-images',mime:'image/png'});
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);
  const first=complete(f.url,meta.id),second=complete(f.url,meta.id);await ready;
  now+=2000;
  expect((await create(f.url,metadata(bytes))).status).toBe(503);
  expect(await(await fetch(`${f.url}/${meta.id}`)).json()).toMatchObject({status:'finalizing',receivedBytes:bytes.length});
  release();const [a,b]=await Promise.all([first,second]);
  expect(await a.json()).toEqual(await b.json());expect(f.adds).toHaveBeenCalledTimes(1);
});

it('refuses to finalize again after a durable finalizing fence survives a crash without a receipt',async()=>{
  const f=await fixture(),bytes=Buffer.from('original'),meta=metadata(bytes);
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);f.manager.close();
  const db=new DatabaseSync(join(f.root,'upload-transfers','transfers.sqlite'));
  db.prepare("UPDATE transfers SET state='finalizing' WHERE id=?").run(meta.id);db.close();
  const reopened=await f.start();
  const response=await complete(reopened.url,meta.id);expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({code:'UPLOAD_FINALIZATION_UNCERTAIN'});
  expect((await fetch(`${reopened.url}/${meta.id}`)).status).toBe(409);expect(f.adds).not.toHaveBeenCalled();
});

it('caps reserved bytes and reclaims only expired uploading entries',async()=>{
  let now=10000;const f=await fixture({now:()=>now,ttlMs:1000,maxBytes:CHUNK}),bytes=Buffer.alloc(CHUNK,12),meta=metadata(bytes);
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);
  expect((await create(f.url,metadata(Buffer.from('x')))).status).toBe(503);
  now+=1001;
  expect((await create(f.url,metadata(Buffer.from('x')))).status).toBe(201);
  expect(existsSync(join(f.root,'upload-transfers',meta.id))).toBe(false);
  expect((await fetch(`${f.url}/${meta.id}`)).status).toBe(404);
});

it('keeps original image limits and rejects a mismatched full-file hash before saving',async()=>{
  const f=await fixture(),bytes=Buffer.from('original'),meta=metadata(bytes,{sha256:'0'.repeat(64)});
  for(const kind of ['codex-images','attachments'])expect((await create(f.url,metadata(bytes,{kind,mime:'image/png',size:20*1024*1024+1}))).status).toBe(413);
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);
  expect((await complete(f.url,meta.id)).status).toBe(409);expect(f.adds).not.toHaveBeenCalled();
});

it('releases quota after a failed saver while retaining a durable fence against another finalization',async()=>{
  const f=await fixture({maxTransfers:1,codexImages:{save:async()=>{throw Object.assign(new Error('Unsupported image'),{status:415});}}});
  const bytes=Buffer.from('invalid image'),meta=metadata(bytes,{kind:'codex-images',mime:'image/png'});
  await create(f.url,meta);await put(f.url,meta.id,0,bytes);
  expect((await complete(f.url,meta.id)).status).toBe(415);
  expect((await create(f.url,metadata(bytes))).status).toBe(201);
  expect(existsSync(join(f.root,'upload-transfers',meta.id))).toBe(false);
  const duplicate=await complete(f.url,meta.id);expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({code:'UPLOAD_FINALIZATION_UNCERTAIN'});
});

it('rejects a substituted chunk symlink without reading or modifying its target',async()=>{
  const f=await fixture(),bytes=Buffer.from('original'),meta=metadata(bytes),outside=join(f.root,'private-file');
  writeFileSync(outside,'private');await create(f.url,meta);await put(f.url,meta.id,0,bytes);
  const path=join(f.root,'upload-transfers',meta.id,'0');rmSync(path);symlinkSync(outside,path);
  expect((await complete(f.url,meta.id)).status).toBeGreaterThanOrEqual(400);
  expect(readFileSync(outside,'utf8')).toBe('private');expect(f.adds).not.toHaveBeenCalled();
});
