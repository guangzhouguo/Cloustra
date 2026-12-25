import express from 'express';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {DeveloperVersions} from '../src/server/developer-versions';
import {previewFiles} from '../src/server/developer-routes';

it.each(['.local','.local/development'])('serves preview assets from %s without exposing hidden files',async dataPath=>{
 const root=mkdtempSync(join(tmpdir(),'preview-http-'));
 const client=join(root,'dist/client');mkdirSync(join(client,'assets'),{recursive:true});
 writeFileSync(join(client,'build-info.json'),JSON.stringify({format:1,application:'mac-butler',version:'0.1.0',buildId:'test-build',builtAt:'2026-10-15T00:00:00.000Z',revision:null,apiVersion:1}));
 writeFileSync(join(client,'index.html'),'<script type="module" src="./assets/main.js"></script>');
 writeFileSync(join(client,'assets/main.js'),'window.previewLoaded=true;');
 writeFileSync(join(client,'assets/style.css'),'body{color:red}');
 writeFileSync(join(client,'assets/frame-AbCd123_.js'),'window.editorLoaded=true;');
 writeFileSync(join(client,'office-cache-sw.js'),'// public editor cache');
 const versions=new DeveloperVersions({allowed:true,projectRoot:root,dataDir:join(root,dataPath)});
 versions.capture();versions.select('test-build');versions.enable(true);
 const app=express();app.use('/_developer-preview',previewFiles(versions));
 const server=createServer(app);
 try{
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address||typeof address==='string')throw Error('Missing test port');
  const base=`http://127.0.0.1:${address.port}/_developer-preview/r/test-build/`;
  const page=await fetch(base);expect(page.status).toBe(200);expect(page.headers.get('cache-control')).toBe('no-store');
  const hashed=await fetch(new URL('assets/frame-AbCd123_.js',base));expect(hashed.headers.get('cache-control')).toContain('immutable');
  const worker=await fetch(new URL('office-cache-sw.js',base));expect(worker.status).toBe(200);expect(worker.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  const js=await fetch(new URL('assets/main.js',page.url));expect(js.status).toBe(200);
  expect(js.headers.get('content-type')).toMatch(/javascript/);expect(await js.text()).toBe('window.previewLoaded=true;');
  const css=await fetch(new URL('assets/style.css',base));expect(css.status).toBe(200);expect(css.headers.get('content-type')).toContain('text/css');
  writeFileSync(join(root,dataPath,'developer-previews/test-build/.secret'),'private');
  for(const path of ['.secret','snapshot.json','assets/missing.js'])expect((await fetch(new URL(path,base))).status).toBe(404);
  versions.enable(false);expect((await fetch(new URL('assets/main.js',base))).status).toBe(409);
  expect((await fetch(new URL('assets/frame-AbCd123_.js',base))).status).toBe(409);
  expect((await fetch(new URL('office-cache-sw.js',base))).status).toBe(409);
 }finally{
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  rmSync(root,{recursive:true,force:true});
 }
});
