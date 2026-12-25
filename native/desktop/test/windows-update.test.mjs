import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,unlink,symlink,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer as httpServer} from 'node:http';
import {createServer as pipeServer} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {prepareWindowsUpdate,armUpdate,readConfig,runTransaction,withUpdateLock,waitAndInstall,closeDesktopScript} from '../windows-update/transaction.mjs';
import {inventory,verifyManifest,updateDirectory,privateJSON,secureDirectory,privatePath,windowsScript} from '../windows-update/files.mjs';

const oldBuild='development-20261105000000000-aaaaaaaa';
const newBuild='development-20261105000000001-bbbbbbbb';
const windows={skip:process.platform!=='win32'};
test('Windows close tolerates an exited Electron process but never suppresses a live failure or closes a reused PID',windows,()=>{
 const simulate=mode=>windowsScript(`
  $script:calls=0
  function Get-CimInstance { [pscustomobject]@{ExecutablePath=$env:CLOUSTRA_UPDATE_EXE;ProcessId=123} }
  function Get-Process {
   $item=[pscustomobject]@{Path=$env:CLOUSTRA_UPDATE_EXE;MainWindowHandle=1;HasExited=$false}
   if ($env:TEST_CLOSE -eq 'reused') { $item.Path='other.exe' }
   $item | Add-Member ScriptMethod CloseMainWindow {
    $script:calls++
    if ($env:TEST_CLOSE -eq 'exited') { $this.HasExited=$true }
    if ($env:TEST_CLOSE -ne 'open') { throw 'close failed' }
    return $true
   }
   $item
  }
  ${closeDesktopScript}
  $script:calls
 `,{env:{CLOUSTRA_UPDATE_EXE:join(tmpdir(),'synthetic-desktop','Cloustra.exe'),TEST_CLOSE:mode}});
 assert.equal(simulate('exited'),'1');
 assert.equal(simulate('open'),'1');
 assert.equal(simulate('reused'),'0');
 assert.throws(()=>simulate('live-failure'));
});
async function fixture(channel='development'){
 const directory=await mkdtemp(join(tmpdir(),'cloustra-update-'));secureDirectory(directory);
 const install=join(directory,channel==='stable'?'Cloustra':'Cloustra Development'),dataDir=join(directory,'data'),profile=join(directory,'profile'),packageDirectory=join(directory,'package');
 const before=oldBuild.replace('development',channel),after=newBuild.replace('development',channel);
 for(const path of [install,dataDir,profile,packageDirectory])secureDirectory(path);
 const keys=generateKeyPairSync('ed25519'),publicKey=keys.publicKey.export({type:'spki',format:'pem'});
 const put=async(root,path,content)=>{await mkdir(join(root,path,'..'),{recursive:true});await writeFile(join(root,path),content);};
 for(const [root,buildId]of [[install,before],[packageDirectory,after]]){
  await put(root,'Cloustra.exe','synthetic executable');await put(root,'resources/app.asar',buildId);
  await put(root,'resources/host/runtime/node.exe',await readFile(process.execPath));
  const version=channel==='stable'&&root===packageDirectory?'1.0.4':'1.0.3';
  const release=JSON.stringify({channel,version,tag:channel==='stable'?'v'+version:null,buildId,revision:'a'.repeat(40)});
  await put(root,'resources/host/dist/server/release-info.json',release);
  await put(root,'resources/host/dist/client/release-info.json',release);
  await put(root,'resources/cloustra-windows-update-public.pem',publicKey);
 }
 await writeFile(join(dataDir,'identity.json'),'original host identity');await writeFile(join(profile,'tabs.json'),'original desktop tabs');
 const db=new DatabaseSync(join(dataDir,'state.sqlite'));db.exec('CREATE TABLE fixture(value); INSERT INTO fixture VALUES (42)');db.close();
 const payload=JSON.stringify({format:1,platform:'win32',arch:'x64',channel,version:channel==='stable'?'1.0.4':'0.3.29',buildId:after,revision:'a'.repeat(40),files:await inventory(packageDirectory)});
 const envelope={format:1,payload,signature:sign(null,Buffer.from(payload),keys.privateKey).toString('base64')};
 const manifestPath=join(directory,'manifest.json');await writeFile(manifestPath,JSON.stringify(envelope));
 const workerPath=join(directory,'worker.mjs');await writeFile(workerPath,'// fixture worker');
 let busy=false,dirty=false;
 const server=httpServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url.endsWith('/status')?{owned:true,projectRoot:join(install,'resources/host'),buildId:before,csrfToken:'fixture-token'}:{busy}));});
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 const pipe='\\\\.\\pipe\\cloustra-update-test-'+crypto.randomUUID(),control=pipeServer(socket=>{socket.once('data',()=>socket.end(JSON.stringify([{documentTabs:{tabs:[{dirty}]}}])+'\n'));});
 await new Promise(done=>control.listen(pipe,done));await writeFile(join(profile,'control.json'),JSON.stringify({path:pipe,token:'fixture-token'}));
 const options={packageDirectory,manifestPath,install,dataDir,profile,origin:'http://127.0.0.1:'+server.address().port+'/',workerPath};
 const close=async()=>{server.closeAllConnections();await Promise.all([new Promise(done=>server.close(done)),new Promise(done=>control.close(done))]);await rm(directory,{recursive:true,force:true,maxRetries:5});};
 return {directory,options,envelope,publicKey,busy:value=>busy=value,dirty:value=>dirty=value,close};
}

