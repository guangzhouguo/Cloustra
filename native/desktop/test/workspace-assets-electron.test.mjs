import test from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
test('two connected computers use the installed interface with their own business traffic',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'desktop-fixed-ui-'));
  try{
    const env={...process.env};
    for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];
    await promisify(execFile)(require('../node_modules/electron'),[fileURLToPath(new URL('./workspace-assets-driver.mjs',import.meta.url)),directory],{env,timeout:30000});
  }finally{await rm(directory,{recursive:true,force:true});}
});
