import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

// Copy only synthetic tests and their implementation dependencies, never runtime data.
test('native update tests compile and execute under Chinese, space, hash and percent paths',async t=>{
 const parent=await mkdtemp(join(tmpdir(),'cloustra-path-regression-'));
 t.after(()=>rm(parent,{recursive:true,force:true}));
 const root=join(parent,'中文 source # percent%');
 await mkdir(join(root,'test'),{recursive:true,mode:0o700});
 await mkdir(join(root,'updates'),{mode:0o700});
 for(const relative of ['test/update-transaction.test.mjs','test/delta.test.mjs','updates/swap.c','updates/transaction.mjs','updates/worker.mjs','updates/independent-process.mjs','updates/delta.mjs','updates/layout.mjs','updates/raw-fs.mjs','updates/signing.mjs']){
  await copyFile(fileURLToPath(new URL('../'+relative,import.meta.url)),join(root,relative));
 }
 const env={...process.env};delete env.NODE_TEST_CONTEXT;
 const result=await promisify(execFile)(process.execPath,['--test','test/update-transaction.test.mjs','test/delta.test.mjs'],{cwd:root,env,timeout:30000,maxBuffer:1024*1024});
 assert.match(result.stdout,/(?:#|ℹ) fail 0/);
 // Only the macOS symlink-permission case is platform-specific.
 assert.match(result.stdout,new RegExp('(?:#|ℹ) skipped '+(process.platform==='darwin'?0:1)+'(?:\\s|$)'));
 if(process.platform!=='darwin')assert.match(result.stdout,/macOS backup and restore preserve permissions[^\n]*(?:SKIP|skip)|﹣ macOS backup and restore preserve permissions/);
});
