import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
const source = dirname(fileURLToPath(import.meta.url));

// Prevents packaging runtime state, source credentials or arbitrary source symlinks.
test('staging includes only allowlisted application payload and rejects a symlink escape', async () => {
  const {stageApplication} = await import('./build-portable.mjs');
  const temp=mkdtempSync(join(tmpdir(),'butler-package-')), input=join(temp,'source'), output=join(temp,'payload');
  try {
    for(const file of ['src/shared/private-files.mjs','dist/server/shared/private-files.mjs','scripts/lib/windows-process.mjs','dist/client/index.html','dist/server/server/index.js','dist/chrome-extension/manifest.json','scripts/install-chrome-bridge.mjs','scripts/chrome-bridge-setup.mjs','scripts/lifecycle.mjs','scripts/release-lib.mjs','scripts/restart-after-setup.mjs','scripts/portable.sh','scripts/cloud-inbox-login.mjs','scripts/codex-shared-session.mjs','scripts/codex-desktop-relay.mjs','scripts/codex-connection-install.mjs','scripts/codex-connection-paths.mjs','scripts/host-setup.mjs','scripts/codex-desktop-autostart.mjs','scripts/codex-discovery.mjs','scripts/uw-document-worker.py','scripts/uw-office-worker.py','scripts/paint-patch.py','scripts/paint_layered.py','scripts/pdf-preview-worker.py','scripts/codex-native-routing.mjs','scripts/codex-native-permissions.mjs','scripts/codex-native-proxy.mjs','scripts/codex-desktop-sidecar.mjs','scripts/notability/worker.py','scripts/notability/ntb.py','scripts/notability/INKTEROP-LICENSE','scripts/notability/UPSTREAM.md','docs/install/portable.md','docs/linux-codex-setup.md','package.json','package-lock.json','.local/credentials.json','.codex/auth.json','.env','output/private.txt']) {
      mkdirSync(dirname(join(input,file)),{recursive:true}); writeFileSync(join(input,file),file.endsWith('package.json')?'{}':'fixture');
    }
    const processHelper='native/desktop/updates/independent-process.mjs';
    mkdirSync(dirname(join(input,processHelper)),{recursive:true});
    cpSync(join(source,'..',processHelper),join(input,processHelper));
    for(const name of ['portable-environment.mjs','product-release-lib.mjs','product-package-lib.mjs','desktop-update.mjs','desktop-update-lib.mjs','desktop-update-agent.mjs','codex-desktop-autostart.mjs'])writeFileSync(join(input,'scripts',name),'fixture');
    const helpers=['lifecycle.mjs','host-setup.mjs','release-lib.mjs','lib/windows-process.mjs'];
    for(const helper of helpers)cpSync(join(source,helper),join(input,'scripts',helper));
    stageApplication(input,output);
    assert.equal(existsSync(join(output,'src')),false,'portable builds must not ship a source root');
    for(const helper of helpers){
      const path=join(output,'scripts',helper);
      const specifier=readFileSync(path,'utf8').match(/['"]([^'"]+\/shared\/private-files\.mjs)['"]/);
      assert.ok(specifier,helper);
      assert.equal(join(dirname(path),specifier[1]),join(output,'dist/server/shared/private-files.mjs'));
    }
    assert.ok(existsSync(join(output,'dist/server/server/index.js')));
    assert.ok(existsSync(join(output,'INSTALL.md')));
    assert.ok(existsSync(join(output,processHelper)));
    for(const file of ['codex-desktop-autostart','codex-desktop-sidecar','codex-desktop-relay','codex-native-permissions','codex-native-routing','codex-native-proxy'])assert.equal(existsSync(join(output,'scripts',file+'.mjs')),false);
    for(const file of ['dist/chrome-extension/manifest.json','scripts/install-chrome-bridge.mjs','scripts/chrome-bridge-setup.mjs','scripts/paint_layered.py','scripts/pdf-preview-worker.py','scripts/notability/worker.py','scripts/notability/ntb.py','scripts/notability/INKTEROP-LICENSE'])assert.ok(existsSync(join(output,file)),file+' must work after installation');
    for(const file of ['.local','.codex','.env','output'])assert.equal(existsSync(join(output,file)),false);
    const link = join(input,'dist/client/leak');
    if (process.platform === 'win32') {
      symlinkSync(join(input,'output'), link, 'junction');
    } else {
      symlinkSync(join(input,'.env'), link);
    }
    assert.throws(()=>stageApplication(input,join(temp,'escape')),/symlink/i);
    rmSync(link);
    writeFileSync(join(input,'dist/client/.env'),'private=fixture');
    assert.throws(()=>stageApplication(input,join(temp,'nested-secret')),/private/i);
    rmSync(join(input,'dist/client/.env'));
    writeFileSync(join(input,'dist/server/computer-admin.json'),'{"secret":"fixture-management-key"}');
    assert.throws(()=>stageApplication(input,join(temp,'management-secret')),/private/i);
    rmSync(join(input,'dist/server/computer-admin.json'));
    for(const name of ['desktop-updates-app.pem','desktop-updates-token','desktop-updates-github-app.json']){
      writeFileSync(join(input,'dist/server',name),'fixture-private-updater-credential');
      assert.throws(()=>stageApplication(input,join(temp,'update-secret-'+name)),/private/i);
      rmSync(join(input,'dist/server',name));
    }
    writeFileSync(join(input,'dist/client/index.js.map'),'{"sourcesContent":["private source"]}');
    assert.throws(()=>stageApplication(input,join(temp,'source-map')),/source map/i);
  } finally {rmSync(temp,{recursive:true,force:true});}
});

