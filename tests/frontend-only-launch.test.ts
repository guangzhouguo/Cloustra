import {it,expect} from 'vitest';
// @ts-expect-error JavaScript fixture helper used by the real subprocess launcher.
import {stageRuntimeTooling} from './helpers/runtime-tooling.mjs';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,cpSync,symlinkSync,rmSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
// @ts-ignore Real build tooling exercised through its public exports and subprocess launcher.
import * as releases from '../scripts/release-lib.mjs';

it('starts a frontend-only development update only with an intact receipt for the exact backend bytes',()=>{
 const root=mkdtempSync(join(tmpdir(),'cloustra-frontend-launch-'));
 try{
  for(const path of ['scripts','dist/client','dist/server'])mkdirSync(join(root,path),{recursive:true});
  symlinkSync(resolve('node_modules'),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
  for(const name of ['service-start.mjs','codex-desktop-autostart.mjs','codex-discovery.mjs','release-lib.mjs','codex-connection-paths.mjs','desktop-update-lib.mjs'])cpSync(resolve('scripts',name),join(root,'scripts',name));
 stageRuntimeTooling(root);
  writeFileSync(join(root,'package.json'),'{"type":"module"}');
  writeFileSync(join(root,'scripts/lifecycle.mjs'),"import{writeFileSync}from'node:fs';writeFileSync('started',process.argv[2]);");
  const server={format:1,application:'mac-butler',version:'1.2.3',buildId:'old-backend',builtAt:'2026-10-15T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'development',tag:null};
  const client={...server,buildId:'new-frontend',revision:'b'.repeat(40)};
  for(const [name,release]of [['server',server],['client',client]]as const)writeFileSync(join(root,'dist',name,'release-info.json'),JSON.stringify(release));
  writeFileSync(join(root,'dist/server/index.js'),'original backend');writeFileSync(join(root,'dist/client/index.html'),'new frontend');
  const record=()=>{writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify(client));releases.recordFrontendCompatibility(join(root,'dist/client'),join(root,'dist/server'));writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify(server));};
  record();
  for(const name of ['client','server'])releases.sealDirectory(join(root,'dist',name));
  const launch=()=>spawnSync(process.execPath,[join(root,'scripts/service-start.mjs')],{cwd:root,env:{...process.env,HOME:root,BUTLER_NATIVE_CHANNEL:'development'},encoding:'utf8'});
  const good=launch();expect(good.status,good.stderr).toBe(0);expect(readFileSync(join(root,'started'),'utf8')).toBe('start');rmSync(join(root,'started'));
  writeFileSync(join(root,'dist/server/index.js'),'different backend');releases.sealDirectory(join(root,'dist/server'));
  expect(launch().status).not.toBe(0);expect(existsSync(join(root,'started'))).toBe(false);
  writeFileSync(join(root,'dist/server/index.js'),'original backend');releases.sealDirectory(join(root,'dist/server'));
  writeFileSync(join(root,'dist/client/index.html'),'unsealed change');expect(launch().status).not.toBe(0);
  releases.sealDirectory(join(root,'dist/client'));rmSync(join(root,'dist/client/server-compatibility.json'));releases.sealDirectory(join(root,'dist/client'));
  expect(launch().status).not.toBe(0);
  record();
  writeFileSync(join(root,'dist/client/release-info.json'),JSON.stringify({...client,channel:'stable',tag:'v1.2.3'}));releases.sealDirectory(join(root,'dist/client'));
  expect(launch().status).not.toBe(0);expect(existsSync(join(root,'started'))).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});
