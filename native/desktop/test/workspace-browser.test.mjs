import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
test('real native views preserve same-device scope, drafts and popup ownership',{timeout:35000},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'cloustra-workspace-browser-'));
 let bootstrapRequests=0;
 const seen=new Set();
 let networkUp=false,peerUp=false;
 const control=createServer((req,res)=>{
  if(req.url==='/restore-peer'){peerUp=true;res.end();return;}
  if(req.url.startsWith('/computers/22222222-')&&!peerUp){res.writeHead(503,{'Content-Type':'text/html'});res.end('offline');return;}
  if(req.url==='/restore-network'){networkUp=true;res.end();return;}
  if(req.url==='/probe-count'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(bootstrapRequests));return;}
  const fault=new URL(req.url,'http://fixture').searchParams.get('fault');
  if(fault==='network'&&!networkUp){req.socket.destroy();return;}
  if(fault==='http'&&!seen.has(req.url)){
   seen.add(req.url);
   res.writeHead(503,{'Content-Type':'text/html'});res.end('temporarily offline');return;
  }
  const bootstrap=req.url.endsWith('/api/bootstrap');if(bootstrap)bootstrapRequests++;
  res.setHeader('Content-Type',bootstrap?'application/json':'text/html');res.end(bootstrap?'{"csrfToken":"fixture"}':'<!doctype html><title>Controlled workbench</title>Workbench');
 });
 const site=createServer(async(req,res)=>{const data=[];for await(const part of req)data.push(part);res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Scoped website</title><input><p>'+Buffer.concat(data).toString('utf8').replace(/[<>]/g,'')+'</p>');});
 let child,timer;
 try{
  control.listen(0,'127.0.0.1');site.listen(0,'127.0.0.1');await Promise.all([once(control,'listening'),once(site,'listening')]);
  const config=join(directory,'config.json');await writeFile(config,JSON.stringify({profile:join(directory,'profile'),origin:`http://127.0.0.1:${control.address().port}/`,site:`http://127.0.0.1:${site.address().port}/`}),{mode:0o600});
  const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];
  child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./workspace-browser-driver.mjs',import.meta.url)),config],{env,stdio:['ignore','pipe','pipe']});timer=setTimeout(()=>child.kill(),30000);
  let output='',errors='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>errors=(errors+d).slice(-4000));
  const [code]=await once(child,'exit');assert.equal(code,0,errors+'\n'+output.slice(-1500));
  const result=output.split('\n').map(line=>{try{return JSON.parse(line).result;}catch{return null;}}).find(Boolean);
  assert.ok(result,errors+"\n"+output);for(const flag of ['separateViews','formStateRetained','popupsBoundToSource','nativePostOpener','closeStaysInScope'])assert.equal(result[flag],true,flag);
 }finally{clearTimeout(timer);child?.kill();control.closeAllConnections();site.closeAllConnections();await Promise.all([new Promise(r=>control.close(r)),new Promise(r=>site.close(r))]);await rm(directory,{recursive:true,force:true});}
});