test('runtime archive verification refuses a changed download', async () => {
  const {verifyNodeArchive} = await import('./build-portable.mjs');
  const temp=mkdtempSync(join(tmpdir(),'butler-checksum-'));
  try {const file=join(temp,'node.tar.gz');writeFileSync(file,'tampered');assert.throws(()=>verifyNodeArchive(file,'darwin','arm64'),/checksum/i);}
  finally {rmSync(temp,{recursive:true,force:true});}
});

test('Linux packages require a document engine for the selected target', async () => {
  const {assertDocumentEngine}=await import('./stage-document-engine.mjs');
  const payload=mkdtempSync(join(tmpdir(),'butler linux package '));
  try {
    const workers=join(payload,'dist/server/document-workers'), server=join(payload,'dist/server/server');
    mkdirSync(workers,{recursive:true});mkdirSync(server);
    writeFileSync(join(server,'document-engine.js'),'fixture');
    const archive=join(workers,'engine.tar.xz');
    writeFileSync(archive,'fixture');
    writeFileSync(join(workers,'engine.json'),JSON.stringify({
      target:'linux-arm64',files:{'bin/python':'a','bin/python3.12':'b'},sha256:createHash('sha256').update('fixture').digest('hex')
    }));
    assertDocumentEngine(payload,'linux-arm64');
    assert.throws(()=>assertDocumentEngine(payload,'linux-x64'),/document engine/i);
    writeFileSync(archive,'corrupted');
    assert.throws(()=>assertDocumentEngine(payload,'linux-arm64'),/document engine/i);
  } finally {rmSync(payload,{recursive:true,force:true});}
});

