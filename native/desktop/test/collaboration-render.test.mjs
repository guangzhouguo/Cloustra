import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
test('native collaboration surface is above its caller and follows its visibility without reloading',async()=>{
 const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_TEST_CONTEXT','NODE_OPTIONS','NODE_PATH'])delete env[key];
 const child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./collaboration-render-driver.mjs',import.meta.url))],{env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',v=>stdout+=v);child.stderr.on('data',v=>stderr=(stderr+v).slice(-2500));const timer=setTimeout(()=>child.kill(),15000);
 try{const [code]=await once(child,'exit');assert.equal(code,0,stderr+'\n'+stdout);assert.match(stdout,/collaboration-render:passed/);}finally{clearTimeout(timer);child.kill();}
});
