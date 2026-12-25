import express from 'express';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {DirectTransfers} from '../src/server/direct-transfers';
import {downloadTransferRoutes} from '../src/server/download-transfer-routes';
import {isAllowedPublicRequest} from '../src/server/public-policy';
it('serves authorized immutable cloud ranges, checks ownership and releases only downloads',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-download-')),bytes=Buffer.alloc(81*1048576+31,37),sha=createHash('sha256').update(bytes).digest('hex');
 let owner=randomUUID(),authorized=true;
 const context=()=>({accessMode:'public' as const,csrfToken:'test',principal:{computerId:'test',sessionId:owner,origin:'https://test.invalid',preview:false},signal:new AbortController().signal,assertAuthorized(){if(!authorized)throw Object.assign(Error('revoked'),{status:403});}});
 const service=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes,size:bytes.length,name:'test.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined});
 const app=express();app.use('/api/download-transfers',downloadTransferRoutes(service,context));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const request=(_app:unknown)=>Object.fromEntries(['get','post','delete'].map(method=>[method,(path:string)=>{let body:unknown;const chain={send(value:unknown){body=value;return chain;},async expect(status:number){const res=await fetch(`http://127.0.0.1:${(server.address() as any).port}${path}`,{method:method.toUpperCase(),...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});expect(res.status).toBe(status);return {headers:Object.fromEntries(res.headers),body:status===204?null:res.headers.get('content-type')?.includes('json')?await res.json():Buffer.from(await res.arrayBuffer())};}};return chain;}])) as any;
 try{
  expect(isAllowedPublicRequest('POST','/api/download-transfers')).toBe(true);
  const manifest=(await request(app).post('/api/download-transfers').send({call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}}).expect(201)).body;
  expect(manifest.sha256).toBe(sha);
  // The response at the reported failure boundary is a bounded, independent read.
  const result=await request(app).get(`/api/download-transfers/${manifest.id}/ranges/1280`).expect(200);
  expect(result.body.length).toBe(1048576);expect(result.headers['x-cloustra-range-sha256']).toBe(createHash('sha256').update(result.body).digest('hex'));
  const own=owner;owner=randomUUID();await request(app).get(`/api/download-transfers/${manifest.id}/ranges/0`).expect(403);owner=own;
  authorized=false;await request(app).get(`/api/download-transfers/${manifest.id}/ranges/0`).expect(403);authorized=true;
  await request(app).get(`/api/download-transfers/${manifest.id}/ranges/1`).expect(400);
  await request(app).get(`/api/download-transfers/${manifest.id}/ranges/999999`).expect(400);
  await request(app).delete(`/api/download-transfers/${manifest.id}`).expect(204);
  await request(app).get(`/api/download-transfers/${manifest.id}/ranges/0`).expect(404);
  await request(app).post('/api/download-transfers').send({call:{operation:'core.settings',params:{},query:{},body:{model:'test'}}}).expect(400);
 }finally{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));service.close();await rm(root,{recursive:true,force:true});}
});

it('can reclaim a caller-known snapshot after the manifest response is lost, without deleting a duplicate active ID',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloud-lost-manifest-')),bytes=Buffer.alloc(2048,9);
 const service=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes,size:bytes.length,name:'test.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined});
 const context=()=>({accessMode:'local' as const,csrfToken:'fixture',principal:{computerId:'test',sessionId:'test',origin:'local',preview:false},signal:new AbortController().signal,assertAuthorized(){}});
 let lose=false;const app=express();app.use((req,res,next)=>{const json=res.json.bind(res);res.json=(body:any)=>{if(lose&&res.statusCode===201){res.destroy();return res;}return json(body);};next();});app.use('/api/download-transfers',downloadTransferRoutes(service,context));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const base=`http://127.0.0.1:${(server.address() as any).port}/api/download-transfers`,call={operation:'core.attachment',params:{id:randomUUID()},query:{}};
 const open=(id:string)=>fetch(base,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,call})});
 try{
  const active=randomUUID();const first=await open(active);expect(first.status).toBe(201);expect((await first.json()).id).toBe(active);
  expect((await open(active)).status).toBe(409);expect((await fetch(`${base}/${active}/ranges/0`)).status).toBe(200);
  for(let attempt=0;attempt<4;attempt++){
   const id=randomUUID();lose=true;await expect(open(id)).rejects.toThrow();lose=false;
   const cleanup=await fetch(`${base}/${id}`,{method:'DELETE'});expect([204,404]).toContain(cleanup.status);
   const next=await open(id);expect(next.status).toBe(201);await next.json();expect((await fetch(`${base}/${id}`,{method:'DELETE'})).status).toBe(204);
  }
  expect((await fetch(`${base}/${active}/ranges/0`)).status).toBe(200);
 }finally{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));service.close();await rm(root,{recursive:true,force:true});}
});

it('serves a range at the 4 GiB boundary without a protocol index ceiling',async()=>{
 const id=randomUUID(),index=65536,bytes=Buffer.from('past the boundary');let seen:number|undefined;
 const service={readDownloadRange:async(_context:unknown,_id:string,value:number)=>{seen=value;return {index:value,offset:value*65536,bytes,sha256:createHash('sha256').update(bytes).digest('hex')};}} as unknown as DirectTransfers;
 const app=express();app.use('/download',downloadTransferRoutes(service,()=>({accessMode:'local',csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}})));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 try{const response=await fetch(`http://127.0.0.1:${(server.address() as any).port}/download/${id}/ranges/${index}`);expect(response.status).toBe(200);expect(seen).toBe(index);expect(response.headers.get('X-Cloustra-Range-Offset')).toBe(String(4*1024**3));expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);}
 finally{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
});

it('queues excess range reads until slow HTTP responses finish',async()=>{
 const id=randomUUID(),bytes=Buffer.alloc(1024),send:Array<()=>void>=[];let reads=0,hold=true;
 const service={readDownloadRange:async()=>{reads++;return {index:0,offset:0,bytes,sha256:createHash('sha256').update(bytes).digest('hex')};}} as unknown as DirectTransfers;
 const app=express();app.use((_req,res,next)=>{const original=res.send.bind(res);res.send=(body:unknown)=>{if(!hold)return original(body);send.push(()=>original(body));return res;};next();});
 app.use('/download',downloadTransferRoutes(service,()=>({accessMode:'local',csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}})));
 const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const base=`http://127.0.0.1:${(server.address() as any).port}/download/${id}/ranges/0`;
 try{
  const responses=Promise.all(Array.from({length:20},async()=>{const response=await fetch(base);await response.arrayBuffer();return response.status;}));
  await expect.poll(()=>send.length).toBeGreaterThanOrEqual(16);await new Promise(done=>setTimeout(done,30));expect(reads).toBe(16);
  hold=false;send.splice(0).forEach(done=>done());expect(await responses).toEqual(Array(20).fill(200));expect(reads).toBe(20);
 }finally{hold=false;send.splice(0).forEach(done=>done());server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
});
