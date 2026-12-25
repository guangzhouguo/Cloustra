import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as updates from '../updates/manager.mjs';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
test('small update policy protects local host configuration and signing trust',()=>{
 assert.equal(typeof updates.assertUpdatePolicy,'function');
 const manifest={metadata:{channel:'development',version:'0.2.1',buildId:'development-test'},changes:[]};
 assert.doesNotThrow(()=>updates.assertUpdatePolicy(manifest));
 for(const path of ['cloustra-host.json','cloustra-update-public.pem'])assert.throws(()=>updates.assertUpdatePolicy({...manifest,changes:[{root:'shell',path,operation:'write'}]}),/配置|信任/);
 assert.throws(()=>updates.assertUpdatePolicy({...manifest,metadata:{...manifest.metadata,channel:'stable'}}),/开发版/);
 assert.throws(()=>updates.assertUpdatePolicy({...manifest,metadata:{...manifest.metadata,version:'../../bad'}}),/版本/);
});
test('startup recovery accepts a worker that already removed its active pointer',async()=>{
 const root=await mkdtemp(join(tmpdir(),'cloustra-recovery-pointer-')),directory=join(root,randomUUID());
 try{await mkdir(directory,{mode:0o700});const configPath=join(directory,'config.json');await writeFile(configPath,'{}',{mode:0o600});
  await writeFile(join(root,'active.json'),JSON.stringify({configPath}),{mode:0o600});
  await writeFile(join(directory,'worker.mjs'),"import{unlinkSync}from'node:fs';import{dirname,join}from'node:path';unlinkSync(join(dirname(process.cwd()),'active.json'));console.log('recovered');",{mode:0o600});
  assert.match(await updates.recoverPendingUpdate(root,process.execPath),/recovered/);
 }finally{await rm(root,{recursive:true,force:true});}
});
