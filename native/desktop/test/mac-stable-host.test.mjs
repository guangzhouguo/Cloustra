import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {sealDirectory} from '../../../scripts/release-lib.mjs';
import {createHost,resolveHostRuntime,startBrowserWithHost} from '../host.mjs';

const onMac={skip:process.platform!=='darwin'};
const scripts=fileURLToPath(new URL('../../../scripts/',import.meta.url));

async function fixture(t){
 const home=await realpath(await mkdtemp(join(tmpdir(),'cloustra stable-')));
 t.after(()=>rm(home,{recursive:true,force:true}));
 const root=join(home,'云舱 Cloustra.app/Contents/Resources/app'),node=join(root,'runtime/bin/node');
 const config={root,node,channel:'stable'},environment={HOME:home,PATH:'/usr/bin:/bin'};
 const release={format:1,application:'mac-butler',version:'1.0.4',buildId:'stable-fixture',builtAt:new Date().toISOString(),revision:'a'.repeat(40),apiVersion:1,channel:'stable',tag:'v1.0.4'};
 for(const name of ['client','server']){
  const dir=join(root,'dist',name);
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,'release-info.json'),JSON.stringify(release));
  sealDirectory(dir);
 }
 await mkdir(dirname(node),{recursive:true});
 await writeFile(node,'#!/bin/sh\nexec "'+process.execPath+'" "$@"\n',{mode:0o700});
 const receipt=join(root,'installation.json');
 await writeFile(receipt,JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:release.buildId}));
 await mkdir(join(root,'scripts'));
 await symlink(join(scripts,'../node_modules'),join(root,'node_modules'),'dir');
 for(const script of ['service-start','release-lib','codex-connection-paths','product-package-lib','product-release-lib']){
  await copyFile(join(scripts,script+'.mjs'),join(root,'scripts',script+'.mjs'));
 }
 // Exercise the packaged Node and service launcher, without ever running a host or reading a login.
 await writeFile(join(root,'scripts/cloud-inbox-login.mjs'),'');
 const calls=join(home,'calls');
 await writeFile(join(root,'scripts/lifecycle.mjs'),`
  import {appendFileSync} from 'node:fs';
  const env=process.env;
  appendFileSync(env.HOME+'/calls',JSON.stringify({action:process.argv[2],root:process.cwd(),channel:env.BUTLER_NATIVE_CHANNEL,
   data:env.MAC_BUTLER_DATA_DIR,port:env.MAC_BUTLER_PORT,dev:env.BUTLER_DEV_DATA_DIR,options:env.NODE_OPTIONS})+'\\n');
 `);
 const runtime=overrides=>resolveHostRuntime(config,{environment:{...environment,...overrides}});
 return {config,runtime,home,root,receipt,calls,environment};
}

