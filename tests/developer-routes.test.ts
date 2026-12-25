import {afterEach,expect,it} from 'vitest';
import express from 'express';
import {createServer,type Server} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DeveloperVersions} from '../src/server/developer-versions';
import {previewFiles} from '../src/server/developer-routes';

const roots:string[]=[],servers:Server[]=[];
afterEach(async()=>{
 for(const server of servers.splice(0)){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
 for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});
});
it('serves preview scripts and styles from the actual hidden runtime directory without exposing private files',async()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-preview-http-'));roots.push(root);
 const client=join(root,'dist/client');mkdirSync(join(client,'assets'),{recursive:true});
 const dataDir=join(root,'.local/development');mkdirSync(dataDir,{recursive:true});
 writeFileSync(join(client,'build-info.json'),JSON.stringify({format:1,application:'mac-butler',apiVersion:1,version:'0.1.0',buildId:'build-http',revision:null,builtAt:'2026-10-16T00:00:00.000Z'}));
 writeFileSync(join(client,'index.html'),'<script src="/assets/app.js"></script><link rel="stylesheet" href="/assets/app.css">');
 writeFileSync(join(client,'assets/app.js'),'window.previewLoaded=true;');
 writeFileSync(join(client,'assets/app.css'),'body{color:green}');
 mkdirSync(join(client,'tools/direct-download/1'),{recursive:true});
 writeFileSync(join(client,'tools/direct-download/1/worker.js'),'self.addEventListener("fetch",()=>{});');
 writeFileSync(join(client,'tools/direct-download/1/bridge.html'),'<p>Download bridge</p>');
 const runner='tools/visualization/1';
 mkdirSync(join(client,runner),{recursive:true});
 writeFileSync(join(client,runner,'index.html'),'<title>HTML preview</title>');
 writeFileSync(join(client,runner,'lucide.min.js'),'window.lucide={}');
 const versions=new DeveloperVersions({allowed:true,projectRoot:root,dataDir});versions.capture();versions.select('build-http');versions.enable(true);
 const app=express();app.use('/_developer-preview',previewFiles(versions));
 const server=createServer(app);servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/_developer-preview/r/build-http`;
 const index=await fetch(base+'/');expect(index.status).toBe(200);expect(await index.text()).toContain('/_developer-preview/r/build-http/assets/app.js');
 for(const [file,mime,content] of [['app.js','javascript','window.previewLoaded=true;'],['app.css','text/css','body{color:green}']]){
  const response=await fetch(base+'/assets/'+file);expect(response.status).toBe(200);expect(response.headers.get('content-type')).toContain(mime);expect(await response.text()).toBe(content);
  expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  expect((await fetch(base+'/assets/'+file,{method:'HEAD'})).status).toBe(200);
 }
 for(const file of ['snapshot.json','.env','assets/.private'])expect((await fetch(base+'/'+file)).status).toBe(404);
 for(const [file,mime,content] of [['worker.js','javascript','self.addEventListener("fetch",()=>{});'],['bridge.html','text/html','<p>Download bridge</p>']]){
  const response=await fetch(base+'/tools/direct-download/1/'+file);expect(response.status).toBe(200);expect(response.headers.get('content-type')).toContain(mime);expect(await response.text()).toBe(content);
 }
 for(const [file,content] of [['index.html','<title>HTML preview</title>'],['lucide.min.js','window.lucide={}']]){
  const response=await fetch(base+'/'+runner+'/'+file);
  expect(response.status).toBe(200);expect(await response.text()).toBe(content);
 }
 versions.enable(false);expect((await fetch(base+'/assets/app.js')).status).toBe(409);
});

it('refreshes latest snapshot documents and rejects deleted version assets',async()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-preview-cache-'));roots.push(root);
 const client=join(root,'dist/client');mkdirSync(join(client,'assets'),{recursive:true});
 const dataDir=join(root,'.local/development');mkdirSync(dataDir,{recursive:true});
 const versions=new DeveloperVersions({allowed:true,projectRoot:root,dataDir});
 for(const id of ['first','second']){
  writeFileSync(join(client,'build-info.json'),JSON.stringify({format:1,application:'mac-butler',apiVersion:1,version:'0.1.0',buildId:id,revision:null,builtAt:'2026-10-16T00:00:00.000Z'}));
  writeFileSync(join(client,'index.html'),'<script src="/assets/app.js"></script>');
  writeFileSync(join(client,'assets/app.js'),`window.version="${id}";`);
  writeFileSync(join(client,'assets/help.html'),'<p>Help</p>');
  mkdirSync(join(client,'tools/direct-download/1'),{recursive:true});
  for(const name of ['worker.js','bridge.html'])writeFileSync(join(client,'tools/direct-download/1',name),id+name);
  versions.capture();
 }
 versions.select('second');versions.enable(true);
 const app=express();app.use('/_developer-preview',previewFiles(versions));
 const server=createServer(app);servers.push(server);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/_developer-preview`;
 for(const id of ['second']){
  versions.select(id);
  const entry=await fetch(base+'/',{redirect:'manual'});
  expect(entry.status).toBe(200);expect(entry.headers.get('location')).toBeNull();expect(entry.headers.get('cache-control')).toBe('no-store');
  expect(await entry.text()).toContain(`/_developer-preview/r/${id}/assets/app.js`);
  for(const suffix of ['/','/index.html','/build-info.json','/assets/help.html']){
   const response=await fetch(`${base}/r/${id}${suffix}`);expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('no-store');
  }
 }
 for(const id of ['second']){
  const response=await fetch(`${base}/r/${id}/assets/app.js`);expect(await response.text()).toBe(`window.version="${id}";`);
  const head=await fetch(`${base}/r/${id}/assets/app.js`,{method:'HEAD'});expect(head.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
 }
 for(const suffix of ['/r/first/assets/app.js','/r/second/assets/missing.js','/r/missing/assets/app.js']){
  const response=await fetch(base+suffix);expect(response.status).toBe(404);expect(response.headers.get('cache-control')).toBe('no-store');
 }
 for(const name of ['worker.js','bridge.html']){
  const response=await fetch(`${base}/r/first/tools/direct-download/1/${name}`);
  expect(response.status).toBe(200);expect(await response.text()).toBe('first'+name);
  expect((await fetch(`${base}/r/missing/tools/direct-download/1/${name}`)).status).toBe(404);
 }
 versions.enable(false);
 for(const suffix of ['/','/r/second/','/r/second/assets/app.js','/r/first/tools/direct-download/1/worker.js']){
  const response=await fetch(base+suffix);expect(response.status).toBe(409);expect(response.headers.get('cache-control')).toBe('no-store');
 }
});
