import express from 'express';
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { afterEach, expect, it } from 'vitest';
import { createResponseCompression, setClientCacheHeaders } from '../src/server/response-delivery';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
const script='const message="手机会话同步内容";\n'.repeat(400);
const css='.conversation { color: #123456; padding: 12px; }\n'.repeat(300);
const session={type:'snapshot',items:Array.from({length:100},(_,id)=>({id,text:'原会话完整内容，压缩不得改变文本。'.repeat(10)}))};
const secret={csrfToken:'private-bootstrap-token',settings:'private-setting-'.repeat(300)};
const sessionPath='/api/apps/codex/sessions/thread-fixture/sync';
async function fixture() {
  const root=mkdtempSync(join(tmpdir(),'response-delivery-'));mkdirSync(join(root,'assets'));
  writeFileSync(join(root,'assets','app-AbCd123_.js'),script);writeFileSync(join(root,'assets','app-Z9_yX8w7.css'),css);
  writeFileSync(join(root,'assets','font-AbCd123_.ttf'),script);
  writeFileSync(join(root,'assets','plain.js'),script);writeFileSync(join(root,'index.html'),'<html>current application</html>');writeFileSync(join(root,'app-AbCd123_.js'),script);
  const app=express();app.use(createResponseCompression());
  app.use((req,res,next)=>{if(req.path.startsWith('/api/'))res.setHeader('Cache-Control','no-store');next();});
  app.get(sessionPath,(req,res)=>{
    if(req.header('X-Test-Paired')!=='yes'){res.status(401).json(secret);return;}
    if(req.query.mode==='sse'){res.type('text/event-stream').send('data: '+script);return;}
    if(req.query.mode==='pdf'){res.type('application/pdf').send(Buffer.from(script));return;}
    if(req.query.mode==='image'){res.type('image/png').send(Buffer.from(script));return;}
    res.json(session);
  });
  const controls=express.Router();
  controls.get('/codex/sessions/:id/interactions',(_req,res)=>res.json(session));
  controls.get('/codex/sessions/:id/queue',(_req,res)=>res.json(session));
  app.use('/api/apps',controls);
  const uw=express.Router();
  uw.get('/codex/sessions/:id',(_req,res)=>res.json(session));
  uw.get('/codex/sessions/:id/artifacts',(_req,res)=>res.json({items:session.items}));
  uw.get('/codex/sessions/:id/documents/:documentId/pages/:pageId',(_req,res)=>res.type('image/png').send(Buffer.from(script)));
  app.use('/api/uw',uw);
  for(const path of ['/api/bootstrap','/api/mobile/access','/api/mobile/admin','/api/settings'])app.get(path,(_req,res)=>res.json(secret));
  app.use('/_developer-preview/r/build-123',express.static(root,{setHeaders:setClientCacheHeaders}));
  app.use(express.static(root,{setHeaders:setClientCacheHeaders}));
  const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const address=server.address();if(!address||typeof address==='string')throw Error('port');
  cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));rmSync(root,{recursive:true,force:true});});
  const request=(path:string,headers:Record<string,string>={},method='GET')=>new Promise<{status:number;headers:IncomingHttpHeaders;body:Buffer}>((resolve,reject)=>{
    httpRequest({hostname:'127.0.0.1',port:address.port,path,headers,method},response=>{const chunks:Buffer[]=[];response.on('data',chunk=>chunks.push(Buffer.from(chunk)));response.on('end',()=>resolve({status:response.statusCode!,headers:response.headers,body:Buffer.concat(chunks)}));}).on('error',reject).end();
  });
  return {request,root};
}

it.each(['gzip','br'] as const)('compresses JS, CSS and session JSON with %s without changing their bytes or private cache policy',async encoding=>{
  const {request}=await fixture();
  for(const [path,expected] of [['/assets/app-AbCd123_.js',script],['/assets/app-Z9_yX8w7.css',css],[sessionPath,JSON.stringify(session)]]){
    const response=await request(path,{'Accept-Encoding':encoding,'X-Test-Paired':'yes'});
    expect(response.status).toBe(200);expect(response.headers['content-encoding']).toBe(encoding);
    expect(response.headers.vary).toMatch(/Accept-Encoding/i);
    expect((encoding==='gzip'?gunzipSync(response.body):brotliDecompressSync(response.body)).toString()).toBe(expected);
    expect(response.body.length).toBeLessThan(Buffer.byteLength(expected)/2);
    if(path.startsWith('/api/'))expect(response.headers['cache-control']).toBe('no-store');
  }
});

it.each([undefined,'identity','gzip;q=0, br;q=0, identity;q=1'])('respects identity negotiation %s and preserves cache variation',async encoding=>{
  const {request}=await fixture();
  const response=await request('/assets/app-AbCd123_.js',encoding?{'Accept-Encoding':encoding}:{});
  expect(response.headers['content-encoding']).toBeUndefined();expect(response.body.toString()).toBe(script);
  expect(response.headers.vary).toMatch(/Accept-Encoding/i);
});

