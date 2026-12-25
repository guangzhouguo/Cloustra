import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import {randomUUID} from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import {createServer as createHttpServer} from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {promisify} from 'node:util';

const source = dirname(fileURLToPath(import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}
function fixture(port, environment = {}) {
  assert.ok(existsSync(join(source, 'lifecycle.mjs')), 'Lifecycle launcher must exist');
  const root = mkdtempSync(join(tmpdir(), 'mac-butler-launcher-'));
  mkdirSync(join(root, 'scripts'));
  for(const helper of ['native/desktop/updates/independent-process.mjs','src/shared/private-files.mjs','scripts/lib/windows-process.mjs']){
  mkdirSync(dirname(join(root, helper)), {recursive: true});
  cpSync(join(source, '..', helper), join(root, helper));
  }
  for(const file of ['lifecycle.mjs','release-lib.mjs','codex-connection-paths.mjs'])cpSync(join(source,file),join(root,'scripts',file));
  symlinkSync(join(source,'../node_modules'),join(root,'node_modules'));
  mkdirSync(join(root, 'dist/server/server'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'dist/server/server/index.js'), `import {createServer} from 'node:http';
const server=createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local',launchId:process.env.MAC_BUTLER_LAUNCH_ID}));});
server.listen(Number(process.env.MAC_BUTLER_PORT),'127.0.0.1');
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`);
  const command = action => new Promise(resolve => {
    const child = spawn(process.execPath, [join(root, 'scripts/lifecycle.mjs'), action], {
      env: { ...process.env, MAC_BUTLER_PORT: String(port), NODE_OPTIONS: '', ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = ''; child.stdout.on('data', data => output += data); child.stderr.on('data', data => output += data);
    child.on('close', code => resolve({ code, output }));
  });
  return { root, command, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const userManager=process.platform==='linux'&&existsSync(join(process.env.XDG_RUNTIME_DIR||`/run/user/${process.getuid?.()}`,'systemd/private'));
test('the host still serves its recorded identity after the service that started it exits',{skip:!userManager},async()=>{
  const port=await freePort(), f=fixture(port);
  try{
    await promisify(execFile)('/usr/bin/systemd-run',['--user','--quiet','--collect','--wait','--setenv=MAC_BUTLER_PORT','--',process.execPath,join(f.root,'scripts/lifecycle.mjs'),'start'],{env:{...process.env,MAC_BUTLER_PORT:String(port)}});
    const identity=JSON.parse(readFileSync(join(f.root,'.local/server-process.json'),'utf8'));
    const response=await fetch(`http://127.0.0.1:${port}/api/health`,{signal:AbortSignal.timeout(2000)});
    assert.equal((await response.json()).launchId,identity.launchId);
    assert.match(readFileSync(`/proc/${identity.pid}/cgroup`,'utf8'),/cloustra-host-[\da-f-]+\.scope/);
  }finally{await f.command('stop');f.cleanup();}
});

test('an existing forking host service retains its configured main PID',{skip:!userManager},async()=>{
  const port=await freePort(), f=fixture(port);
  const unit='cloustra-test-host-'+randomUUID()+'.service',pidFile=join(f.root,'.local/server.pid');
  try{
    await promisify(execFile)('/usr/bin/systemd-run',['--user','--quiet','--collect','--unit='+unit,'--service-type=forking','--property=PIDFile='+pidFile,'--setenv=MAC_BUTLER_PORT','--',process.execPath,join(f.root,'scripts/lifecycle.mjs'),'start'],{env:{...process.env,MAC_BUTLER_PORT:String(port)}});
    const {stdout}=await promisify(execFile)('/usr/bin/systemctl',['--user','show',unit,'--property=MainPID','--value']);
    assert.equal(stdout.trim(),readFileSync(pidFile,'utf8'));
  }finally{await f.command('stop');f.cleanup();}
});

test('detached server stays healthy, repeated start preserves its PID, and stop terminates only that server', async () => {
  const port = await freePort(); const f = fixture(port);
  try {
    const start = await f.command('start'); assert.equal(start.code, 0, start.output);
    const pid = readFileSync(join(f.root, '.local/server.pid'), 'utf8');
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).app, 'mac-butler');
    const again = await f.command('start'); assert.equal(again.code, 0, again.output);
    assert.equal(readFileSync(join(f.root, '.local/server.pid'), 'utf8'), pid);
    const stop = await f.command('stop'); assert.equal(stop.code, 0, stop.output);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`));
  } finally { await f.command('stop'); f.cleanup(); }
});

test('repeated start tolerates a briefly busy owned server without restarting it', async () => {
  const f = fixture(await freePort());
  const slow = join(f.root, 'slow-health');
  writeFileSync(join(f.root, 'dist/server/server/index.js'), `import {createServer} from 'node:http';
import {existsSync} from 'node:fs';
const server=createServer((_req,res)=>setTimeout(()=>res.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local',launchId:process.env.MAC_BUTLER_LAUNCH_ID})),existsSync(${JSON.stringify(slow)})?1500:0));
server.listen(Number(process.env.MAC_BUTLER_PORT),'127.0.0.1');
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`);
  try {
    const first = await f.command('start'); assert.equal(first.code, 0, first.output);
    const identity = readFileSync(join(f.root, '.local/server-process.json'), 'utf8');
    writeFileSync(slow, 'busy');
    const again = await f.command('start'); assert.equal(again.code, 0, again.output);
    assert.equal(readFileSync(join(f.root, '.local/server-process.json'), 'utf8'), identity);
  } finally { await f.command('stop'); f.cleanup(); }
});

test('occupied port does not replace or signal an unrelated listener', async () => {
  const port = await freePort(); const f = fixture(port);
  const child = spawn(process.execPath, ['-e', `require('http').createServer((q,s)=>s.end('unrelated')).listen(${port},'127.0.0.1')`], { stdio: 'ignore' });
  try {
    for (let i=0; i<30; i++) { try { await fetch(`http://127.0.0.1:${port}`); break; } catch { await delay(50); } }
    const result = await f.command('start'); assert.notEqual(result.code, 0, result.output);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'unrelated');
    assert.equal(child.exitCode, null);
  } finally { child.kill('SIGTERM'); await new Promise(resolve => child.once('close', resolve)); f.cleanup(); }
});

test('simultaneous starts share one healthy server', async () => {
  const port = await freePort(); const f = fixture(port);
  try {
    const results = await Promise.all(Array.from({ length: 4 }, () => f.command('start')));
    for (const result of results) assert.equal(result.code, 0, result.output);
    const identity = JSON.parse(readFileSync(join(f.root, '.local/server-process.json'), 'utf8'));
    assert.equal(Number(readFileSync(join(f.root, '.local/server.pid'), 'utf8')), identity.pid);
    assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).app, 'mac-butler');
    const stopped = await f.command('stop'); assert.equal(stopped.code, 0, stopped.output);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`));
  } finally { await f.command('stop'); f.cleanup(); }
});

test('a stale PID pointing to an unrelated process is refused without sending it a signal', async () => {
  const f = fixture(await freePort());
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  try {
    mkdirSync(join(f.root, '.local'));
    writeFileSync(join(f.root, '.local/server.pid'), String(child.pid));
    const result = await f.command('stop'); assert.notEqual(result.code, 0, result.output);
    process.kill(child.pid, 0);
    assert.equal(child.exitCode, null);
  } finally { child.kill('SIGTERM'); await new Promise(resolve => child.once('close', resolve)); f.cleanup(); }
});

// Catches launchers writing mutable state inside a relocated application bundle.
test('portable lifecycle stores all mutable files outside its payload and passes the data directory to its server', async () => {
  const external = mkdtempSync(join(tmpdir(), 'butler external data '));
  const f = fixture(await freePort(), { MAC_BUTLER_DATA_DIR: external });
  writeFileSync(join(f.root, 'dist/server/server/index.js'), `import {createServer} from 'node:http';
import {writeFileSync} from 'node:fs';
writeFileSync(process.env.MAC_BUTLER_DATA_DIR+'/child-data-dir',process.env.MAC_BUTLER_DATA_DIR);
const server=createServer((req,res)=>res.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local',launchId:process.env.MAC_BUTLER_LAUNCH_ID})));
server.listen(Number(process.env.MAC_BUTLER_PORT),'127.0.0.1');
process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`);
  try {
    const result = await f.command('start'); assert.equal(result.code, 0, result.output);
    assert.ok(existsSync(join(external, 'server.pid')), 'external directory owns PID');
    assert.equal(existsSync(join(f.root, '.local')), false, 'payload stays unmodified');
    assert.equal(readFileSync(join(external, 'child-data-dir'), 'utf8'), external);
    assert.equal((await f.command('stop')).code, 0);
    assert.equal(existsSync(join(external, 'server.pid')), false);
  } finally { await f.command('stop'); f.cleanup(); rmSync(external, {recursive:true,force:true}); }
});


test('stable launch refuses a healthy but unowned Butler listener without stopping it', async()=>{
 const port=await freePort(),f=fixture(port);
 const child=spawn(process.execPath,['-e',`require('http').createServer((q,s)=>s.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local'}))).listen(${port},'127.0.0.1')`],{stdio:'ignore'});
 try{
  for(let i=0;i<30;i++){try{await fetch(`http://127.0.0.1:${port}`);break;}catch{await delay(50);}}
  const result=await f.command('start');assert.notEqual(result.code,0,result.output);
  assert.equal(existsSync(join(f.root,'.local/server-process.json')),false);
  assert.equal((await(await fetch(`http://127.0.0.1:${port}`)).json()).app,'mac-butler');
  assert.equal(child.exitCode,null);
 }finally{child.kill('SIGTERM');await new Promise(resolve=>child.once('close',resolve));f.cleanup();}
});

test('same-path stable upgrade refuses a running older build until an explicit owned stop',async()=>{
 const f=fixture(await freePort());
 const release=buildId=>({format:1,application:'mac-butler',version:'1.0.0',buildId,builtAt:'2026-10-20T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'stable',tag:'v1.0.0'});
 const file=join(f.root,'dist/server/release-info.json');
 writeFileSync(file,JSON.stringify(release('old-build')));
 try{
  const first=await f.command('start');assert.equal(first.code,0,first.output);
  const pid=readFileSync(join(f.root,'.local/server.pid'),'utf8');
  writeFileSync(file,JSON.stringify(release('new-build')));
  const next=await f.command('start');assert.notEqual(next.code,0,next.output);assert.match(next.output,/版本|build/i);
  assert.equal(readFileSync(join(f.root,'.local/server.pid'),'utf8'),pid);
  assert.equal((await f.command('stop')).code,0);
  const fresh=await f.command('start');assert.equal(fresh.code,0,fresh.output);
  assert.notEqual(readFileSync(join(f.root,'.local/server.pid'),'utf8'),pid);
 }finally{await f.command('stop');f.cleanup();}
});

test('startup and repeated start refuse a foreign health response while the recorded child is still initializing',async()=>{
 const port=await freePort(),f=fixture(port),marker=join(f.root,'child-started');
 writeFileSync(join(f.root,'dist/server/server/index.js'),`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'ready');const timer=setInterval(()=>{},1000);process.on('SIGTERM',()=>{clearInterval(timer);process.exit(0)});`);
 const foreign=createHttpServer((_req,res)=>res.end(JSON.stringify({app:'mac-butler',version:'0.1.0',mode:'local',launchId:'foreign'})));
 try{
  const pending=f.command('start');
  for(let i=0;i<100&&!existsSync(marker);i++)await delay(10);
  assert.ok(existsSync(marker));
  await new Promise(resolve=>foreign.listen(port,'127.0.0.1',resolve));
  const first=await pending;assert.notEqual(first.code,0,first.output);
  const again=await f.command('start');assert.notEqual(again.code,0,again.output);
  const identity=JSON.parse(readFileSync(join(f.root,'.local/server-process.json'),'utf8'));process.kill(identity.pid,0);
  assert.equal((await f.command('stop')).code,0);
  assert.equal((await(await fetch(`http://127.0.0.1:${port}`)).json()).launchId,'foreign');
 }finally{await f.command('stop');foreign.closeAllConnections();await new Promise(resolve=>foreign.close(resolve));f.cleanup();}
});
