// @ts-ignore Filesystem subprocess fixture helper.
import {stageRuntimeTooling} from './helpers/runtime-tooling.mjs';
import {expect,it} from 'vitest';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,cpSync,symlinkSync,rmSync,existsSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';

it('keeps the complete start wrapper and post-start login in development data even with production variables',()=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'butler-channel-launch-')));
 try{
  mkdirSync(join(root,'scripts'));mkdirSync(join(root,'dist/server'),{recursive:true});mkdirSync(join(root,'production'));
  symlinkSync(resolve('node_modules'),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
  for(const name of ['start.sh','service-start.mjs','codex-desktop-autostart.mjs','codex-discovery.mjs','release-lib.mjs','codex-connection-paths.mjs','cloud-inbox-login.mjs','desktop-update-lib.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
 stageRuntimeTooling(root);
  writeFileSync(join(root,'package.json'),'{"type":"module"}');
  writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify({format:1,application:'mac-butler',version:'1.2.3',buildId:'dev-a',builtAt:'2026-10-15T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'development',tag:null}));
  mkdirSync(join(root,'dist/client'));cpSync(join(root,'dist/server/release-info.json'),join(root,'dist/client/release-info.json'));
  // Lifecycle is stubbed only to avoid starting a daemon; the real wrapper,
  // environment selector and cloud login execute in subprocesses.
  writeFileSync(join(root,'scripts/lifecycle.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(new URL('../lifecycle-env.json',import.meta.url),JSON.stringify({data:process.env.MAC_BUTLER_DATA_DIR,port:process.env.MAC_BUTLER_PORT}));`);
  writeFileSync(join(root,'production/cloud-inbox-login.json'),'{"autoStartCodex":true}',{mode:0o600});
  writeFileSync(join(root,'scripts/codex-shared-session.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(new URL('../production-helper-called',import.meta.url),'called');console.log('{"canSend":true}');`);
  const command=process.platform==='darwin'?'/bin/zsh':process.execPath;
  const entry=join(root,'scripts',process.platform==='darwin'?'start.sh':'service-start.mjs');
  const result=spawnSync(command,[entry],{cwd:root,env:{...process.env,HOME:root,MAC_BUTLER_DATA_DIR:join(root,'production'),MAC_BUTLER_PORT:'4317'},encoding:'utf8'});
  expect(result.status,result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(join(root,'lifecycle-env.json'),'utf8'))).toEqual({data:join(root,'.local/development'),port:'4327'});
  expect(existsSync(join(root,'production-helper-called'))).toBe(false);
  rmSync(join(root,'lifecycle-env.json'));
  const mismatch=spawnSync(command,[entry],{cwd:root,env:{...process.env,HOME:root,BUTLER_NATIVE_CHANNEL:'stable'},encoding:'utf8'});
  expect(mismatch.status,mismatch.stderr).not.toBe(0);
  expect(existsSync(join(root,'lifecycle-env.json'))).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
