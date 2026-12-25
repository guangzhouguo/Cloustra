import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
test('localized desktop branding keeps QR fetch, JSONP polling and HTTP identity valid',async()=>{
 const root=fileURLToPath(new URL('../../../',import.meta.url));
 if(!existsSync(join(root,'native/desktop/generated/direct-mux.mjs'))||!existsSync(join(root,'native/desktop/generated/transport.js')))
  await promisify(execFile)(process.execPath,[join(root,'scripts/prepare-desktop-browser.mjs')],{cwd:root,timeout:30000});
 const dir=await mkdtemp(join(tmpdir(),'cloustra-user-agent-')),seen=[];
 const server=createServer((req,res)=>{
  const ua=req.headers['user-agent']??'';seen.push({path:req.url,ua});
  if(req.url==='/qr'||req.url==='/poll'){
   if(/[^\x20-\x7e]/.test(ua)){res.writeHead(408);res.end();return;}
   res.setHeader('Content-Type',req.url==='/qr'?'application/json':'text/javascript');res.end(req.url==='/qr'?'{}':'qrResult({state:"pending"})');return;
  }
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Original login</title>');
 });server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin=`http://127.0.0.1:${server.address().port}/`,config=join(dir,'config.json');await writeFile(config,JSON.stringify({profile:join(dir,'profile'),origin}),{mode:0o600});
 const env={...process.env};for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[name];let child,timer;
 try{
  child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./user-agent-driver.mjs',import.meta.url)),config],{env,stdio:['ignore','pipe','pipe']});timer=setTimeout(()=>child.kill(),25000);let stdout='',stderr='';child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr=(stderr+v).slice(-3000));const [code]=await once(child,'exit');assert.equal(code,0,stderr);
  const output=stdout.split('\n').map(line=>{try{return JSON.parse(line)}catch{return null}}).find(v=>v?.result)?.result;assert.ok(output,'Native result missing: '+stderr);
  assert.equal(output.qrStatus,200,'QR API rejected the localized browser HTTP header');assert.equal(output.polling,true,'JSONP QR status polling must run in the original page');
  assert.equal(output.displayName,'云舱 Cloustra·开发版');
  assert.ok(output.ua.includes('Chrome/'+output.chrome));assert.ok(output.ua.includes('Electron/'+output.electron));
  assert.match(output.ua,/Cloustra/);assert.match(output.ua,/Chrome\/[\d.]+/);assert.match(output.ua,/Electron\/[\d.]+/);assert.doesNotMatch(output.ua,/[^\x20-\x7e]/);
  for(const req of seen.filter(v=>['/qr','/poll'].includes(v.path)))assert.doesNotMatch(req.ua,/[^\x20-\x7e]/);
 }finally{clearTimeout(timer);if(child?.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
