import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createServer} from 'node:net';
import {once} from 'node:events';
import * as network from '../codex-network.mjs';

test('desktop startup uses the installed CLI when a GUI PATH misses npm', t=>{
 const home=mkdtempSync(join(tmpdir(),'gui-codex-'));
 t.after(()=>rmSync(home,{recursive:true,force:true}));
 const binary=join(home,'.npm-global/bin/codex');
 mkdirSync(dirname(binary),{recursive:true});
 writeFileSync(binary,'',{mode:0o700});
 const env={PATH:join(home,'bin')};
 assert.equal(network.desktopCodexBinary(env,{platform:'linux',home}),binary);
 assert.equal(network.desktopCodexBinary({...env,MAC_BUTLER_CODEX_BIN:'/custom'},{platform:'linux',home}),'/custom');
 assert.equal(network.desktopCodexBinary(env,{platform:'darwin',home}),undefined);
 assert.equal(network.desktopCodexBinary(env,{platform:'win32',home,service:{ready:true,executable:'pinned.exe'}}),'pinned.exe');
 assert.equal(network.desktopCodexBinary(env,{platform:'win32',home,service:{ready:false,executable:'other.exe'}}),undefined);
});

test('Linux shared launch only accepts a private socket and keeps the caller environment intact',{skip:process.platform!=='linux'},async t=>{
 const root=mkdtempSync(join(tmpdir(),'shared-socket-'));
 const directory=join(root,'app-server-control'),target=join(root,'actual.sock');
 mkdirSync(directory,{mode:0o700});
 const socket=join(directory,'app-server-control.sock');
 const server=createServer();
 t.after(()=>{server.close();rmSync(root,{recursive:true,force:true});});
 server.listen(target);await once(server,'listening');
 symlinkSync(target,socket);
 chmodSync(target,0o600);
 const env={CODEX_HOME:root};
 const shared=network.sharedDesktopEnvironment({...env,CODEX_CLI_PATH:'/legacy/codex-launch/codex',MAC_BUTLER_CODEX_TRANSPORT:'sidecar'});
 assert.equal(shared.CODEX_CLI_PATH,undefined);
 assert.equal(shared.MAC_BUTLER_CODEX_TRANSPORT,'daemon');
 assert.equal(shared.CODEX_APP_SERVER_WS_URL,'ws+unix://localhost'+socket+':/rpc');
 assert.equal(shared.CODEX_APP_SERVER_USE_LOCAL_DAEMON,'1');
 assert.deepEqual(env,{CODEX_HOME:root});
 chmodSync(target,0o666);
 assert.throws(()=>network.sharedDesktopEnvironment(env),/权限/);
 chmodSync(target,0o600);chmodSync(directory,0o755);
 assert.throws(()=>network.sharedDesktopEnvironment(env),/权限/);
});