it('keeps unauthorized and token-bearing responses uncompressed',async()=>{
  const {request}=await fixture();
  for(const path of [sessionPath,'/api/bootstrap','/api/mobile/access','/api/mobile/admin','/api/settings']){
    const response=await request(path,{'Accept-Encoding':'br, gzip'});
    expect(response.status).toBe(path===sessionPath?401:200);expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');expect(JSON.parse(response.body.toString())).toEqual(secret);
  }
});

it('excludes partial ranges, event streams and binary images/documents',async()=>{
  const {request}=await fixture();
  const range=await request('/assets/app-AbCd123_.js',{'Accept-Encoding':'br, gzip',Range:'bytes=0-19'});
  expect(range.status).toBe(206);expect(range.headers['content-encoding']).toBeUndefined();expect(range.body).toEqual(Buffer.from(script).subarray(0,20));
  for(const mode of ['sse','pdf','image']){
    const response=await request(sessionPath+'?mode='+mode,{'Accept-Encoding':'br, gzip','X-Test-Paired':'yes'});
    expect(response.headers['content-encoding']).toBeUndefined();expect(response.status).toBe(200);
  }
});

it('caches only hashed assets immutably and revalidates HTML and unhashed files',async()=>{
  const {request}=await fixture();
  const asset=await request('/assets/app-AbCd123_.js');expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  const assetAgain=await request('/assets/app-AbCd123_.js',{'If-None-Match':asset.headers.etag!});
  expect(assetAgain.status).toBe(304);expect(assetAgain.body.length).toBe(0);expect(assetAgain.headers.vary).toMatch(/Accept-Encoding/i);
  const head=await request('/assets/app-AbCd123_.js',{'Accept-Encoding':'br, gzip'},'HEAD');
  expect(head.status).toBe(200);expect(head.body.length).toBe(0);expect(head.headers['content-encoding']).toBeUndefined();expect(head.headers.vary).toMatch(/Accept-Encoding/i);
  for(const path of ['/index.html','/','/assets/plain.js','/app-AbCd123_.js']){
    const page=await request(path);expect(page.headers['cache-control']).toBe('no-cache');
    expect((await request(path,{'If-None-Match':page.headers.etag!})).status).toBe(304);
  }
});

it('keeps a hashed asset validator stable when an identical build changes only filesystem timestamps',async()=>{
  const {request,root}=await fixture();
  const first=await request('/assets/app-AbCd123_.js',{'Accept-Encoding':'gzip'});
  utimesSync(join(root,'assets','app-AbCd123_.js'),new Date('2030-01-01'),new Date('2030-01-01'));
  const next=await request('/assets/app-AbCd123_.js',{'Accept-Encoding':'gzip','If-None-Match':first.headers.etag!});
  expect(next.status).toBe(304);expect(next.headers.etag).toBe(first.headers.etag);expect(next.body.length).toBe(0);
});

it('compresses allowlisted controls inside a mounted router using the original request path',async()=>{
  const {request}=await fixture();
  for(const kind of ['interactions','queue']){
    const response=await request('/api/apps/codex/sessions/thread-fixture/'+kind+'?ignored=private',{'Accept-Encoding':'gzip'});
    expect(response.status).toBe(200);expect(response.headers['content-encoding']).toBe('gzip');
    expect(JSON.parse(gunzipSync(response.body).toString())).toEqual(session);expect(response.headers['cache-control']).toBe('no-store');
  }
});

it('compresses mounted UW conversations and artifact JSON while leaving document bytes untouched',async()=>{
  const {request}=await fixture();
  for(const suffix of ['','/artifacts']){
    const response=await request('/api/uw/codex/sessions/thread-fixture'+suffix,{'Accept-Encoding':'br'});
    expect(response.status).toBe(200);expect(response.headers['content-encoding']).toBe('br');
    expect(JSON.parse(brotliDecompressSync(response.body).toString())).toEqual(suffix?{items:session.items}:session);
    expect(response.headers['cache-control']).toBe('no-store');expect(response.headers.vary).toMatch(/Accept-Encoding/i);
  }
  const image=await request('/api/uw/codex/sessions/thread-fixture/documents/document-fixture/pages/1',{'Accept-Encoding':'br'});
  expect(image.headers['content-encoding']).toBeUndefined();expect(image.body.toString()).toBe(script);
});

// Preview routes retain their prefix in originalUrl, even inside a mounted router.
it.each(['gzip','br'] as const)('compresses preview editor code, styles and fonts with %s',async encoding=>{
  const {request}=await fixture();
  for(const [name,expected] of [['app-AbCd123_.js',script],['app-Z9_yX8w7.css',css],['font-AbCd123_.ttf',script]]){
    const path='/_developer-preview/r/build-123/assets/'+name;
    const response=await request(path,{'Accept-Encoding':encoding});
    expect(response.status).toBe(200);expect(response.headers['content-encoding']).toBe(encoding);
    expect((encoding==='gzip'?gunzipSync(response.body):brotliDecompressSync(response.body)).toString()).toBe(expected);
    expect(response.headers['cache-control']).toContain('immutable');
    const unchanged=await request(path,{'If-None-Match':response.headers.etag!});
    expect(unchanged.status).toBe(304);expect(unchanged.headers.vary).toMatch(/Accept-Encoding/i);
  }
});
