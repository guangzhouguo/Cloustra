#!/usr/bin/env node
// Artifact verification only: no Codex send, login, app launch, or external API calls.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertDirectArtifacts, assertFileSearchRuntime } from './build-portable.mjs';
import { assertDocumentEngine } from './stage-document-engine.mjs';
import {readPackageProduct} from './product-package-lib.mjs';

const archive=resolve(process.argv[2]??'');
assert.ok(/\.(?:zip|tar\.gz)$/.test(archive),'Pass a portable .zip/.tar.gz artifact');
const manifestFile=archive.replace(/\.(?:zip|tar\.gz)$/,'.manifest.json');
const manifest=JSON.parse(readFileSync(manifestFile,'utf8'));
const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
assert.equal(digest(archive),readFileSync(archive+'.sha256','utf8').split(/\s/)[0],'archive checksum');
const temporary=realpathSync(mkdtempSync(join(tmpdir(),'butler relocation smoke ')));
const home=join(temporary,'clean user'),data=join(temporary,'private state');
let launch,environment,port;
async function command(executable,args,options={}){
  const child=spawn(executable,args,{...options,stdio:['ignore','pipe','pipe']});let output='';
  child.stdout.on('data',bytes=>output+=bytes);child.stderr.on('data',bytes=>output+=bytes);
  const code=await new Promise((accept,reject)=>{child.once('error',reject);child.once('close',accept);});
  assert.equal(code,0,`${executable} ${args.join(' ')}\n${output}`);return output;
}
try {
  if(archive.endsWith('.zip'))await command('/usr/bin/ditto',['-x','-k',archive,temporary]);
  else await command('tar',['-xzf',archive,'-C',temporary]);
  const expectedBundle=manifest.platform==='darwin'?(manifest.channel==='development'?'Mac Butler Dev.app':'Cloustra.app'):`Mac-Butler-${manifest.channel==='development'?'Development-':''}${manifest.platform}-${manifest.arch}`;
  assert.ok(manifest.bundleName===undefined||manifest.bundleName===expectedBundle,'channel-specific bundle name');
  let bundle=join(temporary,expectedBundle);
  const payload=manifest.platform==='darwin'?join(bundle,'Contents/Resources/app'):bundle;
  readPackageProduct(payload);
  for(const entry of manifest.files){
    assert.ok(!entry.path.endsWith('.map'),'source maps excluded from artifact');
    const path=join(bundle,entry.path);
    if(entry.link!==undefined)assert.equal(readlinkSync(path),entry.link,entry.path);
    else {assert.equal(lstatSync(path).size,entry.size,entry.path);assert.equal(digest(path),entry.sha256,entry.path);}
  }
  function countFiles(folder){return readdirSync(folder).reduce((count,name)=>{const path=join(folder,name);return count+(lstatSync(path).isDirectory()?countFiles(path):1);},0);}
  assert.equal(countFiles(bundle),manifest.files.length,'every artifact file is inventoried');
  for(const name of ['.local','.codex','.env','src','output'])assert.equal(existsSync(join(payload,name)),false,`no private root: ${name}`);
  for(const name of ['vitest','vite','typescript','tsx'])assert.equal(existsSync(join(payload,'node_modules',name)),false,`no development package: ${name}`);
  const directBinary=readFileSync(join(payload,assertDirectArtifacts(payload,manifest.platform,manifest.arch)));
  if (manifest.fileSearchVersion) assertFileSearchRuntime(payload,manifest.platform,manifest.arch);
  const binary=readFileSync(join(payload,'runtime/bin/node'));
  if(manifest.platform==='linux'){
    assertDocumentEngine(payload,'linux-'+manifest.arch);
    assert.ok(lstatSync(join(payload,'dist/server/server/desktop-document-setup.js')).isFile(),'Linux document setup module');
    assert.equal(binary.subarray(0,5).toString('hex'),'7f454c4602','ELF64 runtime');
    assert.equal(binary.readUInt16LE(18),manifest.arch==='x64'?62:183,'runtime CPU');
    assert.equal(directBinary.subarray(0,5).toString('hex'),'7f454c4602','ELF64 direct addon');
    assert.equal(directBinary.readUInt16LE(18),manifest.arch==='x64'?62:183,'direct addon CPU');
    const native=readFileSync(join(payload,`node_modules/node-pty/prebuilds/linux-${manifest.arch}/pty.node`));
    assert.equal(native.readUInt16LE(18),manifest.arch==='x64'?62:183,'PTY CPU');
    const sharpFile=manifest.files.find(entry=>entry.path.startsWith(`node_modules/@img/sharp-linux-${manifest.arch}/`)&&entry.path.endsWith('.node'));
    assert.ok(sharpFile,'target Sharp addon');
    assert.equal(readFileSync(join(bundle,sharpFile.path)).readUInt16LE(18),manifest.arch==='x64'?62:183,'Sharp CPU');
  }else {
    assert.equal(binary.subarray(0,4).toString('hex'),'cffaedfe','Mach-O runtime');
    assert.equal(binary.readUInt32LE(4),manifest.arch==='arm64'?0x100000c:0x1000007,'runtime CPU');
    assert.equal(directBinary.subarray(0,4).toString('hex'),'cffaedfe','Mach-O direct addon');
    assert.equal(directBinary.readUInt32LE(4),manifest.arch==='arm64'?0x100000c:0x1000007,'direct addon CPU');
    assert.equal(readFileSync(join(bundle,'Contents/MacOS/MacButler')).readUInt32LE(4),manifest.arch==='arm64'?0x100000c:0x1000007,'native shell CPU');
    if(manifest.channel==='stable'){
      const {verifyMacDesktop}=await import('./package-mac-stable.mjs');
      await verifyMacDesktop(bundle,manifest);
    }
    await command('/usr/bin/codesign',['--verify','--deep','--strict',bundle]);
  }
  console.log(JSON.stringify({archive,filesVerified:manifest.files.length,privateRootsExcluded:true,target:`${manifest.platform}-${manifest.arch}`}));
  if(manifest.platform!==process.platform||manifest.arch!==process.arch){
    console.log('Cross-target manifest/binary verification passed; runtime not executed on this host.');
  }else {
    mkdirSync(home,{mode:0o700});mkdirSync(join(home,'.codex'),{mode:0o700});mkdirSync(data,{mode:0o700});
    const socket=createServer();await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));port=socket.address().port;await new Promise(resolve=>socket.close(resolve));
    environment={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:home,CODEX_HOME:join(home,'.codex'),MAC_BUTLER_DATA_DIR:data,MAC_BUTLER_PORT:String(port),
      BUTLER_DEV_DATA_DIR:data,BUTLER_DEV_PORT:String(port),
      MAC_BUTLER_CODEX_BIN:join(home,'missing-codex'),MAC_BUTLER_CODEX_CLI:join(home,'missing-codex'),MAC_BUTLER_CODEX_SOCKET:join(home,'missing.sock'),
      MAC_BUTLER_DEEPSEEK_KEY_FILE:join(home,'missing-key'),DEEPSEEK_API_KEY:'',NODE_OPTIONS:'',NODE_PATH:''};
    console.log('Lifecycle check starts with a clean environment; portable.sh adds its normal Homebrew/user PATH entries. Native and document child probes use a separate strict system PATH.');
    const linux=manifest.platform==='linux';
    launch=join(payload,linux?'mac-butler':'scripts/portable.sh');
    await command('/bin/sh',[launch,'start'],{env:environment,cwd:home});
    const health=await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();assert.equal(health.app,'mac-butler');
    const computerSetup=await (await fetch(`http://127.0.0.1:${port}/api/computers/setup`)).json();
    assert.equal(computerSetup.channel,manifest.channel,'installed server enforces the packaged release channel');
    if(manifest.channel==='stable'){
      assert.equal(computerSetup.canManage,false,'stable installer cannot invite or manage computers');
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/computers/admin`)).status,403,'stable management API is disabled');
    }
    const page=await (await fetch(`http://127.0.0.1:${port}/`)).text();assert.match(page,/<!doctype html>/i);
    assert.ok(existsSync(join(data,'server.pid')));assert.equal(existsSync(join(payload,'.local')),false,'payload remains immutable');
    await command(join(payload,'runtime/bin/node'),['--input-type=module','-e',`import sharp from 'sharp';import pty from 'node-pty';import {DeepSeekHarness} from '@deepseek-ai/dsh-sdk-client';const bytes=await sharp({create:{width:1,height:1,channels:3,background:'white'}}).png().toBuffer();if(!bytes.length||typeof DeepSeekHarness!=='function')throw Error('native dependency unavailable');const child=pty.spawn('/bin/echo',['portable-pty-ok'],{cwd:process.cwd(),env:{PATH:'/usr/bin:/bin'}});let text='';child.onData(value=>text+=value);child.onExit(({exitCode})=>{if(exitCode!==0||!text.includes('portable-pty-ok'))process.exitCode=1;});`],{cwd:payload,env:environment});
    let managedEngine;
    if(linux){
      // Check first launch before any manual recheck can hide a missing installation.
      const engine=JSON.parse(readFileSync(join(payload,'dist/server/document-workers/engine.json'),'utf8'));
      const python=join(data,'document-engines',engine.sha256,'bin/python');
      assert.equal(digest(python),engine.files['bin/python'],'first launch installed the packaged Linux runtime');
      managedEngine={python,sha256:engine.files['bin/python'],installed:lstatSync(python,{bigint:true})};
    }else if(manifest.documents){
      const versions=readdirSync(join(data,'document-engines')).filter(name=>/^[a-f0-9]{64}$/.test(name));
      assert.equal(versions.length,1,'first launch installed the packaged Mac runtime');
      const python=join(data,'document-engines',versions[0],'bin/python');
      managedEngine={python,sha256:digest(python),installed:lstatSync(python,{bigint:true})};
      const probe=join(data,'document-probe.mjs');
      copyFileSync(new URL('../tests/helpers/portable-document-probe.mjs',import.meta.url),probe);
      copyFileSync(new URL('../tests/helpers/notability-fixture.py',import.meta.url),join(data,'notability-fixture.py'));
      for(const kind of ['pptx','xlsx'])copyFileSync(new URL(`../tests/fixtures/portable/sample.${kind}`,import.meta.url),join(data,'sample.'+kind));
      console.log(await command(join(payload,'runtime/bin/node'),[probe,payload,data],{cwd:payload,env:environment}));
    }
    if(linux||manifest.documents){
      const {csrfToken}=await(await fetch(`http://127.0.0.1:${port}/api/bootstrap`)).json();
      const checked=await fetch(`http://127.0.0.1:${port}/api/host/recheck`,{
        method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':csrfToken},body:'{}',signal:AbortSignal.timeout(30000),
      });
      assert.equal(checked.status,200);
      const capabilities=await checked.json();
      assert.equal(capabilities.features.find(item=>item.id==='layered-images')?.state,'partial');
      assert.equal(capabilities.features.find(item=>item.id==='documents')?.state,'available');
    }
    await command('/bin/sh',[launch,'stop'],{env:environment,cwd:home});
    await assert.rejects(fetch(`http://127.0.0.1:${port}/api/health`));
    assert.equal(existsSync(join(data,'server.pid')),false);
    if(linux){
      // Simulate replacing the application path while retaining the same engine and user data.
      const relocated=join(temporary,'Updated '+expectedBundle);
      renameSync(bundle,relocated);
      bundle=relocated;
      launch=join(bundle,'mac-butler');
    }
    await command('/bin/sh',[launch,'start'],{env:environment,cwd:home});
    assert.equal((await(await fetch(`http://127.0.0.1:${port}/api/health`)).json()).app,'mac-butler');
    await command('/bin/sh',[launch,'stop'],{env:environment,cwd:home});
    launch=undefined;
    if(managedEngine){
      const {python,sha256,installed}=managedEngine;
      const reused=lstatSync(python,{bigint:true});
      assert.equal(reused.ino,installed.ino,'unchanged runtime reused on restart');
      assert.equal(reused.ctimeNs,installed.ctimeNs,'cached runtime not rewritten');
      // Damage only the disposable test cache and exercise the same PDF/image check used by startup.
      rmSync(python);
      const repaired=await command('/bin/sh',[linux?join(bundle,'mac-butler'):join(payload,'scripts/portable.sh'),'setup-documents'],{env:environment,cwd:home});
      assert.match(repaired,/Bundled PDF and image engines ready/);
      assert.equal(digest(python),sha256,'setup restored the missing runtime');
    }
    assert.equal(countFiles(bundle),manifest.files.length,'launching and rendering must not write inside the application');
    for(const entry of manifest.files)if(entry.link===undefined)assert.equal(digest(join(bundle,entry.path)),entry.sha256,`application remains immutable: ${entry.path}`);
    console.log('Relocated HTTP service, external data isolation, bundled native dependencies and safe stop passed. No Codex conversation was opened or sent.');
  }
}catch(error){
  const log=join(data,'server.log');if(existsSync(log))console.error(readFileSync(log,'utf8').slice(-8192));
  throw error;
}finally{
  if(launch)try{await command('/bin/sh',[launch,'stop'],{env:environment});}catch(error){console.error(error.message);}
  rmSync(temporary,{recursive:true,force:true});
}
