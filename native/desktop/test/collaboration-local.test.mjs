import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
test('local desktop startup and collaboration stay available while cloud authorization is hanging or offline',async()=>{
 const profile=await mkdtemp(join(tmpdir(),'collaboration-local-'));
 const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_TEST_CONTEXT','NODE_OPTIONS','NODE_PATH'])delete env[key];
 const child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./collaboration-local-driver.mjs',import.meta.url)),profile],{env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr=(stderr+v).slice(-2500));let timedOut=false;const timer=setTimeout(()=>{timedOut=true;child.kill();},30000);
 try{const [code]=await once(child,'exit');assert.equal(timedOut,false,'Electron fixture did not shut down: '+stderr+' '+stdout);assert.equal(code,0,stderr+'\n'+stdout);assert.match(stdout,/collaboration-local:passed/);}finally{clearTimeout(timer);child.kill();await rm(profile,{recursive:true,force:true});}
});
