import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,symlinkSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {secureDirectory} from '../../../src/shared/private-files.mjs';
import {stageRuntimeTooling} from '../../../tests/helpers/runtime-tooling.mjs';

test('Windows launcher waits for a slow owned startup and retains its authenticated lifecycle', {skip:process.platform!=='win32',timeout:75000},async()=>{
 const root=mkdtempSync(join(tmpdir(),'cloustra-slow-start-'));secureDirectory(root);
 const probe=createServer();await new Promise(done=>probe.listen(0,'127.0.0.1',done));const port=probe.address().port;await new Promise(done=>probe.close(done));
 for(const file of ['scripts/lifecycle.mjs','scripts/release-lib.mjs','scripts/codex-connection-paths.mjs']){const target=join(root,file);mkdirSync(dirname(target),{recursive:true});copyFileSync(resolve(file),target);}
 stageRuntimeTooling(root);symlinkSync(resolve('node_modules'),join(root,'node_modules'),'junction');
 mkdirSync(join(root,'dist/server/server'),{recursive:true});writeFileSync(join(root,'package.json'),'{"type":"module"}');
 writeFileSync(join(root,'dist/server/server/index.js'),`import{createServer}from'node:http';
 let healthRequests=0;const server=createServer((req,res)=>{
  if(req.url==='/api/health'&&++healthRequests===1){req.socket.destroy();return;}
  if(req.url==='/api/host/shutdown'&&req.headers['x-butler-launch-id']===process.env.MAC_BUTLER_LAUNCH_ID){res.end('{}');server.close(()=>process.exit(0));return;}
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local',launchId:process.env.MAC_BUTLER_LAUNCH_ID}));
 });setTimeout(()=>server.listen(Number(process.env.MAC_BUTLER_PORT),'127.0.0.1'),25000);`);
 const env={...process.env,MAC_BUTLER_PORT:String(port),MAC_BUTLER_DATA_DIR:join(root,'data')};delete env.NODE_OPTIONS;delete env.NODE_PATH;
 const command=action=>promisify(execFile)(process.execPath,[join(root,'scripts/lifecycle.mjs'),action],{cwd:root,env,windowsHide:true,timeout:60000});
 try{
  try{await command('start');}catch(error){
   const observed=await fetch('http://127.0.0.1:'+port+'/api/health').then(r=>r.json()).catch(()=>null);
   const recorded=JSON.parse(readFileSync(join(root,'data/server-process.json'),'utf8'));
   error.message+='\nFixture health: '+JSON.stringify({observed,recordedLaunch:recorded.launchId});throw error;
  }
  const identity=JSON.parse(readFileSync(join(root,'data/server-process.json'),'utf8'));
  assert.equal((await(await fetch('http://127.0.0.1:'+port+'/api/health')).json()).launchId,identity.launchId);
  await command('start');assert.equal(JSON.parse(readFileSync(join(root,'data/server-process.json'),'utf8')).pid,identity.pid);
 }finally{
  // Even the old launcher's premature failure must leave no fixture process.
  const deadline=Date.now()+30000;while(Date.now()<deadline){try{await fetch('http://127.0.0.1:'+port+'/api/health');break;}catch{await new Promise(done=>setTimeout(done,500));}}
  await command('stop');rmSync(root,{recursive:true,force:true,maxRetries:5});
 }
});
