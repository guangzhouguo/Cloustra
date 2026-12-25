import {it,expect} from 'vitest';import {spawnSync} from 'node:child_process';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
it.skipIf(process.platform!=='darwin')('compiles the native helper, reports host state and refuses credentials outside a verified lock screen',()=>{
 const root=mkdtempSync(join(tmpdir(),'butler-screen-helper-'));
 try{
  const build=spawnSync(process.execPath,['scripts/build-host-screen.mjs',root],{cwd:resolve('.'),encoding:'utf8',timeout:60000});expect(build.status,build.stderr).toBe(0);
  const exe=join(root,'native/ButlerScreenControl.app/Contents/MacOS/ButlerScreenControl');
  const before=spawnSync(exe,['status'],{encoding:'utf8',timeout:10000});expect(before.status).toBe(0);const value=JSON.parse(before.stdout);expect(['locked','unlocked','unknown','no-user']).toContain(value.state);
  // Never type even a synthetic password on a real locked host in automation.
  if(value.state==='unlocked'){
   const result=spawnSync(exe,['unlock'],{input:JSON.stringify({password:'synthetic-never-type'}),encoding:'utf8',timeout:10000});expect(result.status).toBe(1);expect(result.stdout+result.stderr).not.toContain('synthetic-never-type');
   expect(JSON.parse(spawnSync(exe,['status'],{encoding:'utf8',timeout:10000}).stdout).state).toBe('unlocked');
  }
 }finally{rmSync(root,{recursive:true,force:true});}
},80000);