test('Windows update verifies the signature and staged files before publishing a private ready record',windows,async()=>{
 const f=await fixture();
 try{
  assert.throws(()=>verifyManifest({...f.envelope,payload:f.envelope.payload+' '},f.publicKey),/签名/);
  const config=await prepareWindowsUpdate(f.options);
  assert.equal(privatePath(config.directory),true);assert.equal((await privateJSON(join(updateDirectory(config.dataDir),'ready.json'))).buildId,newBuild);
  await assert.rejects(prepareWindowsUpdate(f.options),/待处理/);
  await writeFile(join(config.stage,'resources/app.asar'),'corrupt');
  await armUpdate(config);
  const result=await runTransaction(config,{stop:async()=>{throw Error('Must not stop');},start:async()=>{},health:async()=>{}});
  assert.equal(result.phase,'cancelled');assert.match(result.error,/校验/);
  assert.equal(await readFile(join(config.install,'resources/app.asar'),'utf8'),oldBuild);
 }finally{await f.close();}
});
test('Windows update refuses dirty documents and busy work and uses an exclusive worker lock',windows,async()=>{
 const f=await fixture();
 try{
  const config=await prepareWindowsUpdate(f.options);
  f.dirty(true);await assert.rejects(armUpdate(config),/保存/);f.dirty(false);
  f.busy(true);await assert.rejects(armUpdate(config),/任务/);f.busy(false);
  await withUpdateLock(updateDirectory(config.dataDir),()=>assert.rejects(withUpdateLock(updateDirectory(config.dataDir),async()=>{}),/正在运行/));
  await armUpdate(config);await assert.rejects(armUpdate(config),/事务/);
 }finally{await f.close();}
});
test('stable update rejects a different channel and commits the signed stable build',windows,async()=>{
 const f=await fixture('stable');
 try{
  assert.throws(()=>verifyManifest(f.envelope,f.publicKey,'development'));
  await assert.rejects(prepareWindowsUpdate({...f.options,expectedChannel:'development'}),/通道/);
  const config=await prepareWindowsUpdate({...f.options,expectedChannel:'stable'});await armUpdate(config);
  const result=await runTransaction(config,{stop:async()=>{},start:async()=>{},health:async()=>{}});
  assert.equal(result.phase,'committed');assert.equal(config.version,'1.0.4');
  assert.equal(await readFile(join(config.dataDir,'identity.json'),'utf8'),'original host identity');
 }finally{await f.close();}
});
test('Windows update uses a private migrated update root and retains its compatibility junction',windows,async()=>{
 const f=await fixture();
 try{
  const logical=updateDirectory(f.options.dataDir),target=join(f.directory,'migrated-updates');secureDirectory(target);
  await symlink(target,logical,'junction');
  const config=await prepareWindowsUpdate(f.options);
  assert.equal(updateDirectory(f.options.dataDir),target);
  assert.equal(config.directory,join(target,config.id));
  await armUpdate(config);
  const result=await runTransaction(config,{stop:async()=>{},start:async()=>{},health:async()=>{}});
  assert.equal(result.phase,'committed');assert.equal((await lstat(logical)).isSymbolicLink(),true);
  const other=join(f.directory,'another-private-root');secureDirectory(other);
  await unlink(logical);await symlink(other,logical,'junction');
  await assert.rejects(readConfig(join(config.directory,'config.json')),/路径/);
 }finally{await f.close();}
});
test('Windows update refuses a shared migration target without changing its permissions',windows,async()=>{
 const f=await fixture();
 try{
  const logical=updateDirectory(f.options.dataDir),target=join(f.directory,'shared-updates');secureDirectory(target);
  windowsScript('$a=Get-Acl -LiteralPath $env:UPDATE_TEST_ROOT;$r=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-1-0","Read","Allow");$a.AddAccessRule($r);Set-Acl -LiteralPath $env:UPDATE_TEST_ROOT -AclObject $a',{env:{UPDATE_TEST_ROOT:target}});
  await symlink(target,logical,'junction');
  await assert.rejects(prepareWindowsUpdate(f.options),/私有权限/);
  assert.equal(privatePath(target),false);assert.equal((await lstat(logical)).isSymbolicLink(),true);
 }finally{await f.close();}
});
test('Windows update commits only after backup and startup checks, retaining the old application',windows,async()=>{
 const f=await fixture();
 try{
  const config=await prepareWindowsUpdate(f.options);await armUpdate(config);const events=[];
  const result=await runTransaction(config,{stop:async()=>events.push('stop'),start:async()=>events.push('start'),health:async()=>{
   events.push('health');assert.equal(await readFile(join(config.install,'resources/app.asar'),'utf8'),newBuild);
   assert.equal(await readFile(join(config.directory,'host-before/identity.json'),'utf8'),'original host identity');
  }});
  assert.equal(result.phase,'committed');assert.deepEqual(events,['stop','start','health']);
  assert.equal(await readFile(join(config.backup,'resources/app.asar'),'utf8'),oldBuild);
  assert.equal((await privateJSON(join(updateDirectory(config.dataDir),'last-result.json'))).phase,'committed');
 }finally{await f.close();}
});
test('a queued update waits for work to finish and keeps its prepared package on timeout',windows,async()=>{
 const f=await fixture();
 try{
  const config=await prepareWindowsUpdate(f.options);let checks=0,applied=false;
  const result=await waitAndInstall(config,{interval:10,timeout:5000,arm:async()=>{if(++checks<3)throw Object.assign(Error('Busy'),{code:'UPDATE_BUSY'});},apply:async()=>{applied=true;return {phase:'committed'};}});
  assert.equal(result.phase,'committed');assert.equal(applied,true);assert.equal(checks,3);
  await assert.rejects(waitAndInstall(config,{interval:10,timeout:30,arm:async()=>{throw Object.assign(Error('Busy'),{code:'UPDATE_BUSY'});}}),/等待/);
  assert.equal((await privateJSON(join(updateDirectory(config.dataDir),'ready.json'))).id,config.id);
 }finally{await f.close();}
});
test('failed new startup restores the application and both data roots, then relaunches the old version',windows,async()=>{
 const f=await fixture();
 try{
  const config=await prepareWindowsUpdate(f.options);await armUpdate(config);const launches=[];
  const result=await runTransaction(config,{stop:async()=>{},start:async(_config,validation)=>{launches.push(validation);if(validation){await writeFile(join(config.dataDir,'identity.json'),'new migration');await writeFile(join(config.profile,'tabs.json'),'new tabs');}},health:async()=>{throw Error('Synthetic health failure');}});
  assert.equal(result.phase,'restored');assert.deepEqual(launches,[true,false]);
  assert.equal(await readFile(join(config.install,'resources/app.asar'),'utf8'),oldBuild);
  assert.equal(await readFile(join(config.dataDir,'identity.json'),'utf8'),'original host identity');
  assert.equal(await readFile(join(config.profile,'tabs.json'),'utf8'),'original desktop tabs');
 }finally{await f.close();}
});
test('an interrupted directory swap is recoverable by the copied external worker',windows,async()=>{
 const f=await fixture();
 try{
  const config=await prepareWindowsUpdate(f.options);await armUpdate(config);
  const module=pathToFileURL(resolve('native/desktop/windows-update/transaction.mjs')).href;
  const child=join(f.directory,'crash.mjs');
  await writeFile(child,`import {readConfig,runTransaction} from ${JSON.stringify(module)};await runTransaction(await readConfig(process.argv[2]),{stop:async()=>{},checkpoint:async phase=>{if(phase==='old-moved')process.exit(86);}});`);
  await assert.rejects(promisify(execFile)(process.execPath,[child,join(config.directory,'config.json')],{windowsHide:true}),error=>error.code===86);
  const result=await runTransaction(await readConfig(join(config.directory,'config.json')),{recover:true,stop:async()=>{},start:async()=>{}});
  assert.equal(result.phase,'restored');assert.equal(await readFile(join(config.install,'resources/app.asar'),'utf8'),oldBuild);
 }finally{await f.close();}
});
test('first migration checks old native receipts in an exiting reader and still refuses other work',windows,async()=>{
 const f=await fixture();
 try{
  await unlink(join(f.options.install,'resources/cloustra-windows-update-public.pem'));
  const host=join(f.options.install,'resources/host');
  await writeFile(join(host,'package.json'),'{"type":"module"}');
  await mkdir(join(host,'dist/server/server'),{recursive:true});
  await writeFile(join(host,'dist/server/server/windows-codex-bridge.js'),"export class WindowsCodexRpcBridge {async request(method){return method==='thread/read'?{thread:{status:{type:'idle'}}}:{data:[]};}async close(){}} ");
  const db=new DatabaseSync(join(f.options.dataDir,'codex-deliveries.sqlite'));
  db.exec("CREATE TABLE codex_deliveries(requestId TEXT,threadId TEXT,turnId TEXT,status TEXT);INSERT INTO codex_deliveries VALUES('old','thread','turn','running')");db.close();
  const config=await prepareWindowsUpdate({...f.options,bootstrapPublicKey:join(f.options.packageDirectory,'resources/cloustra-windows-update-public.pem')});
  f.busy(true);
  const tasks=new DatabaseSync(join(config.dataDir,'uw.sqlite'));tasks.exec("CREATE TABLE uw_tasks(status TEXT);INSERT INTO uw_tasks VALUES('running')");
  await assert.rejects(armUpdate(config),/任务/);tasks.exec('DELETE FROM uw_tasks');tasks.close();
  await armUpdate(config);
  const result=await runTransaction(config,{stop:async()=>{},start:async()=>{},health:async()=>{}});
  assert.equal(result.phase,'committed');
  const retained=new DatabaseSync(join(config.dataDir,'codex-deliveries.sqlite'),{readOnly:true});
  try{assert.equal(retained.prepare('SELECT status FROM codex_deliveries').get().status,'running');}finally{retained.close();}
 }finally{await f.close();}
});
