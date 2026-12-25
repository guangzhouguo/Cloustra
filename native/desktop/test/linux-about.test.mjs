import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {desktopEnvironment} from '../updates/layout.mjs';
import {screenshotDisplayOptions} from './screenshot-test-display.mjs';
import {desktopInstallation,linuxAboutPanelOptions} from '../installation.mjs';
import {writeLinuxRuntimeResources} from '../../../scripts/desktop-runtime-lib.mjs';

function resourcesFor(t){
 const dir=mkdtempSync(join(tmpdir(),'云舱 about '));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return dir;
}
const name='云舱 Cloustra·开发版',version='2.3.4',buildId='development-20261216081112223-0a1b2c3d';
for(const localInstall of [true,false]){
 test('Linux About shows the installed version, build and physical GTK icon '+(localInstall?'without update keys':'with updates'),async t=>{
  const dir=resourcesFor(t);
  if(localInstall)writeFileSync(join(dir,'cloustra-installation.json'),JSON.stringify({format:1,mode:'local-development',updates:false}));
  else writeFileSync(join(dir,'cloustra-update-public.pem'),'fixture');
  const mode=desktopInstallation(dir,{platform:'linux'});
  await writeLinuxRuntimeResources(dir,{version,buildId,revision:null},'45.0.0');
  const options=linuxAboutPanelOptions(dir,{name,version,localInstall:mode.localInstall});
  assert.equal(options.applicationName,name);
  assert.ok(options.applicationVersion.includes(version));
  assert.ok(options.applicationVersion.includes(buildId));
  assert.ok(options.applicationVersion.includes('Linux'));
  assert.equal(options.applicationVersion.includes('本机开发安装'),localInstall);
  assert.equal(options.iconPath,join(dir,'octopus.png'));
  assert.deepEqual(readFileSync(options.iconPath),readFileSync(new URL('../octopus.png',import.meta.url)));
 });
}

test('Linux About keeps the package version without inventing a build when resources are incomplete or stale',t=>{
 const dir=resourcesFor(t);
 for(const data of [undefined,'{', 'null',JSON.stringify({platform:'linux',arch:process.arch,version:'2.3.3',buildId}),JSON.stringify({platform:'linux',arch:process.arch,version,buildId:'malformed\ntext'})]){
  if(data!==undefined)writeFileSync(join(dir,'cloustra-runtime.json'),data);
  const options=linuxAboutPanelOptions(dir,{name,version,localInstall:false});
  assert.ok(options.applicationVersion.includes(version));
  assert.doesNotMatch(options.applicationVersion,/development-|malformed|undefined|null/);
  assert.equal(options.iconPath,undefined);
 }
});

test('the native GTK About dialog displays the build and loads its logo',screenshotDisplayOptions(),async t=>{
 const dir=resourcesFor(t),env=desktopEnvironment();
 delete env.NODE_TEST_CONTEXT;
 await writeLinuxRuntimeResources(dir,{version,buildId,revision:null},'45.0.0');
 const electron=createRequire(import.meta.url)('../node_modules/electron');
 const driver=fileURLToPath(new URL('./linux-about-driver.mjs',import.meta.url));
 const {stdout}=await promisify(execFile)(electron,['--gtk-version=3',driver,dir,version],{env,timeout:25000});
 assert.ok(stdout.includes(version)&&stdout.includes(buildId),stdout);
});
