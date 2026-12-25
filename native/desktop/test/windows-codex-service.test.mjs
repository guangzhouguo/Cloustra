import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {prepareWindowsCodexService} from '../windows-codex-service.mjs';

function fixture(overrides={}){
 const calls=[],reads=[],checks=[],localAppData=resolve('fixture-appdata');
 return {calls,reads,checks,options:{platform:'win32',localAppData,
  environment:{CODEX_HOME:resolve('existing-codex-home'),NODE_OPTIONS:'injected',NODE_PATH:'injected',ELECTRON_RUN_AS_NODE:'1'},
  read:async file=>{reads.push(file);return JSON.stringify({name:'@openai/codex',version:'0.165.0-alpha.1.2'});},
  check:async file=>{checks.push(file);},execute:async(...args)=>{calls.push(args);},...overrides}};
}

test('does not inspect a service package or run commands on other platforms',async()=>{
 const f=fixture({platform:'darwin'});assert.equal((await prepareWindowsCodexService(f.options)).reason,'not-windows');
 assert.deepEqual(f.reads,[]);assert.deepEqual(f.checks,[]);assert.deepEqual(f.calls,[]);
});
test('starts only the pinned existing CLI, preserves Codex home and removes interpreter overrides',async()=>{
 const f=fixture();const status=await prepareWindowsCodexService(f.options);
 const [executable,args,options]=f.calls[0];
 assert.deepEqual(status,{ready:true,executable});
 assert.equal(executable,join(f.options.localAppData,'Programs','Cloustra Codex Service','0.165.0-alpha.1.2','node_modules','@openai','codex-win32-x64','vendor','x86_64-pc-windows-msvc','bin','codex.exe'));
 assert.deepEqual(args,['app-server','daemon','start']);assert.equal(options.shell,undefined);
 assert.equal(options.env.CODEX_HOME,f.options.environment.CODEX_HOME);assert.equal(options.env.CODEX_MANAGED_BY_NPM,'1');
 for(const key of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'])assert.equal(options.env[key],undefined);
 assert.equal(options.windowsHide,true);assert.equal(options.timeout,30000);
 assert.equal(f.reads.length,1);assert.ok(f.reads[0].endsWith(join('codex','package.json')));
 assert.equal(f.options.environment.NODE_OPTIONS,'injected');
});
test('missing or incompatible packages never execute a fallback or installer',async()=>{
 for(const overrides of [{read:async()=>{throw Error('not installed');}},{read:async()=>JSON.stringify({name:'@openai/codex',version:'other'})},{check:async()=>{throw Error('missing executable');}}]){
  const f=fixture(overrides);assert.equal((await prepareWindowsCodexService(f.options)).ready,false);assert.deepEqual(f.calls,[]);
 }
});
test('startup failure is reported without a retry or changes to existing sessions',async()=>{
 let attempts=0;const f=fixture({execute:async()=>{attempts++;throw Error('fixture failure');}});
 assert.deepEqual(await prepareWindowsCodexService(f.options),{ready:false,reason:'startup-failed'});assert.equal(attempts,1);
});

test('development can launch the local host after verifying the executable while the Windows daemon is still starting',async()=>{
 const {promise,resolve:complete}=Promise.withResolvers();
 const f=fixture({background:true,execute:()=>promise});
 const state=await prepareWindowsCodexService(f.options);
 assert.deepEqual(state,{ready:false,starting:true,executable:f.checks[0]});
 assert.ok(state.executable.endsWith('codex.exe'));
 complete();
 const missing=fixture({background:true,check:async()=>{throw Error('missing executable');}});
 assert.deepEqual(await prepareWindowsCodexService(missing.options),{ready:false,reason:'missing-package'});
 assert.equal(missing.calls.length,0);
});
