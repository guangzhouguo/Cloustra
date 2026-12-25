import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHost} from '../host.mjs';
import {codexDaemonEnvironment} from '../codex-network.mjs';

test('Linux cold start gives the shared Codex daemon the system proxy before launching it',{skip:process.platform!=='linux'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-cold-start-'));
 try{
  await mkdir(join(root,'dist/server'),{recursive:true});await mkdir(join(root,'scripts'));
  await writeFile(join(root,'dist/server/release-info.json'),JSON.stringify({channel:'development'}));
  await writeFile(join(root,'scripts/service-start.mjs'),'');
  const bin=join(root,'codex');
  const quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
  await writeFile(bin,`#!/bin/sh
exec ${quote(process.execPath)} -e 'require("node:fs").writeFileSync("daemon-env.json",JSON.stringify({https:process.env.HTTPS_PROXY,http:process.env.http_proxy,bypass:process.env.NO_PROXY}))'
`,{mode:0o700});
  const environment={PATH:process.env.PATH,HOME:process.env.HOME,MAC_BUTLER_CODEX_BIN:bin};
  const queries=[];
  const host=createHost({root,node:process.execPath},{environment,resolveProxy:async url=>{queries.push(url);return 'PROXY 127.0.0.1:17897; DIRECT';}});
  await host.start();
  const daemon=JSON.parse(await readFile(join(root,'daemon-env.json'),'utf8'));
  assert.equal(daemon.https,'http://127.0.0.1:17897');
  assert.equal(daemon.http,'http://127.0.0.1:17897');
  for(const host of ['localhost','127.0.0.1','::1'])assert.ok(daemon.bypass.split(',').includes(host));
  assert.deepEqual(new Set(queries),new Set(['http://chatgpt.com','https://chatgpt.com']));
  assert.equal(environment.HTTPS_PROXY,undefined);

  // A failed proxy lookup must not leave behind a daemon with direct networking.
  await rm(join(root,'daemon-env.json'));
  const blocked=createHost({root,node:process.execPath},{environment,resolveProxy:async()=>{throw Error('proxy unavailable');}});
  assert.match(await blocked.start(),/系统代理.*未启动 Codex/);
  await assert.rejects(readFile(join(root,'daemon-env.json')),error=>error.code==='ENOENT');
 }finally{await rm(root,{recursive:true,force:true});}
});

test('explicit proxy environments win without consulting system settings',async()=>{
 for(const key of ['HTTP_PROXY','https_proxy','ALL_PROXY','all_proxy']){
  const env={[key]:'http://explicit.example:8080',NO_PROXY:'custom.internal'};
  assert.deepEqual(await codexDaemonEnvironment(env,{resolveProxy:()=>assert.fail('explicit proxy must win')}),env);
 }
});

test('direct networking is preserved and different HTTP/HTTPS routes stay separate',async()=>{
 const direct=await codexDaemonEnvironment({PATH:'/bin'},{resolveProxy:async()=> 'DIRECT; PROXY fallback.example:8080'});
 assert.deepEqual(direct,{PATH:'/bin'});
 const env=await codexDaemonEnvironment({NO_PROXY:'custom.internal',no_proxy:'other.internal'},{resolveProxy:async url=>url.startsWith('https:')?'PROXY [::1]:7897':'DIRECT'});
 assert.equal(env.HTTPS_PROXY,'http://[::1]:7897');assert.equal(env.https_proxy,env.HTTPS_PROXY);
 assert.equal(env.HTTP_PROXY,'');assert.equal(env.http_proxy,'');
 assert.ok(env.NO_PROXY.includes('custom.internal'));assert.ok(env.no_proxy.includes('other.internal'));
});

test('SOCKS uses proxy DNS and unsupported or stalled settings reject before a daemon can start',async()=>{
 const env=await codexDaemonEnvironment({},{resolveProxy:async()=> 'SOCKS5 localhost:1080'});
 assert.equal(env.HTTPS_PROXY,'socks5h://localhost:1080');
 for(const route of ['PROXY bad:0','PROXY bad:65536','PROXY user:secret@proxy:80','UNKNOWN proxy:80','']){
  await assert.rejects(codexDaemonEnvironment({},{resolveProxy:async()=>route}));
 }
 await assert.rejects(codexDaemonEnvironment({},{resolveProxy:()=>new Promise(()=>{}),timeoutMs:20}),/timed out/);
});