test('Linux and Mac diagnose and setup-documents use the shipped engine offline and keep old packages working', {skip:process.platform==='win32'}, () => {
  const temp=mkdtempSync(join(tmpdir(),'butler Linux # ')), root=join(temp,'App moved'), data=join(temp,'private data');
  try {
    const bin=join(root,'runtime/bin'), scripts=join(root,'scripts'), server=join(root,'dist/server/server');
    const workers=join(root,'dist/server/document-workers');
    for(const dir of [bin,scripts,server,workers])mkdirSync(dir,{recursive:true});
    cpSync(join(source,'portable.sh'),join(scripts,'portable.sh'));
    writeFileSync(join(root,'installation.json'),'{}');
    writeFileSync(join(scripts,'portable-environment.mjs'),"console.log(process.env.MAC_BUTLER_DATA_DIR+'\\n4317\\nstable')");
    symlinkSync(process.execPath,join(bin,'node'));
    const executable=(name,body)=>writeFileSync(join(bin,name),'#!/bin/sh\n'+body+'\n',{mode:0o700});
    executable('uname','echo Linux');
    executable('codex','echo fixture');
    executable('python3','echo legacy >> "$HOME/legacy"; exit 70');
    executable('probe','printf "%s\\n" "$*" >> "$HOME/probes"');
    const run=action=>spawnSync('/bin/sh',[join(scripts,'portable.sh'),action],{
      env:{HOME:temp,PATH:'/usr/bin:/bin',MAC_BUTLER_DATA_DIR:data},encoding:'utf8',timeout:10000
    });
    assert.match(run('diagnose').stdout,/setup-documents/);
    assert.equal(run('setup-documents').status,70);
    writeFileSync(join(server,'document-engine.js'),`
      export async function installDocumentEngine(data) {
        if (data !== process.env.MAC_BUTLER_DATA_DIR) throw Error('Wrong data directory');
        return process.env.MAC_BUTLER_ROOT+'/runtime/bin/probe';
      }
    `);
    writeFileSync(join(workers,'engine.json'),'{}');
    writeFileSync(join(workers,'engine.tar.xz'),'fixture');
    for(const action of ['diagnose','setup-documents']){
      const result=run(action);
      assert.equal(result.status,0,result.stderr);
      assert.doesNotMatch(result.stdout,/run setup-documents/);
      if(action==='diagnose')assert.match(result.stdout,/Office/);
    }
    const probes=readFileSync(join(temp,'probes'),'utf8').trim().split('\n');
    assert.equal(probes.length,2);
    for(const probe of probes)assert.match(probe,/-I -B -c .*pymupdf.*PIL/);
    writeFileSync(join(server,'desktop-document-setup.js'),`
      import {readFileSync} from 'node:fs';
      import {join} from 'node:path';
      import {installDocumentEngine} from './document-engine.js';
      export async function checkDesktopDocuments(root,data,assets){
        if(root!==process.env.MAC_BUTLER_ROOT||assets!==join(root,'dist/server/document-workers')) throw Error('Wrong package');
        const python=await installDocumentEngine(data);
        const missing=readFileSync(join(data,'missing'),'utf8');
        return {python,documents:missing!=='pdf',layeredImages:missing!=='image'};
      }
    `);
    for(const [action,missing] of [['diagnose','pdf'],['setup-documents','image']]){
      writeFileSync(join(data,'missing'),missing);
      assert.equal(run(action).status,1,`${action} must reject a failed ${missing} probe`);
      writeFileSync(join(data,'missing'),'');
      const ready=run(action);
      assert.equal(ready.status,0,ready.stderr);
      assert.match(ready.stdout,/Bundled PDF and image engines ready/);
    }
    assert.deepEqual(readFileSync(join(temp,'probes'),'utf8').trim().split('\n'),probes,'current packages use the shared check only');
    executable('uname','echo Darwin');
    writeFileSync(join(root,'runtime/documents.json'),'{}');
    writeFileSync(join(root,'runtime/mac-document-engine.json'),'{}');
    for(const action of ['diagnose','setup-documents']){
      const ready=run(action);
      assert.equal(ready.status,0,ready.stderr);
      assert.match(ready.stdout,/Bundled PDF and image engines ready/);
    }
    rmSync(join(server,'document-engine.js'));
    assert.notEqual(run('setup-documents').status,0);
    assert.equal(readFileSync(join(temp,'legacy'),'utf8'),'legacy\n','damaged packages must never run pip');
  } finally {rmSync(temp,{recursive:true,force:true});}
});

