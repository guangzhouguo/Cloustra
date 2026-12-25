import test from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const overlay=['linux','win32'].includes(process.platform);
for(const mode of ['native','caption']){
  test('an inline workbench leaves the window controls and drag strip clear ('+mode+')', {skip:!overlay}, async()=>{
    const directory=await mkdtemp(join(tmpdir(),'cloustra-titlebar-'));
    try{
      const env={...process.env};
      for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT'])delete env[key];
      const driver=fileURLToPath(new URL('./window-titlebar-driver.mjs',import.meta.url));
      await promisify(execFile)(require('../node_modules/electron'),[driver,directory,mode],{env,timeout:24000});
    }finally{await rm(directory,{recursive:true,force:true});}
  });
}
