import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('packaged read-only CLI uses host Node and preserves its profile and arguments',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cloustra-cli-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const windows=process.platform==='win32';
 const launcher=join(directory,windows?'windows-cli.mjs':'butler-browser');
 const source=windows?'../windows-cli.mjs':process.platform==='linux'?'../linux/butler-browser':'../butler-browser';
 await cp(new URL(source,import.meta.url),launcher);
 if(windows)await cp(new URL('../windows-product.mjs',import.meta.url),join(directory,'windows-product.mjs'));
 await writeFile(join(directory,'cloustra-host.json'),JSON.stringify({node:process.execPath}));
 await writeFile(join(directory,'cli.mjs'),"import assert from 'node:assert/strict';assert.equal(process.versions.electron,undefined);assert.deepEqual(process.argv.slice(2),['read','tab with spaces']);assert.equal(process.env.BUTLER_BROWSER_PROFILE,process.env.TEST_PROFILE);console.log('configured-host-node');");
 const profile=join(directory,'profile'),args=['read','tab with spaces'];
 const {stdout}=await promisify(execFile)(windows?process.execPath:launcher,windows?[launcher,...args]:args,{env:{...process.env,BUTLER_BROWSER_PROFILE:profile,TEST_PROFILE:profile},windowsHide:true});
 assert.equal(stdout.trim(),'configured-host-node');
});
