import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {isNewTabURL} from '../new-tab-url.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const require=createRequire(import.meta.url);
test('only the exact local homepage identity is trusted',()=>{
 assert.equal(isNewTabURL('cloustra://newtab/'),true);
 for(const value of ['https://newtab/','cloustra://other/','cloustra://newtab/app.mjs','cloustra://user@newtab/','cloustra://newtab:123/','cloustra://newtab/?script=1','cloustra://newtab/#token','file:///app.mjs',undefined])assert.equal(isNewTabURL(value),false,String(value));
});
test('real desktop homepage stays local until interaction, saves shortcuts and protects application files',async()=>{
 const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_TEST_CONTEXT','NODE_OPTIONS','NODE_PATH'])delete env[key];
 const profile=await mkdtemp(join(tmpdir(),'cloustra-homepage-'));
 const child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./new-tab-driver.mjs',import.meta.url)),profile],{env,stdio:['ignore','pipe','pipe'],windowsHide:true});let stdout='',stderr='';
 child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr=(stderr+v).slice(-2500));const timer=setTimeout(()=>child.kill(),40000);
 try{const [code]=await once(child,'exit');assert.equal(code,0,stderr);assert.match(stdout,/"homepageChecksPassed":true/,'Homepage checks did not finish: '+stdout+'\n'+stderr);}finally{clearTimeout(timer);if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
});
