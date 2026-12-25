import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
const require=createRequire(import.meta.url),root=fileURLToPath(new URL('../../../',import.meta.url));
test('native owned views preserve real browsing identity, host session and child documents',async()=>{
 await promisify(execFile)(process.execPath,[join(root,'scripts/prepare-desktop-browser.mjs')],{cwd:root,timeout:30000});
 const profile=await mkdtemp(join(tmpdir(),'native-browser-fixture-')),env={...process.env};for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[name];let child,timer;
 try{child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./native-browser-driver.mjs',import.meta.url)),profile],{env,stdio:['ignore','pipe','pipe']});timer=setTimeout(()=>child.kill(),45000);let stdout='',stderr='';child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr=(stderr+value).slice(-5000));const [code]=await once(child,'exit');assert.equal(code,0,stderr+'\n'+stdout);const result=stdout.split('\n').map(line=>{try{return JSON.parse(line)}catch{return null}}).find(value=>value?.nativeBrowserChecksPassed);assert.ok(result,stdout);assert.equal(result.webdriver,false);assert.equal(result.headlessUserAgent,false);assert.equal(result.hostSessionShared,true);assert.equal(result.framesUpdated,8);assert.equal(result.resourceBytesValid,true);assert.equal(result.foreignOwnerDenied,true);assert.equal(result.unrelatedViewRetained,true);
 }finally{clearTimeout(timer);if(child?.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
