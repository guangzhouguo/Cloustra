import {afterEach,expect,it} from 'vitest';import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,renameSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
// @ts-ignore The actual standalone recovery watcher uses only Node builtins.
import {watchOwned} from '../scripts/desktop-update.mjs';
// @ts-ignore External runner must stop only its own recorded process.
import {stopOwnedBackend} from '../scripts/desktop-update.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
// @ts-ignore Actual filesystem transaction implementation.
import {prepareUpgrade,updateTransaction} from '../scripts/desktop-update-lib.mjs';
const roots:string[]=[];afterEach(()=>roots.splice(0).forEach(root=>rmSync(root,{recursive:true,force:true})));
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'butler-real-watch-')),appPath=join(root,'Mac Butler.app'),dataDir=join(root,'state'),payload=join(appPath,'Contents/Resources/app');roots.push(root);mkdirSync(join(payload,'dist/server'),{recursive:true});mkdirSync(join(payload,'scripts'));mkdirSync(dataDir,{mode:0o700});
 const release={application:'mac-butler',version:'1.0.2',channel:'stable',buildId:'stable-old'};
 writeFileSync(join(payload,'dist/server/release-info.json'),JSON.stringify(release));writeFileSync(join(payload,'installation.json'),JSON.stringify({format:1,...release}));
 writeFileSync(join(payload,'scripts/portable.sh'),'#!/bin/sh\nprintf started >> "$MAC_BUTLER_DATA_DIR/started"\n');writeFileSync(join(dataDir,'document'),'original');
 const tx=await prepareUpgrade({appPath,dataDir,targetVersion:'1.0.3',channel:'stable',nativePid:999999,port:54321,drain:async()=>({busy:false}),stop:async()=>{},start:async()=>{}});
 return{root,appPath,dataDir,payload,tx,phase:(phase:string)=>writeFileSync(tx.file,JSON.stringify({...tx,phase}),{mode:0o600})};
}
it('the real watcher resumes data recovery after the app was already restored',async()=>{
 const f=await fixture();writeFileSync(join(f.dataDir,'document'),'failed migration');f.phase('recovering');
 await watchOwned(f.dataDir,{timeoutMs:0,relaunch:false});expect(updateTransaction(f.dataDir).phase).toBe('restored');expect(readFileSync(join(f.dataDir,'document'),'utf8')).toBe('original');
});
it('the real watcher restores a missing application without executing its missing runtime',async()=>{
 const f=await fixture();renameSync(f.appPath,join(f.root,'.Mac Butler.app.failed-'+f.tx.id));f.phase('recovering');
 await watchOwned(f.dataDir,{timeoutMs:0,relaunch:false});expect(updateTransaction(f.dataDir).phase).toBe('restored');expect(readFileSync(join(f.dataDir,'document'),'utf8')).toBe('original');
});
it('a delayed installer keeps quarantine instead of cancelling and restarting the old backend',async()=>{
 const f=await fixture();await watchOwned(f.dataDir,{timeoutMs:0});expect(updateTransaction(f.dataDir).phase).toBe('installing');
});
it('can cancel interrupted preparation because Sparkle was never released to install',async()=>{
 const f=await fixture();f.phase('preparing');await watchOwned(f.dataDir,{timeoutMs:0,relaunch:false});expect(updateTransaction(f.dataDir).phase).toBe('cancelled');
});
it('stops its own actual backend after its app disappears, and refuses a changed process identity',async()=>{
 const f=await fixture(),entry=join(f.payload,'dist/server/server/index.js');mkdirSync(join(f.payload,'dist/server/server'));writeFileSync(entry,'process.stdout.write("ready");setInterval(()=>{},1000)');
 const child=spawn(process.execPath,[entry],{cwd:f.payload,stdio:['ignore','pipe','ignore']});await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 // spawn confirms process creation, not that Node has opened its entry file.
 // Wait for the fixture before moving the application it runs from.
 await once(child.stdout!,'data',{signal:AbortSignal.timeout(5000)});
 const ps=(field:string)=>spawnSync('/bin/ps',['-p',String(child.pid),'-o',field+'='],{encoding:'utf8'}).stdout.trim();
 const record={pid:child.pid,root:f.payload,entry,node:process.execPath,port:54321,started:ps('lstart')};
 try{
  writeFileSync(join(f.dataDir,'server.pid'),String(child.pid),{mode:0o600});writeFileSync(join(f.dataDir,'server-process.json'),JSON.stringify({...record,started:'wrong identity'}),{mode:0o600});
  await expect(stopOwnedBackend(f.tx)).rejects.toThrow(/身份/);expect(child.exitCode).toBe(null);
  writeFileSync(join(f.dataDir,'server-process.json'),JSON.stringify(record),{mode:0o600});renameSync(f.appPath,join(f.root,'missing-app-scene'));
  await stopOwnedBackend(f.tx);expect(child.exitCode!==null||child.signalCode!==null).toBe(true);
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');}
});
