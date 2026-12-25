import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHost,resolveHostRuntime} from '../host.mjs';

test('Windows stable host requires an installation receipt and isolates data and port',{skip:process.platform!=='win32'},async t=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-stable-host-'));
 t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
 const names=['LOCALAPPDATA','MAC_BUTLER_DATA_DIR','MAC_BUTLER_PORT','BUTLER_DEV_PORT','BUTLER_DEV_DATA_DIR'];
 const saved=Object.fromEntries(names.map(name=>[name,process.env[name]]));
 t.after(()=>{for(const name of names){if(saved[name]===undefined)delete process.env[name];else process.env[name]=saved[name];}});
 for(const name of names)delete process.env[name];
 process.env.LOCALAPPDATA=join(tmpdir(),'cloustra-fixture-'+process.pid);
 const release={format:1,application:'mac-butler',version:'1.0.4',buildId:'stable-fixture',builtAt:new Date().toISOString(),revision:'a'.repeat(40),apiVersion:1,channel:'stable',tag:'v1.0.4'};
 await mkdir(join(root,'dist/server'),{recursive:true});await mkdir(join(root,'scripts'));
 await writeFile(join(root,'dist/server/release-info.json'),JSON.stringify(release));
 await writeFile(join(root,'scripts/release-lib.mjs'),'export * from '+JSON.stringify(new URL('../../../scripts/release-lib.mjs',import.meta.url).href)+';');
 const config={root,node:process.execPath,channel:'stable'};
 await assert.rejects(resolveHostRuntime(config),/安装标记/);
 await writeFile(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:release.buildId}));
 const host=createHost(await resolveHostRuntime(config));
 assert.equal(host.homeURL,'http://127.0.0.1:4317/');
 assert.equal(host.dataDir,join(process.env.LOCALAPPDATA,'Cloustra'));
 process.env.MAC_BUTLER_PORT='4327';await assert.rejects(resolveHostRuntime(config),/端口/);
 delete process.env.MAC_BUTLER_PORT;process.env.MAC_BUTLER_DATA_DIR=join(process.env.LOCALAPPDATA,'Cloustra Development');
 await assert.rejects(resolveHostRuntime(config),/数据目录/);
});

test('Windows installed browser resolves the backend data directory instead of the application payload',{skip:process.platform!=='win32'},async()=>{
 const fixture=await mkdtemp(join(tmpdir(),'installed native host-')),root=join(fixture,'application');await mkdir(root);
 const names=['LOCALAPPDATA','BUTLER_DEV_DATA_DIR','BUTLER_DEV_PORT'],before=Object.fromEntries(names.map(name=>[name,process.env[name]]));
 try{
  process.env.LOCALAPPDATA=join(fixture,'local app data');delete process.env.BUTLER_DEV_DATA_DIR;process.env.BUTLER_DEV_PORT='14327';
  await mkdir(join(root,'dist/server'),{recursive:true});await mkdir(join(root,'scripts'));
  const release={format:1,application:'mac-butler',version:'1.0.3',buildId:'development-fixture',builtAt:new Date().toISOString(),revision:null,apiVersion:1,channel:'development',tag:null};
  await writeFile(join(root,'dist/server/release-info.json'),JSON.stringify(release));
  await writeFile(join(root,'scripts/release-lib.mjs'),'export * from '+JSON.stringify(new URL('../../../scripts/release-lib.mjs',import.meta.url).href)+';');
  const config={root,node:process.execPath};
  assert.equal(createHost(await resolveHostRuntime(config)).browserSourceConfig,join(root,'.local/development/native-browser.json'));
  await writeFile(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',buildId:release.buildId}));
  const installed=createHost(await resolveHostRuntime(config));
  assert.equal(installed.browserSourceConfig,join(process.env.LOCALAPPDATA,'Cloustra Development/native-browser.json'));
  assert.equal(installed.homeURL,'http://127.0.0.1:14327/');
  process.env.BUTLER_DEV_DATA_DIR=join(fixture,'custom private data');
  assert.equal(createHost(await resolveHostRuntime(config)).browserSourceConfig,join(process.env.BUTLER_DEV_DATA_DIR,'native-browser.json'));
  await writeFile(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',buildId:'different-build'}));
  await assert.rejects(resolveHostRuntime(config),/does not match/);
 }finally{for(const name of names){if(before[name]===undefined)delete process.env[name];else process.env[name]=before[name];}await rm(fixture,{recursive:true,force:true,maxRetries:5});}
});