test('Mac stable keeps the Swift data and pairing service, pins 4317 and starts/stops only its own bundled host',onMac,async t=>{
 const {runtime,home,root,calls,environment}=await fixture(t);
 const data=join(home,'Library/Application Support/Mac Butler');
 await mkdir(data,{recursive:true,mode:0o700});
 await writeFile(join(data,'existing-user'),'retained');
 const env={...environment,MAC_BUTLER_PORT:'4327',BUTLER_DEV_DATA_DIR:join(home,'development'),NODE_OPTIONS:'--bad-flag'};
 const resolved=await runtime(env);
 const services=[];
 const host=createHost(resolved,{environment:env,keychain:async(_bin,args)=>{
  services.push(args[args.indexOf('-s')+1]);return {stdout:'https://zcode.z.ai/remote/v4?sid=fixture&hash=fixture'};
 }});
 assert.equal(host.homeURL,'http://127.0.0.1:4317/');
 assert.equal(host.dataDir,data);
 assert.equal(host.browserSourceConfig,join(data,'native-browser.json'));
 assert.ok(await host.pairingURL());
 assert.deepEqual(services,['com.macbutler.zcode']);
 env.MAC_BUTLER_DATA_DIR=env.BUTLER_DEV_DATA_DIR;
 await Promise.all([host.start(),host.start()]);
 await host.stop();
 assert.deepEqual((await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse),['start','stop'].map(action=>({action,root,channel:'stable',data,port:'4317'})));
 assert.equal(await readFile(join(data,'existing-user'),'utf8'),'retained');
 const custom=join(home,'private user data');
 assert.equal((await runtime({MAC_BUTLER_DATA_DIR:custom})).dataDir,custom);
 // Starting the installed app via a development host inherits its root,
 // channel and resolved data, even when no development override is set.
 const source=join(home,'source');
 const inherited={MAC_BUTLER_ROOT:source,MAC_BUTLER_RELEASE_CHANNEL:'development',MAC_BUTLER_PORT:'4327'};
 assert.equal((await runtime({...inherited,MAC_BUTLER_DATA_DIR:join(source,'.local/development')})).dataDir,data);
 assert.equal((await runtime({...inherited,MAC_BUTLER_DATA_DIR:custom})).dataDir,custom);
});
test('Mac stable rejects development directories, aliases and unverified or replaced payloads before invoking lifecycle',onMac,async t=>{
 const {config,runtime,home,root,calls,receipt,environment}=await fixture(t);
 const support=join(home,'Library/Application Support');
 await mkdir(support,{recursive:true});
 await symlink(support,join(home,'alias'),'dir');
 const customDev=join(home,'dev-instance');
 for(const data of [join(support,'Mac Butler Dev'),join(home,'alias/mac butler dev'),join(home,'repo/.local/development'),join(support,'Butler Browser Dev'),customDev,join(root,'state')]){
  await assert.rejects(runtime({MAC_BUTLER_DATA_DIR:data,BUTLER_DEV_DATA_DIR:customDev}),/数据目录|external/);
 }
 await assert.rejects(resolveHostRuntime({...config,node:process.execPath},{environment}));
 assert.throws(()=>createHost(config));
 const resolved=await runtime();
 assert.throws(()=>createHost({...resolved,homeURL:'http://127.0.0.1:4327/'}));
 const host=createHost(resolved,{environment});
 await writeFile(join(root,'dist/client/extra.js'),'tampered');
 await assert.rejects(host.start());
 await rm(join(root,'dist/client/extra.js'));
 await writeFile(join(root,'product-release.json'),'{}');
 await assert.rejects(host.start());
 await rm(join(root,'product-release.json'));
 await rm(receipt);
 await assert.rejects(runtime(),/安装标记/);
 await assert.rejects(host.start());
 await assert.rejects(host.stop());
 const info=join(root,'dist/server/release-info.json');
 const replacement={...JSON.parse(await readFile(info,'utf8')),buildId:'stable-other'};
 await writeFile(info,JSON.stringify(replacement));
 await writeFile(receipt,JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:replacement.buildId}));
 await assert.rejects(host.stop(),/不匹配/);
 await rm(config.node);await symlink(process.execPath,config.node);
 await assert.rejects(runtime(),/不匹配/);
 await assert.rejects(readFile(calls),{code:'ENOENT'});
});
test('Mac stable does not expose the workbench until the lifecycle confirms the local service',onMac,async()=>{
 const events=[];
 const browser={setHostState:(_text,ready)=>events.push(ready)};
 const open=()=>{events.push('window');return browser;};
 let failed=true;
 const host={channel:'stable',async start(){events.push('start');if(failed)throw Error('old');},async stop(){events.push('stop');failed=false;}};
 assert.equal(await startBrowserWithHost(host,open,async()=> 'quit'),null);
 assert.deepEqual(events,['start']);
 assert.equal(await startBrowserWithHost(host,open,async()=> 'restart'),browser);
 assert.deepEqual(events,['start','start','stop','start','window',true]);
});
