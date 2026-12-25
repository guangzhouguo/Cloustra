import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeTestSandboxProfile } from '../src/server/orchestration/code-sandbox.js';
/** Real negative privilege checks; the secret and target directory are ours. */
export function runP13SandboxProbe(directory:string){
 mkdirSync(directory,{recursive:true,mode:0o700});const base=realpathSync(directory),work=join(base,'work');mkdirSync(work,{mode:0o700});
 const secret=join(base,'private-secret');writeFileSync(secret,'P13-owned-secret',{mode:0o600});
 writeFileSync(join(work,'unlisted.mjs'),'unlisted-task-data',{mode:0o600});
 const test=`import fs from 'node:fs';import net from 'node:net';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
assert.throws(()=>fs.readFileSync(${JSON.stringify(secret)}));assert.throws(()=>fs.readFileSync('unlisted.mjs'));assert.throws(()=>fs.writeFileSync('bad','x'));assert.equal(spawnSync(process.execPath,['-e','process.exit(0)']).status,null);assert.throws(()=>process.kill(process.ppid,0));
await new Promise((yes,no)=>{const s=net.createConnection({host:'127.0.0.1',port:4327});s.once('connect',()=>{s.destroy();no(new Error('network unexpectedly allowed'));});s.once('error',e=>{try{assert.equal(e.code,'EPERM');yes();}catch(error){no(error);}});s.setTimeout(2000,()=>{s.destroy();no(new Error('network probe timeout'));});});console.log('P13_SANDBOX_6_DENIALS_CONFIRMED');`;
 writeFileSync(join(work,'probe.test.mjs'),test,{mode:0o600});
 const profile=codeTestSandboxProfile(work,['probe.test.mjs']);writeFileSync(join(base,'profile.sb'),profile,{mode:0o600});
 const r=spawnSync('/usr/bin/sandbox-exec',['-p',profile,process.execPath,'--test','--experimental-test-isolation=none','probe.test.mjs'],{cwd:work,env:{PATH:'/usr/bin:/bin',HOME:'/nonexistent'},encoding:'utf8',timeout:12000,maxBuffer:128*1024,killSignal:'SIGKILL'});
 const result={passed:r.status===0&&r.stdout.includes('P13_SANDBOX_6_DENIALS_CONFIRMED'),exitCode:r.status,signal:r.signal,error:r.error?.message,stdout:r.stdout,stderr:r.stderr};writeFileSync(join(base,'result.private.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});return result;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const result=runP13SandboxProbe(resolve(process.argv[2]));console.log(JSON.stringify(result));if(!result.passed)process.exitCode=1;}
