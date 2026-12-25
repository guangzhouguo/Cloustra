import {afterEach,expect,it,vi} from 'vitest';
import express from 'express';
import {createServer,type Server} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DeveloperVersions} from '../src/server/developer-versions';
import {developerRoutes,previewFiles} from '../src/server/developer-routes';
const roots:string[]=[],servers:Server[]=[];
afterEach(async()=>{vi.unstubAllGlobals();for(const s of servers.splice(0)){s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}for(const p of roots.splice(0))rmSync(p,{recursive:true,force:true});});
const info=(buildId:string)=>({format:1,application:'mac-butler',version:'0.1.0',buildId,builtAt:'2026-10-17T00:00:00.000Z',revision:null,apiVersion:1});
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'latest-preview-http-'));roots.push(root);const client=join(root,'dist/client');mkdirSync(join(client,'assets'),{recursive:true});
 const build=(id:string)=>{writeFileSync(join(client,'build-info.json'),JSON.stringify(info(id)));writeFileSync(join(client,'index.html'),'<html><head><script src="/assets/app.js"></script><link href="./assets/app.css" rel="stylesheet"></head></html>');writeFileSync(join(client,'office.html'),`<html><head><script src="/assets/office-${id}.js"></script><link href="./assets/app.css" rel="stylesheet"></head><body>office-${id}</body></html>`);writeFileSync(join(client,`assets/office-${id}.js`),id);writeFileSync(join(client,'assets/app.js'),id);writeFileSync(join(client,'assets/app.css'),`/* ${id} */`);};
 build('first');const versions=new DeveloperVersions({allowed:true,projectRoot:root,dataDir:join(root,'data')});versions.latest();
 const app=express();app.use((req,res,next)=>{res.locals.accessMode=req.header('X-Test-Remote')?'public':'local';next();});
 app.use('/api/developer',developerRoutes(versions,{status:()=>({url:'https://old.example/'}),previewConnection:async()=>({url:'https://preview.example/',note:'configured'})} as any));
 app.use('/_developer-preview',previewFiles(versions));const server=createServer(app);servers.push(server);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 return {base:`http://127.0.0.1:${(server.address() as {port:number}).port}`,versions,build};
}
it('keeps the daily URL fixed across builds while pinning its assets and preserving legacy gateway readiness',async()=>{
 const f=await fixture(),url=f.base+'/_developer-preview/?app=codex';
 for(const id of ['first','second']){
  if(id==='second'){f.build(id);f.versions.latest();}
  const response=await fetch(url,{redirect:'manual'}),html=await response.text();
  expect(response.status).toBe(200);expect(response.url).toBe(url);expect(response.headers.get('location')).toBeNull();expect(response.headers.get('cache-control')).toBe('no-store');
  expect(html).toContain(`src="/_developer-preview/r/${id}/assets/app.js"`);
  expect(html).toContain(`href="/_developer-preview/r/${id}/assets/app.css"`);
  expect(html).toContain(`<meta name="butler-client-base" content="/_developer-preview/r/${id}">`);
  const probe=await fetch(url,{method:'HEAD',redirect:'manual'});
  expect(probe.status).toBe(302);expect(probe.headers.get('location')).toBe(`/_developer-preview/r/${id}/?app=codex`);
 }
});
it('updates selection in one local action, redirects old documents, and never substitutes new assets for old assets',async()=>{
 const f=await fixture();f.build('second');
 const remote=await fetch(f.base+'/api/developer/latest',{method:'POST',headers:{'Content-Type':'application/json','X-Test-Remote':'1'},body:'{}'});expect(remote.status).toBe(403);expect(f.versions.status().selected).toBe('first');
 const latest=await fetch(f.base+'/api/developer/latest',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
 expect(latest.status).toBe(200);expect(await latest.json()).toMatchObject({enabled:true,selected:'second',releases:[{buildId:'second'}]});
 const old=await fetch(f.base+'/_developer-preview/r/first/?app=codex',{redirect:'manual'});
 expect(old.status).toBe(302);expect(old.headers.get('location')).toBe('/_developer-preview/?app=codex');expect(old.headers.get('cache-control')).toBe('no-store');
 expect((await fetch(f.base+'/_developer-preview/r/first/assets/app.js')).status).toBe(404);
 const current=await fetch(f.base+'/_developer-preview/r/first/?app=codex');expect(current.url).toBe(f.base+'/_developer-preview/?app=codex');expect(await current.text()).toContain('/r/second/assets/app.js');
 expect(await (await fetch(f.base+'/_developer-preview/r/second/assets/app.js')).text()).toBe('second');
});
it('reports the actual mobile build separately from the legacy public build',async()=>{
 const f=await fixture(),nativeFetch=globalThis.fetch;
 vi.stubGlobal('fetch',async(url:any,init:any)=>{
  const value=String(url);
  if(value==='https://preview.example/build-info.json')return Response.json(info('first'));
  if(value.startsWith('https://old.example/'))return Response.json(info('legacy'));
  return nativeFetch(url,init);
 });
 const value=await (await nativeFetch(f.base+'/api/developer/status')).json();
 expect(value.previewBuild.buildId).toBe('first');expect(value.published.buildId).toBe('legacy');expect(value.previewUrl).toBe('https://preview.example/');
 vi.stubGlobal('fetch',async(url:any,init:any)=>String(url).startsWith('https:')?new Response('<html>offline</html>',{headers:{'Content-Type':'text/html'}}):nativeFetch(url,init));
 expect((await (await nativeFetch(f.base+'/api/developer/status')).json()).previewBuild).toBeNull();
});
it('opens an Office document from an old parent after snapshot cleanup, preserving Session identity and pinning new assets',async()=>{
 const f=await fixture(),query='?officeSession=11111111-1111-4111-8111-111111111111&theme=dark';
 f.build('second');f.versions.latest();
 const old=f.base+'/_developer-preview/r/first/office.html'+query;
 const redirect=await fetch(old,{redirect:'manual'});expect(redirect.status).toBe(302);
 expect(redirect.headers.get('location')).toBe('/_developer-preview/office.html'+query);
 expect(redirect.headers.get('cache-control')).toBe('no-store');
 const current=await fetch(old),html=await current.text();expect(current.status).toBe(200);
 expect(current.url).toBe(f.base+'/_developer-preview/office.html'+query);
 expect(html).toContain('office-second');expect(html).toContain('src="/_developer-preview/r/second/assets/office-second.js"');
 expect(html).toContain('href="/_developer-preview/r/second/assets/app.css"');expect(html).toContain('<meta name="butler-client-base" content="/_developer-preview/r/second">');
 expect((await fetch(f.base+'/_developer-preview/r/first/assets/office-first.js')).status).toBe(404);
 expect((await fetch(f.base+'/_developer-preview/r/first/missing.html')).status).toBe(404);
 f.versions.enable(false);expect((await fetch(old)).status).toBe(409);
 expect((await fetch(f.base+'/_developer-preview/office.html'+query)).status).toBe(409);
});
