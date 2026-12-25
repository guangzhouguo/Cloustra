// Isolated Linux package CI only. Probe the installed service and renderer under
// a disposable account directory without creating a device or a user session.
import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {assertStableBuild,readInstallation} from './release-lib.mjs';
import {resolveHostRuntime} from '../native/desktop/host.mjs';

assert.ok(process.platform==='linux'&&process.getuid()!==0&&process.env.CI==='true'&&process.env.DISPLAY,'Run in a disposable Linux CI desktop as a normal user');
const resources='/opt/cloustra/resources';
const host=JSON.parse(readFileSync(join(resources,'cloustra-host.json'),'utf8'));
const expected=assertStableBuild(process.cwd());
assert.equal(host.channel,'stable');
const gateway=JSON.parse(readFileSync(join(resources,'cloustra-account.json'),'utf8'));
assert.equal(gateway.origin,process.env.CLOUSTRA_RELEASE_ORIGIN??'https://124.222.223.85');
assert.equal(host.root,join(resources,'host'));
assert.equal(host.node,join(host.root,'runtime/bin/node'));
assert.deepEqual(assertStableBuild(host.root),expected);
assert.equal(readInstallation(host.root,expected).buildId,expected.buildId);
for(const file of ['app.asar','cloustra-stable-public.pem','host/runtime/NODE-LICENSE.txt','host/dist/server/document-workers/engine.tar.xz']){
 assert.ok(statSync(join(resources,file)).size>0,file);
}
for(const file of ['host/src','host/.local','host/AGENTS.md','host/CONTRIBUTING.md','host/.git','cloustra-update-public.pem'])assert.equal(existsSync(join(resources,file)),false,file);
const helper=statSync('/opt/cloustra/chrome-sandbox');
assert.equal(helper.uid,0);
assert.equal(helper.mode&0o7777,0o4755);
const home=mkdtempSync(join(tmpdir(),'cloustra-linux-smoke-'));
const env={HOME:home,XDG_RUNTIME_DIR:mkdtempSync(join(home,'runtime-')),XDG_DATA_HOME:join(home,'data'),XDG_CONFIG_HOME:join(home,'config'),XDG_CACHE_HOME:join(home,'cache'),
 PATH:'/usr/local/bin:/usr/bin:/bin',DISPLAY:process.env.DISPLAY,XAUTHORITY:process.env.XAUTHORITY,
 LANG:'C.UTF-8',BUTLER_NATIVE_CHANNEL:'stable',NO_PROXY:'127.0.0.1,localhost'};
const launch=(name,args=[])=>execFileSync(host.node,[join(host.root,'scripts',name),...args],{cwd:host.root,env,timeout:120000,stdio:'inherit'});
try{
 const config=join(home,'smoke.json');
 writeFileSync(config,JSON.stringify({appPath:'/opt/cloustra',root:host.root}),{mode:0o600});
 execFileSync('/usr/bin/cloustra',['--cloustra-update-smoke='+config,'--disable-gpu'],{env,timeout:60000,stdio:'inherit'});
 Object.assign(process.env,env);
 for(const key of ['MAC_BUTLER_DATA_DIR','MAC_BUTLER_PORT'])delete process.env[key];
 const resolved=await resolveHostRuntime(host);
 assert.equal(resolved.dataDir,join(home,'data/mac-butler'));
 assert.equal(resolved.homeURL,'http://127.0.0.1:4317/');
 try{
  launch('service-start.mjs');
  const response=await fetch(new URL('api/desktop-updates/status',resolved.homeURL),{redirect:'error',signal:AbortSignal.timeout(10000)});
  assert.equal(response.status,200);
  const status=await response.json();
  assert.equal(status.owned,true);
  assert.equal(status.version,expected.version);
  assert.equal(status.buildId,expected.buildId);
  assert.equal(status.channel,'stable');
  assert.equal(status.projectRoot,host.root);
  console.log('Verified installed Linux desktop and background service',expected.version,expected.buildId);
 }finally{launch('lifecycle.mjs',['stop']);}
}finally{rmSync(home,{recursive:true,force:true});}
