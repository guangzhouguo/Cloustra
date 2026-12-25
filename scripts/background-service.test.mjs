import {stageRuntimeTooling} from '../tests/helpers/runtime-tooling.mjs';
import {test} from 'vitest';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,mkdirSync,cpSync,writeFileSync,readFileSync,rmSync,symlinkSync,realpathSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
const execute=promisify(execFile);
async function fixture({shutdownDelayMs=0}={}){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'cloustra lifecycle ')));
 mkdirSync(join(root,'scripts'));mkdirSync(join(root,'dist/server/server'),{recursive:true});
 symlinkSync(resolve('node_modules'),join(root,'node_modules'));writeFileSync(join(root,'package.json'),'{"type":"module"}');
 for(const file of ['lifecycle.mjs','release-lib.mjs','codex-connection-paths.mjs'])cpSync(resolve('scripts',file),join(root,'scripts',file));
 stageRuntimeTooling(root);
 const release={format:1,application:'mac-butler',version:'1.2.3',buildId:'dev-test',builtAt:'2026-10-26T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'development',tag:null};
 writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify(release));
 writeFileSync(join(root,'dist/server/server/index.js'),`import {createServer} from 'node:http';createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local',launchId:process.env.MAC_BUTLER_LAUNCH_ID}));}).listen(Number(process.env.MAC_BUTLER_PORT),'127.0.0.1');process.once('SIGTERM',()=>setTimeout(()=>process.exit(0),${shutdownDelayMs}));`);
 const reserver=createServer();await new Promise(r=>reserver.listen(0,'127.0.0.1',r));const port=reserver.address().port;await new Promise(r=>reserver.close(r));
 const env={...process.env,BUTLER_DEV_PORT:String(port),MAC_BUTLER_CODEX_BRIDGE_DIR:''};
 const run=(action,extraEnv={})=>execute(process.execPath,[join(root,'scripts/lifecycle.mjs'),action],{cwd:root,env:{...env,...extraEnv},timeout:30000});
 const record=()=>JSON.parse(readFileSync(join(root,'.local/development/server-process.json'),'utf8'));
 return{root,port,run,record,cleanup:async()=>{try{await run('stop');}finally{rmSync(root,{recursive:true,force:true});}}};
}
test('ensure restores an exited process, serializes concurrent starts, and respects explicit stop until start',async()=>{
 const f=await fixture();try{
  await f.run('start');const first=f.record();
  await f.run('ensure');assert.equal(f.record().pid,first.pid);
  process.kill(first.pid,'SIGTERM');for(let i=0;i<100;i++){try{process.kill(first.pid,0);await new Promise(r=>setTimeout(r,20));}catch{break;}}
  await Promise.all([f.run('ensure'),f.run('ensure')]);const restored=f.record();assert.notEqual(restored.pid,first.pid);
  await f.run('stop');await f.run('ensure');assert.ok(!existsSync(join(f.root,'.local/development/server.pid')));
  await f.run('start');assert.ok(f.record().pid>1);
 }finally{await f.cleanup();}
});
test('stop waits for a healthy owned backend to finish a slow graceful shutdown',async()=>{
 const f=await fixture({shutdownDelayMs:12000});
 try{
  await f.run('start');
  await f.run('stop');
  assert.equal(existsSync(join(f.root,'.local/development/server-process.json')),false);
  await f.run('ensure');
  await assert.rejects(fetch(`http://127.0.0.1:${f.port}/api/health`));
 }finally{await f.cleanup();}
},40000);
test('unattended health check makes no writes to a host being backed up',async()=>{
 const f=await fixture(),data=join(f.root,'.local/development'),gate=data+' Updates';
 try{
  mkdirSync(data,{recursive:true});mkdirSync(gate,{recursive:true});
  writeFileSync(join(gate,'active.json'),JSON.stringify({phase:'validating'}));
  const result=await f.run('ensure');
  assert.equal(existsSync(join(data,'lifecycle.sqlite')),false);
  assert.equal(existsSync(join(data,'server-process.json')),false);
  assert.equal(result.stdout,'');
 }finally{await f.cleanup();}
});
test('ensure never takes over an occupied port or terminates its server',async()=>{
 const f=await fixture();const other=createServer((req,res)=>res.end('other application'));
 try{
  await new Promise(r=>other.listen(f.port,'127.0.0.1',r));await assert.rejects(f.run('ensure'),/已有服务/);
  assert.equal(await(await fetch(`http://127.0.0.1:${f.port}`)).text(),'other application');
  assert.ok(!existsSync(join(f.root,'.local/development/server-process.json')));
 }finally{await new Promise(r=>other.close(r));await f.cleanup();}
});
test('launchd definition uses absolute arguments, preserves the development identity and rejects mismatched builds',async()=>{
 const {serviceDefinition}=await import('./background-service.mjs');const f=await fixture();try{
  mkdirSync(join(f.root,'dist/client'),{recursive:true});cpSync(join(f.root,'dist/server/release-info.json'),join(f.root,'dist/client/release-info.json'));
  const definition=serviceDefinition({root:f.root,home:f.root,node:process.execPath});
  assert.equal(definition.Label,'local.cloustra.development.background');assert.equal(definition.KeepAlive,true);assert.equal(definition.RunAtLoad,true);assert.equal(definition.ThrottleInterval,10);
  assert.deepEqual(definition.ProgramArguments,[process.execPath,join(f.root,'scripts/background-service.mjs'),'run']);
  assert.equal(definition.ProcessType,'Interactive');
  assert.equal(definition.WorkingDirectory,f.root);assert.equal(definition.EnvironmentVariables.BUTLER_DEV_PORT,'4327');
  assert.ok(!('NODE_OPTIONS' in definition.EnvironmentVariables));assert.ok(!('MAC_BUTLER_DATA_DIR' in definition.EnvironmentVariables));
  const release=JSON.parse(readFileSync(join(f.root,'dist/client/release-info.json'),'utf8'));release.buildId='different';writeFileSync(join(f.root,'dist/client/release-info.json'),JSON.stringify(release));
  assert.throws(()=>serviceDefinition({root:f.root,home:f.root,node:process.execPath}),/前后端/);
 }finally{await f.cleanup();}
});
test('rejects a loaded launchd job that differs from the owned plist, including unknown output',async()=>{
 const {assertLoadedAgent}=await import('./background-service.mjs');
 const definition={Label:'local.cloustra.development.background',ProgramArguments:['/runtime/node','/work/scripts/background-service.mjs','run'],WorkingDirectory:'/work'};
 const file='/home/Library/LaunchAgents/local.cloustra.development.background.plist';
 const output=`gui/501/local.cloustra.development.background = {\n\tpath = ${file}\n\tprogram = /runtime/node\n\targuments = {\n\t\t/runtime/node\n\t\t/work/scripts/background-service.mjs\n\t\trun\n\t}\n\tworking directory = /work\n}`;
 assert.doesNotThrow(()=>assertLoadedAgent(output,definition,file));
 for(const altered of [output.replace('/runtime/node','/foreign/node'),output.replace('working directory = /work','working directory = /foreign'),output.replace(file,'/foreign/job.plist'),output.replace('\t\trun','\t\tother'),'',output+'\n\tprogram = /foreign'])assert.throws(()=>assertLoadedAgent(altered,definition,file),/身份/);
});

test('uses the same process identity when the desktop and launchd have different locales',async()=>{
 const f=await fixture();try{
  await f.run('start',{LANG:'en_US.UTF-8',LC_ALL:'C'});const original=f.record();
  await f.run('ensure',{LANG:'zh_CN.UTF-8',LC_ALL:'zh_CN.UTF-8'});assert.equal(f.record().pid,original.pid);
 }finally{await f.cleanup();}
});
