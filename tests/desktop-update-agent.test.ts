import {expect,it} from 'vitest';import {join} from 'node:path';
// @ts-ignore Standalone launch agent helper.
import {recoveryAgentDefinition} from '../scripts/desktop-update-agent.mjs';
import {mkdtempSync,mkdirSync,cpSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';
// @ts-ignore Standalone protected recovery lifecycle.
import {installRecoveryAgent,removeRecoveryAgent} from '../scripts/desktop-update-agent.mjs';
it('runs only the protected external recovery runner and can resume after the app is replaced',()=>{
 const tx={id:'11111111-1111-4111-8111-111111111111',directory:'/private/state Updates/11111111-1111-4111-8111-111111111111',dataDir:'/private/state'};
 const value=recoveryAgentDefinition(tx,'/Users/fixture');expect(value.Label).toBe('local.mac-butler.update-recovery.'+tx.id);
 expect(value.ProgramArguments).toEqual([join(tx.directory,'runner/node'),join(tx.directory,'runner/desktop-update.mjs'),'watch',tx.dataDir]);expect(value.RunAtLoad).toBe(true);expect(value.StartInterval).toBe(60);expect(JSON.stringify(value)).not.toMatch(/token|invite|GitHub|\.app\//);
});
it.skipIf(process.platform!=='darwin'||spawnSync('/bin/launchctl',['print','gui/'+process.getuid!()],{stdio:'ignore'}).status!==0)('registers and resumes only its own real launchd recovery job',async()=>{
 const home=mkdtempSync(join(tmpdir(),'butler-recovery-agent-')),id=randomUUID(),directory=join(home,'state Updates',id),dataDir=join(home,'state'),tx={id,directory,dataDir};
 const label=recoveryAgentDefinition(tx,home).Label,marker=join(home,'resumed');
 try{
  mkdirSync(join(directory,'runner'),{recursive:true,mode:0o700});mkdirSync(dataDir,{mode:0o700});cpSync(process.execPath,join(directory,'runner/node'));
  writeFileSync(join(directory,'runner/desktop-update.mjs'),`import {appendFileSync} from 'node:fs';appendFileSync(process.env.HOME+'/resumed','1');setTimeout(()=>{},500);`,{mode:0o600});
  installRecoveryAgent(tx,home);
  const waitFor=async(count:number,timeout:number)=>{
   const deadline=Date.now()+timeout;
   while(Date.now()<deadline){
    if(existsSync(marker)&&readFileSync(marker,'utf8').length>=count)return;
    await new Promise(r=>setTimeout(r,100));
   }
   const state=spawnSync('/bin/launchctl',['print','gui/'+process.getuid!()+'/'+label],{encoding:'utf8'}).stdout;
   const summary=state.split('\n').filter(line=>/state =|pid =|runs =|last exit code =|minimum runtime/.test(line)).join('\n');
   throw Error('Recovery agent did not resume\n'+summary);
  };
  await waitFor(1,20_000);
  // A successful kickstart is a no-op while the first process still runs.
  // Observe exit before asking launchd to resume, rather than racing the marker.
  const deadline=Date.now()+20_000;let stopped=false;
  while(Date.now()<deadline){if(/^\s*state = not running\s*$/m.test(spawnSync('/bin/launchctl',['print','gui/'+process.getuid!()+'/'+label],{encoding:'utf8'}).stdout)){stopped=true;break;}await new Promise(r=>setTimeout(r,100));}
  expect(stopped,'first recovery fixture exited before resumption').toBe(true);
  expect(spawnSync('/bin/launchctl',['kickstart','gui/'+process.getuid!()+'/'+label],{stdio:'ignore'}).status).toBe(0);
  // A background job can be scheduled again on its configured recovery interval.
  await waitFor(2,recoveryAgentDefinition(tx,home).StartInterval*1000+10_000);
  removeRecoveryAgent(tx,home);
  // launchd can acknowledge bootout before its job registry stops reporting the label.
  await expect.poll(()=>spawnSync('/bin/launchctl',['print','gui/'+process.getuid!()+'/'+label],{stdio:'ignore'}).status,{timeout:20_000,interval:100}).not.toBe(0);
 }finally{removeRecoveryAgent(tx,home);spawnSync('/bin/launchctl',['bootout','gui/'+process.getuid!()+'/'+label],{stdio:'ignore'});rmSync(home,{recursive:true,force:true});}
},145000);