// Exercises the actual launcher from a new path containing spaces, with no system Node lookup.
test('portable launcher runs bundled Node and puts state in the supplied external directory', async () => {
  const temp=mkdtempSync(join(tmpdir(),'butler relocated ')), payload=join(temp,'App moved'), data=join(temp,'private data');
  try {
    mkdirSync(join(payload,'scripts'),{recursive:true});mkdirSync(join(payload,'runtime/bin'),{recursive:true});
    assert.ok(existsSync(join(source,'portable.sh')),'portable launcher exists');
    cpSync(join(source,'portable.sh'),join(payload,'scripts/portable.sh'));
    for(const script of ['release-lib.mjs','codex-connection-paths.mjs','portable-environment.mjs','product-release-lib.mjs','product-package-lib.mjs'])cpSync(join(source,script),join(payload,'scripts',script));
    symlinkSync(join(source,'../node_modules'),join(payload,'node_modules'));
    const release={format:1,application:'mac-butler',version:'0.1.0',buildId:'stable-fixture',builtAt:'2026-10-16T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'stable',tag:'v0.1.0'};
    for(const part of ['client','server']){mkdirSync(join(payload,'dist',part),{recursive:true});writeFileSync(join(payload,'dist',part,'release-info.json'),JSON.stringify(release));}
    writeFileSync(join(payload,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:release.buildId}));
    if(process.platform==='darwin'){
      const {packageDataDirectory}=await import('./build-portable.mjs');
      const config=spawnSync(process.execPath,[join(payload,'scripts/portable-environment.mjs')],{env:{HOME:temp,PATH:'/usr/bin:/bin'},encoding:'utf8'});
      assert.equal(config.status,0,config.stderr);
      assert.equal(packageDataDirectory('darwin',false).replace(/^~/,temp),config.stdout.split('\n')[0],'manifest describes the established stable data directory');
    }
    symlinkSync(process.execPath,join(payload,'runtime/bin/node'));
    writeFileSync(join(payload,'scripts/lifecycle.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(process.env.MAC_BUTLER_DATA_DIR+'/proof',JSON.stringify({root:process.env.MAC_BUTLER_ROOT,action:process.argv[2],node:process.execPath}));`);
    const result=spawnSync('/bin/sh',[join(payload,'scripts/portable.sh'),'stop'],{env:{HOME:temp,PATH:'/usr/bin:/bin',MAC_BUTLER_DATA_DIR:data},encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const proof=JSON.parse(readFileSync(join(data,'proof'),'utf8'));
    assert.equal(proof.root,payload);assert.equal(proof.action,'stop');assert.equal(existsSync(join(payload,'.local')),false);
    writeFileSync(join(payload,'scripts/codex-connection-install.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(process.env.MAC_BUTLER_DATA_DIR+'/codex-proof',JSON.stringify(process.argv.slice(2)));`);
    const activate=transport=>spawnSync('/bin/sh',[join(payload,'scripts/portable.sh'),'codex-start'],{env:{HOME:temp,PATH:'/usr/bin:/bin',MAC_BUTLER_DATA_DIR:data,MAC_BUTLER_CODEX_TRANSPORT:transport},encoding:'utf8'});
    const automatic=activate('');
    if(process.platform==='darwin')assert.equal(automatic.status,0,automatic.stderr);
    assert.equal(existsSync(join(data,'codex-proof')),false);
    const activation=activate('sidecar');
    if(process.platform==='darwin'){
      assert.equal(activation.status,0,activation.stderr);
      assert.equal(existsSync(join(data,'codex-proof')),false);
    }else {assert.notEqual(activation.status,0);assert.equal(existsSync(join(data,'codex-proof')),false);}
    const cli=join(temp,'custom codex');writeFileSync(cli,'#!/bin/sh\necho custom-codex-version\n');chmodSync(cli,0o755);
    const diagnosis=spawnSync('/bin/sh',[join(payload,'scripts/portable.sh'),'diagnose'],{env:{HOME:temp,PATH:'/usr/bin:/bin',MAC_BUTLER_DATA_DIR:data,MAC_BUTLER_CODEX_BIN:cli},encoding:'utf8'});
    assert.equal(diagnosis.status,0,diagnosis.stderr);assert.match(diagnosis.stdout,/custom-codex-version/);
  } finally {rmSync(temp,{recursive:true,force:true});}
});

test('installed development launcher ignores stable data and port inherited from another app', () => {
  const temp=mkdtempSync(join(tmpdir(),'butler installed dev ')),payload=join(temp,'Moved App'),stable=join(temp,'stable state');
  try {
    for(const dir of ['scripts','runtime/bin','dist/client','dist/server'])mkdirSync(join(payload,dir),{recursive:true});
    cpSync(join(source,'portable.sh'),join(payload,'scripts/portable.sh'));
    for(const name of ['release-lib.mjs','codex-connection-paths.mjs','product-release-lib.mjs','product-package-lib.mjs'])cpSync(join(source,name),join(payload,'scripts',name));
    if(existsSync(join(source,'portable-environment.mjs')))cpSync(join(source,'portable-environment.mjs'),join(payload,'scripts/portable-environment.mjs'));
    symlinkSync(join(source,'../node_modules'),join(payload,'node_modules'));
    symlinkSync(process.execPath,join(payload,'runtime/bin/node'));
    const release={format:1,application:'mac-butler',version:'0.1.0',buildId:'development-fixture',builtAt:'2026-10-16T00:00:00.000Z',revision:null,apiVersion:1,channel:'development',tag:null};
    for(const part of ['client','server'])writeFileSync(join(payload,'dist',part,'release-info.json'),JSON.stringify(release));
    writeFileSync(join(payload,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',buildId:release.buildId}));
    writeFileSync(join(payload,'scripts/lifecycle.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(process.env.MAC_BUTLER_DATA_DIR+'/proof',JSON.stringify({port:process.env.MAC_BUTLER_PORT,channel:process.env.MAC_BUTLER_RELEASE_CHANNEL}));`);
    const result=spawnSync('/bin/sh',[join(payload,'scripts/portable.sh'),'stop'],{env:{HOME:temp,PATH:'/usr/bin:/bin',MAC_BUTLER_DATA_DIR:stable,MAC_BUTLER_PORT:'4317'},encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const data=process.platform==='darwin'?join(temp,'Library/Application Support/Mac Butler Dev'):join(temp,'.local/share/mac-butler-development');
    assert.deepEqual(JSON.parse(readFileSync(join(data,'proof'),'utf8')),{port:'4327',channel:'development'});
    assert.equal(existsSync(stable),false);assert.equal(existsSync(join(payload,'.local')),false);
    rmSync(join(payload,'installation.json'));
    const missing=spawnSync('/bin/sh',[join(payload,'scripts/portable.sh'),'stop'],{env:{HOME:temp,PATH:'/usr/bin:/bin',MAC_BUTLER_DATA_DIR:stable,MAC_BUTLER_PORT:'4317'},encoding:'utf8'});
    assert.notEqual(missing.status,0,'incomplete installed artifact must not fall back to legacy or source data');
    assert.equal(existsSync(stable),false);assert.equal(existsSync(join(payload,'.local')),false);
  } finally {rmSync(temp,{recursive:true,force:true});}
});

test('cloud login reads external per-user opt-in and leaves a missing opt-in disabled', () => {
  const temp=mkdtempSync(join(tmpdir(),'butler-cloud-optin-')), data=join(temp,'state');
  try {
    mkdirSync(join(temp,'scripts'));mkdirSync(data);
    cpSync(join(source,'cloud-inbox-login.mjs'),join(temp,'scripts/cloud-inbox-login.mjs'));
    cpSync(join(source,'desktop-update-lib.mjs'),join(temp,'scripts/desktop-update-lib.mjs'));
    writeFileSync(join(temp,'scripts/codex-shared-session.mjs'),`import {writeFileSync} from 'node:fs'; writeFileSync(process.env.MAC_BUTLER_DATA_DIR+'/called',process.argv[2]);console.log(JSON.stringify({canSend:true}));`);
    const run=()=>spawnSync(process.execPath,[join(temp,'scripts/cloud-inbox-login.mjs')],{encoding:'utf8',env:{...process.env,MAC_BUTLER_CODEX_TRANSPORT:'sidecar',MAC_BUTLER_DATA_DIR:data}});
    assert.equal(run().status,0);assert.equal(existsSync(join(data,'called')),false);
    writeFileSync(join(data,'cloud-inbox-login.json'),JSON.stringify({autoStartCodex:true}),{mode:0o600});
    const result=run();assert.equal(result.status,0,result.stderr);
    if(process.platform==='darwin')assert.equal(existsSync(join(data,'called')),false);
    else {
      assert.equal(readFileSync(join(data,'called'),'utf8'),'status');
      rmSync(join(data,'called'));
    }
    mkdirSync(data+' Updates',{mode:0o700});
    writeFileSync(join(data+' Updates','active.json'),'malformed-active-transaction',{mode:0o600});
    assert.equal(run().status,0);assert.equal(existsSync(join(data,'called')),false,'an unvalidated upgrade must not launch Codex');
  } finally {rmSync(temp,{recursive:true,force:true});}
});

test('detached setup helper restarts in order with external state and stops on identity refusal', () => {
  const temp=mkdtempSync(join(tmpdir(),'butler-restart-'));
  try {
    mkdirSync(join(temp,'scripts'));
    assert.ok(existsSync(join(source,'restart-after-setup.mjs')),'restart helper exists');
    cpSync(join(source,'restart-after-setup.mjs'),join(temp,'scripts/restart-after-setup.mjs'));
    writeFileSync(join(temp,'scripts/lifecycle.mjs'),`import {appendFileSync} from 'node:fs';appendFileSync(process.env.MAC_BUTLER_DATA_DIR+'/calls',process.argv[2]+'\\n');if(process.env.REFUSE_STOP==='yes')process.exit(1);`);
    const call=extra=>spawnSync(process.execPath,[join(temp,'scripts/restart-after-setup.mjs')],{env:{...process.env,MAC_BUTLER_DATA_DIR:temp,...extra},encoding:'utf8'});
    const result=call({});assert.equal(result.status,0,result.stderr);assert.equal(readFileSync(join(temp,'calls'),'utf8'),'stop\nstart\n');
    rmSync(join(temp,'calls'));
    assert.notEqual(call({REFUSE_STOP:'yes'}).status,0);
    assert.equal(readFileSync(join(temp,'calls'),'utf8'),'stop\n');
  } finally {rmSync(temp,{recursive:true,force:true});}
});
