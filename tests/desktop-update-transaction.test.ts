import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,chmodSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Standalone recovery tooling uses only Node builtins.
import {prepareUpgrade,validateUpgrade,recoverUpgrade,updateTransaction,isUpgradeBlocked} from '../scripts/desktop-update-lib.mjs';
const roots:string[]=[];afterEach(()=>roots.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})));
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'butler-upgrade-')),appPath=join(root,'Mac Butler.app'),dataDir=join(root,'state');roots.push(root);
 mkdirSync(join(appPath,'Contents/Resources/app/dist/server'),{recursive:true});mkdirSync(dataDir,{mode:0o700});
 writeFileSync(join(appPath,'Contents/Info.plist'),JSON.stringify({CFBundleIdentifier:'local.mac-butler.desktop',CFBundleShortVersionString:'1.0.2'}));
 const release={format:1,application:'mac-butler',version:'1.0.2',buildId:'stable-old',builtAt:'2026-10-20T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'stable',tag:'v1.0.2'};
 const payload=join(appPath,'Contents/Resources/app');writeFileSync(join(payload,'dist/server/release-info.json'),JSON.stringify(release));writeFileSync(join(payload,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:release.buildId}));
 for(const [name,text] of [['computer-enrollment.json','original identity'],['cloud-inbox.json','original cloud credentials'],['public-access.json','original browser pairing'],['file.txt','original document']])writeFileSync(join(dataDir,name),text,{mode:0o600});
 let stopped=0,started=0;
 const options={appPath,dataDir,targetVersion:'1.0.3',channel:'stable',nativePid:process.pid,port:4317,drain:async()=>({busy:false}),stop:async()=>{stopped++;},start:async()=>{started++;}};
 return{...options,payload,options,counts:()=>({stopped,started}),upgrade(){writeFileSync(join(payload,'dist/server/release-info.json'),JSON.stringify({...release,version:'1.0.3',tag:'v1.0.3',buildId:'stable-new'}));writeFileSync(join(payload,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'stable',buildId:'stable-new'}));},health:async()=>({version:'1.0.3',channel:'stable',buildId:'stable-new',projectRoot:payload,quarantined:true,owned:true})};
}
it('backs up before replacement, validates the new build and preserves enrollment and browser grants',async()=>{
 const f=fixture(),before=readFileSync(join(f.dataDir,'cloud-inbox.json'),'utf8');
 const tx=await prepareUpgrade(f.options);expect(tx.phase).toBe('installing');expect(isUpgradeBlocked(f.dataDir)).toBe(true);expect(f.counts().stopped).toBe(1);
 expect(readFileSync(join(tx.directory,'data-backup','public-access.json'),'utf8')).toBe('original browser pairing');
 f.upgrade();const result=await validateUpgrade(f.dataDir,{health:f.health});expect(result.phase).toBe('committed');expect(isUpgradeBlocked(f.dataDir)).toBe(false);expect(readFileSync(join(f.dataDir,'cloud-inbox.json'),'utf8')).toBe(before);
});
it('refuses busy work without stopping the service or losing the original identity',async()=>{
 const f=fixture();await expect(prepareUpgrade({...f.options,drain:async()=>({busy:true})})).rejects.toThrow(/未完成|busy/i);
 expect(f.counts().stopped).toBe(0);expect(isUpgradeBlocked(f.dataDir)).toBe(false);expect(readFileSync(join(f.dataDir,'computer-enrollment.json'),'utf8')).toBe('original identity');
});
it('does not stop an instance when the installed manifest does not match the app',async()=>{
 const f=fixture();writeFileSync(join(f.payload,'installation.json'),'{}');await expect(prepareUpgrade(f.options)).rejects.toThrow();expect(f.counts().stopped).toBe(0);
});
it('restores app and data after a failed start and keeps the failed data for diagnosis',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);f.upgrade();writeFileSync(join(f.dataDir,'file.txt'),'changed by failed migration');
 await expect(validateUpgrade(f.dataDir,{health:async()=>{throw Error('startup failed');}})).rejects.toThrow('startup failed');
 const restored=await recoverUpgrade(f.dataDir,{stop:f.options.stop,start:f.options.start,nativeExited:async()=>true});expect(restored.phase).toBe('restored');
 expect(JSON.parse(readFileSync(join(f.payload,'dist/server/release-info.json'),'utf8')).version).toBe('1.0.2');expect(readFileSync(join(f.dataDir,'file.txt'),'utf8')).toBe('original document');
 expect(readFileSync(join(tx.directory,'failed-data','file.txt'),'utf8')).toBe('changed by failed migration');expect(f.counts().started).toBe(1);expect(isUpgradeBlocked(f.dataDir)).toBe(false);
});
it('does not commit a foreign health response or a changed connection identity',async()=>{
 const f=fixture();await prepareUpgrade(f.options);f.upgrade();
 await expect(validateUpgrade(f.dataDir,{health:async()=>({...await f.health(),owned:false})})).rejects.toThrow();
 writeFileSync(join(f.dataDir,'cloud-inbox.json'),'different identity');await expect(validateUpgrade(f.dataDir,{health:f.health})).rejects.toThrow(/身份|identity/i);
});
it('preserves backup material and refuses replacement while the new native window has not exited',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);f.upgrade();await expect(recoverUpgrade(f.dataDir,{stop:f.options.stop,start:f.options.start,nativeExited:async()=>false})).rejects.toThrow(/关闭|exit/i);
 expect(existsSync(join(tx.directory,'data-backup'))).toBe(true);expect(updateTransaction(f.dataDir).phase).toBe('recovering');expect(f.counts().started).toBe(0);
});
it('fails closed on unsafe transaction metadata',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);chmodSync(tx.file,0o644);expect(()=>updateTransaction(f.dataDir)).toThrow();expect(isUpgradeBlocked(f.dataDir)).toBe(true);
});
it('resumes recovery after the active application name was already moved away',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);f.upgrade();renameSync(f.appPath,join(roots.at(-1)!,'.Mac Butler.app.failed-'+tx.id));
 const restored=await recoverUpgrade(f.dataDir,{stop:f.options.stop,start:f.options.start,nativeExited:async()=>true});expect(restored.phase).toBe('restored');expect(JSON.parse(readFileSync(join(f.payload,'dist/server/release-info.json'),'utf8')).version).toBe('1.0.2');
});
it('restarts the unchanged app when snapshot copying fails after stop',async()=>{
 const f=fixture(),file=join(f.dataDir,'unreadable');writeFileSync(file,'private');chmodSync(file,0);
 try{await expect(prepareUpgrade(f.options)).rejects.toThrow();expect(f.counts()).toEqual({stopped:1,started:1});expect(isUpgradeBlocked(f.dataDir)).toBe(false);}finally{chmodSync(file,0o600);}
});
it('never restores a partially copied data backup after interruption during preparation',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);f.upgrade();writeFileSync(join(tx.directory,'data-backup','file.txt'),'partial copy');
 writeFileSync(tx.file,JSON.stringify({...tx,phase:'preparing',backupComplete:false,appBackupComplete:true}),{mode:0o600});
 const restored=await recoverUpgrade(f.dataDir,{stop:f.options.stop,start:f.options.start,nativeExited:async()=>true});expect(restored.phase).toBe('restored');expect(readFileSync(join(f.dataDir,'file.txt'),'utf8')).toBe('original document');
});
it('rejects a damaged completed backup without replacing active data',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);f.upgrade();writeFileSync(join(tx.directory,'data-backup','file.txt'),'corrupt');
 await expect(recoverUpgrade(f.dataDir,{stop:f.options.stop,start:f.options.start,nativeExited:async()=>true})).rejects.toThrow();expect(readFileSync(join(f.dataDir,'file.txt'),'utf8')).toBe('original document');
});
it('preserves user documents with names that resemble root-only runtime files',async()=>{
 const f=fixture();mkdirSync(join(f.dataDir,'documents'));writeFileSync(join(f.dataDir,'documents/server.pid'),'user document');const tx=await prepareUpgrade(f.options);expect(readFileSync(join(tx.directory,'data-backup/documents/server.pid'),'utf8')).toBe('user document');
});
it('rebuilds and verifies interrupted app and data restore staging before publishing them',async()=>{
 const f=fixture(),tx=await prepareUpgrade(f.options);f.upgrade();
 mkdirSync(join(tx.directory,'restore-data'));writeFileSync(join(tx.directory,'restore-data','partial'),'unfinished');
 const stage=join(roots.at(-1)!,'.Mac Butler.app.restore-'+tx.id);mkdirSync(stage);writeFileSync(join(stage,'partial'),'unfinished');
 await recoverUpgrade(f.dataDir,{stop:f.options.stop,start:f.options.start,nativeExited:async()=>true});
 expect(readFileSync(join(f.dataDir,'file.txt'),'utf8')).toBe('original document');expect(existsSync(join(f.appPath,'partial'))).toBe(false);
 expect(JSON.parse(readFileSync(join(f.payload,'dist/server/release-info.json'),'utf8')).version).toBe('1.0.2');
});
