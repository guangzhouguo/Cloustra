import {expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {watchNativeConfiguration} from '../src/server/brain-inference/native-configuration-watch';
it('invalidates when missing policy directories appear and continues after home replacement',async()=>{
 const root=mkdtempSync(join(tmpdir(),'native-config-watch-')),home=join(root,'home');mkdirSync(home);
 let count=0,ready=false;
 const close=watchNativeConfiguration([home,join(home,'config.toml'),join(root,'policy','config.toml')],()=>count++,value=>ready=value);
 try{
  expect(ready).toBe(true);mkdirSync(join(root,'policy'));await expect.poll(()=>count).toBeGreaterThan(0);
  let previous=count;writeFileSync(join(root,'policy','config.toml'),'policy');await expect.poll(()=>count).toBeGreaterThan(previous);
  previous=count;renameSync(home,home+'-old');mkdirSync(home);await expect.poll(()=>count).toBeGreaterThan(previous);
  previous=count;writeFileSync(join(home,'config.toml'),'new home');await expect.poll(()=>count).toBeGreaterThan(previous);
 }finally{close();rmSync(root,{recursive:true,force:true});}
});
