import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
test('two ordinary Electron windows take and return a tab that navigates to another site',{timeout:30000},async()=>{
 const profile=await mkdtemp(join(tmpdir(),'cloustra-login-test-'));
 const env={...process.env};
 for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[name];
 const electron=createRequire(import.meta.url)('electron');
 const child=spawn(electron,[fileURLToPath(new URL('./task-login-driver.mjs',import.meta.url)),profile],{env,stdio:['ignore','ignore','pipe'],timeout:25000});
 let output='';
 child.stderr.on('data',chunk=>{output=(output+chunk).slice(-2400);});
 try{const [code]=await once(child,'exit');assert.equal(code,0,output);}
 finally{child.kill();await rm(profile,{recursive:true,force:true,maxRetries:3});}
});
