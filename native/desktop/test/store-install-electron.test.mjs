import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
test('real shell one-click store installation confirms permissions and stops stale navigation without exposing a page bridge',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'store-install-electron-')),env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];let child,timer;
 try{child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./store-install-driver.mjs',import.meta.url)),profile],{env,stdio:['ignore','pipe','pipe']});timer=setTimeout(()=>child.kill(),30000);let stdout='',stderr='';child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr=(stderr+value).slice(-5000));const [code]=await once(child,'exit');assert.equal(code,0,stderr+'\n'+stdout);assert.ok(stdout.includes('"storeInstallChecksPassed":true'),stdout);
 }finally{clearTimeout(timer);if(child?.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
