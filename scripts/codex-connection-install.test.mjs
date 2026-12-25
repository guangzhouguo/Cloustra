import {afterEach,describe,expect,it} from 'vitest';
import {chmod,mkdtemp,readFile,rm,writeFile,mkdir,cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {sharedBridgeDirectory,agentLauncher} from './codex-connection-paths.mjs';
import {installConnection,uninstallConnection,desktopOpenEntry} from './codex-connection-install.mjs';
import {codexCliEnv} from './codex-desktop-relay.mjs';
const cleanup=[];afterEach(async()=>{for(const fn of cleanup.splice(0))await fn();});
async function fixture(initial){
 const home=await mkdtemp(join(tmpdir(),'butler-connection-install-'));cleanup.push(()=>rm(home,{recursive:true,force:true}));
 // The launcher must embed a real kernel path, so give each fixture its own stand-in.
 const kernel=join(home,'standalone-codex');
 await writeFile(kernel,'#!/bin/sh\nprintf \'fixture-kernel %s\\n\' "$*"\n');await chmod(kernel,0o755);
 const env=new Map(Object.entries(initial??{})),calls=[];
 const launchctl=async args=>{calls.push(args);if(args[0]==='getenv')return env.get(args[1])??'';if(args[0]==='setenv')env.set(args[1],args[2]);if(args[0]==='unsetenv')env.delete(args[1]);return '';};
 const app=join(home,'app');await mkdir(join(app,'scripts'),{recursive:true});await mkdir(join(app,'node_modules'));
 for(const name of ['codex-native-routing.mjs','codex-native-permissions.mjs','codex-native-proxy.mjs','codex-desktop-sidecar.mjs','codex-desktop-relay.mjs','codex-discovery.mjs'])await cp(resolve('scripts',name),join(app,'scripts',name));
 await cp(resolve('node_modules/ws'),join(app,'node_modules/ws'),{recursive:true,dereference:true});
 const options={home,dataDir:join(home,'state with spaces'),root:join(home,'app'),node:process.execPath,env:{[codexCliEnv]:kernel},fallback:null,launchctl,readAgentLauncher:process.platform==='darwin'?agentLauncher:()=>env.get('CODEX_CLI_PATH')??''};
 return{options,env,calls,kernel};
}
describe('persistent native connection setup',()=>{
 it('installs only a per-user launcher and is idempotent without restarting desktop',async()=>{
  const f=await fixture();const result=await installConnection(f.options);
  expect(f.env.get('CODEX_CLI_PATH')).toBe(result.launcher);
  const launcher=await readFile(result.launcher,'utf8');
  expect(launcher).toContain('codex-desktop-sidecar.mjs');
  // The pass-through fallback must point at the resolved standalone CLI, not the legacy bundle path.
  expect(launcher).toContain(f.kernel);
  expect(launcher).not.toContain('ChatGPT.app');
  expect(await readFile(result.agent,'utf8')).toContain('<key>RunAtLoad</key><true/>');
  await installConnection(f.options);
  expect(f.calls.some(a=>['kickstart','kill','stop'].includes(a[0]))).toBe(false);
  await uninstallConnection(f.options);expect(f.env.has('CODEX_CLI_PATH')).toBe(false);
 });
 it('refuses to install when no Codex kernel can be resolved',async()=>{
  const f=await fixture();f.options.env={[codexCliEnv]:join(f.options.home,'absent')};
  await expect(installConnection(f.options)).rejects.toThrow(/未找到可用的 Codex 内核/);
  expect(f.calls.every(a=>a[0]==='getenv')).toBe(true);
 });
 it('does not overwrite a different existing CLI or websocket override',async()=>{
  for(const key of ['CODEX_CLI_PATH','CODEX_APP_SERVER_WS_URL','CODEX_APP_SERVER_FORCE_CLI']){
   const f=await fixture({[key]:'other-setting'});
   await expect(installConnection(f.options)).rejects.toThrow();
   expect(f.calls.every(a=>a[0]==='getenv')).toBe(true);
  }
 });
 it('does not remove an override changed by another application after installation',async()=>{
  const f=await fixture();await installConnection(f.options);
  f.env.set('CODEX_CLI_PATH','/another/cli');await uninstallConnection(f.options);
  expect(f.env.get('CODEX_CLI_PATH')).toBe('/another/cli');
 });
});

it('defaults every channel to the same user directory, independent of database environment',async()=>{
 const f=await fixture();delete f.options.dataDir;f.options.env.MAC_BUTLER_DATA_DIR=join(f.options.home,'development');
 const result=await installConnection(f.options);expect(result.bridgeDir).toBe(sharedBridgeDirectory(f.options.home));
 expect(result.launcher).not.toContain(f.options.root);
});
it('keeps the launcher executable after its source checkout is removed',async()=>{
 const f=await fixture(),result=await installConnection(f.options);
 await rm(f.options.root,{recursive:true,force:true});
 const output=await promisify(execFile)(result.launcher,['--version']);
 expect(output.stdout.trim()).toBe('fixture-kernel --version');
 expect(output.stderr).toBe('');
});
it('installs a renamed external Node under the executable name accepted by the bridge',async()=>{
 const f=await fixture();
 const external=join(f.options.home,'node-v24-air');
 await cp(process.execPath,external,{dereference:true});
 f.options.node=external;
 const {bridgeDir,launcher}=await installConnection(f.options);
 const {runtime}=JSON.parse(await readFile(join(bridgeDir,'codex-connection.json'),'utf8'));
 expect(await readFile(launcher,'utf8')).toContain(`'${join(runtime,'node')}'`);
 await rm(external);
 const result=await promisify(execFile)(join(runtime,'node'),['--version']);
 expect(result.stdout.trim()).toBe(process.version);
});
it('migrates a missing old checkout identified by its private LaunchAgent without killing Codex',async()=>{
 const f=await fixture();const old=join(f.options.home,'missing-checkout/.local/codex-launch/codex');
 f.options.readAgentLauncher=()=>old;
 const result=await installConnection(f.options);
 expect(result.previousLauncherMissing).toBe(true);
 expect(JSON.parse(await readFile(join(result.bridgeDir,'codex-connection.json'),'utf8')).previousLauncher).toBe(old);
 expect(f.calls.some(args=>['kill','stop','kickstart'].includes(args[0]))).toBe(false);
});
it('restores the prior login environment if bootstrap fails',async()=>{
 const f=await fixture();const old=join(f.options.home,'old/codex-launch/codex');
 f.env.set('CODEX_CLI_PATH',old);f.options.readAgentLauncher=()=>old;
 const launchctl=f.options.launchctl;f.options.launchctl=async args=>{if(args[0]==='bootstrap')throw Error('bootstrap failed');return launchctl(args);};
 await expect(installConnection(f.options)).rejects.toThrow('bootstrap failed');
 expect(f.env.get('CODEX_CLI_PATH')).toBe(old);
 await expect(readFile(join(f.options.dataDir,'codex-connection.json'))).rejects.toMatchObject({code:'ENOENT'});
});

it.skipIf(process.platform!=='darwin')('preserves a running same-user desktop process without invoking open',async()=>{
 const f=await fixture(),child=spawn('/bin/sleep',['30']);await once(child,'spawn');cleanup.push(async()=>{if(child.exitCode===null){const ended=once(child,'exit');child.kill();await ended;}});
 const entry=join(f.options.home,'open-fixture.command');
 await writeFile(entry,desktopOpenEntry({desktop:'/nonexistent-butler-fixture.app',executable:'/bin/sleep',launcher:'/nonexistent/codex-launch/codex'}),{mode:0o700});
 const result=await promisify(execFile)(entry,[],{timeout:5000});expect(result.stdout).toContain('Codex 正在运行');expect(child.exitCode).toBeNull();
});

it('migrates a private sidecar launcher even without a matching login agent',async()=>{
 const f=await fixture(),old=join(f.options.home,'old/codex-launch/codex');
 await mkdir(join(f.options.home,'old/codex-launch'),{recursive:true});
 await writeFile(old,"#!/bin/sh\nexec node '/private/runtime/codex-desktop-sidecar.mjs' \"$@\"\n",{mode:0o700});
 f.env.set('CODEX_CLI_PATH',old);f.options.readAgentLauncher=()=>'';
 const result=await installConnection(f.options);
 expect(f.env.get('CODEX_CLI_PATH')).toBe(result.launcher);
 expect(JSON.parse(await readFile(join(result.bridgeDir,'codex-connection.json'),'utf8')).previousLauncher).toBe(old);
});
it.each([[3,undefined],[4,undefined],...Array.from({length:19},(_,i)=>[4,i+1])])('upgrades transport %s revision %s without changing launch settings or stopping native tasks',async(transportVersion,runtimeRevision)=>{
 const f=await fixture();const result=await installConnection(f.options),path=join(result.bridgeDir,'codex-connection.json');
 const marker=JSON.parse(await readFile(path,'utf8'));marker.transportVersion=transportVersion;marker.runtimeRevision=runtimeRevision;await writeFile(path,JSON.stringify(marker),{mode:0o600});f.calls.length=0;
 const {refreshConnectionRuntime}=await import('./codex-connection-install.mjs');
 expect((await refreshConnectionRuntime(f.options)).updated).toBe(true);
 const next=JSON.parse(await readFile(path,'utf8'));expect(next.transportVersion).toBe(4);expect(next.runtime).not.toBe(marker.runtime);
 expect(await readFile(join(marker.runtime,'codex-desktop-sidecar.mjs'),'utf8')).toContain('serve');
 expect((await refreshConnectionRuntime(f.options)).updated).toBe(false);
 expect(f.calls.every(a=>a[0]==='getenv')).toBe(true);
});
it('refreshes changed packaged routing even when the manual runtime revision is unchanged',async()=>{
 const f=await fixture(),result=await installConnection(f.options),path=join(result.bridgeDir,'codex-connection.json');
 const before=JSON.parse(await readFile(path,'utf8'));
 const original=await readFile(join(before.runtime,'codex-native-routing.mjs'),'utf8');
 await writeFile(join(f.options.root,'scripts/codex-native-routing.mjs'),original+'\n// changed packaged routing\n');f.calls.length=0;
 const {refreshConnectionRuntime}=await import('./codex-connection-install.mjs');
 expect((await refreshConnectionRuntime(f.options)).updated).toBe(true);
 const after=JSON.parse(await readFile(path,'utf8'));
 expect(after.runtimeRevision).toBe(before.runtimeRevision);expect(after.runtime).not.toBe(before.runtime);
 expect(await readFile(join(after.runtime,'codex-native-routing.mjs'),'utf8')).toContain('// changed packaged routing');
 expect(await readFile(join(before.runtime,'codex-native-routing.mjs'),'utf8')).toBe(original);
 expect(await readFile(result.launcher,'utf8')).toContain(after.runtime);
 expect((await refreshConnectionRuntime(f.options)).updated).toBe(false);
 expect(f.calls.every(a=>a[0]==='getenv')).toBe(true);
});
it.each(['checkout','bundle'])('does not let an older installed channel replace the newer shared runtime (%s)',async layout=>{
 const f=await fixture(),dist=layout==='bundle'?resolve(f.options.root,'..'):join(f.options.root,'dist/server');await mkdir(dist,{recursive:true});
 const release=join(dist,'release-info.json');await writeFile(release,JSON.stringify({builtAt:'2026-12-06T00:00:00.000Z'}));
 const result=await installConnection(f.options),path=join(result.bridgeDir,'codex-connection.json');
 const marker=await readFile(path,'utf8'),launcher=await readFile(result.launcher,'utf8');
 await writeFile(release,JSON.stringify({builtAt:'2026-12-05T00:00:00.000Z'}));
 await writeFile(join(f.options.root,'scripts/codex-native-routing.mjs'),'// older channel routing');
 const {refreshConnectionRuntime}=await import('./codex-connection-install.mjs');
 expect((await refreshConnectionRuntime(f.options)).updated).toBe(false);
 expect(await readFile(path,'utf8')).toBe(marker);expect(await readFile(result.launcher,'utf8')).toBe(launcher);
});
