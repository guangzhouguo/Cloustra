import {constants,existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync,renameSync,unlinkSync,cpSync,readdirSync,statfsSync,openSync,closeSync,fstatSync,readSync,fsyncSync,readlinkSync,rmSync} from 'node:fs';
import {join,dirname,basename,resolve,relative,sep} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
const terminal=new Set(['committed','restored','cancelled']);
const transient=name=>/^(?:server\.pid|server-process\.json|instance\.sqlite(?:-.*)?|lifecycle\.sqlite(?:-.*)?)$/.test(name);
const fail=message=>Object.assign(Error(message),{status:409});
export function upgradeDirectory(dataDir){return join(dirname(resolve(dataDir)),basename(resolve(dataDir))+' Updates');}
function privateDirectory(path,create=false){if(create)mkdirSync(path,{recursive:true,mode:0o700});const s=lstatSync(path);if(!s.isDirectory()||s.isSymbolicLink()||s.mode&0o077||process.getuid&&s.uid!==process.getuid())throw fail('升级目录权限不正确。');}
export function readUpgradeJSON(path,max=64*1024){const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const s=fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>max||s.mode&0o077||process.getuid&&s.uid!==process.getuid())throw fail('升级配置权限不正确。');return JSON.parse(readFileSync(fd,'utf8'));}finally{closeSync(fd);}}
function atomicJSON(file,value){const tmp=file+'.'+randomUUID();try{writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});renameSync(tmp,file);}finally{if(existsSync(tmp))unlinkSync(tmp);}}
function save(tx,phase){tx={...tx,phase,updatedAt:Date.now()};atomicJSON(tx.file,tx);return tx;}
export function updateTransaction(dataDir){
 const directory=upgradeDirectory(dataDir),file=join(directory,'active.json');if(!existsSync(file))return null;
 privateDirectory(directory);const tx=readUpgradeJSON(file);
 if(tx.format!==1||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(tx.id)||tx.file!==file||tx.dataDir!==resolve(dataDir)||tx.directory!==join(directory,tx.id)||!['preparing','installing','validating','recovering',...terminal].includes(tx.phase)||!['stable','development'].includes(tx.channel)||!/^\d+\.\d+\.\d+$/.test(tx.targetVersion??'')||typeof tx.appPath!=='string'||!tx.appPath.endsWith('.app')||resolve(tx.appPath)!==tx.appPath)throw fail('升级事务无效。');
 return tx;
}
export function isUpgradeBlocked(dataDir){try{const tx=updateTransaction(dataDir);return !!tx&&!terminal.has(tx.phase);}catch{return true;}}
function releaseAt(app){
 const root=join(app,'Contents/Resources/app'),file=join(root,'dist/server/release-info.json');
 const stat=lstatSync(app);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('应用安装路径不正确。');
 const release=JSON.parse(readFileSync(file,'utf8')),installed=JSON.parse(readFileSync(join(root,'installation.json'),'utf8'));
 if(installed.format!==1||installed.application!=='mac-butler'||release.application!=='mac-butler'||installed.buildId!==release.buildId||installed.channel!==release.channel||!['stable','development'].includes(release.channel)||!/^\d+\.\d+\.\d+$/.test(release.version))throw fail('当前应用不是可升级的完整安装版。');
 return{root,release};
}
function sizeOf(path){const s=lstatSync(path);return s.isDirectory()?readdirSync(path).reduce((n,p)=>n+sizeOf(join(path,p)),0):s.size;}
function clone(source,destination,filter){cpSync(source,destination,{recursive:true,dereference:false,verbatimSymlinks:true,preserveTimestamps:true,mode:constants.COPYFILE_FICLONE,filter});}
function backupInventory(directory,durable=false){
 const result={};const buffer=Buffer.alloc(1024*1024);
 function walk(path){for(const name of readdirSync(path).sort()){const file=join(path,name),stat=lstatSync(file),key=relative(directory,file);
  if(stat.isSymbolicLink()){result[key]={link:readlinkSync(file)};continue;}
  if(stat.isDirectory()){walk(file);continue;}if(!stat.isFile())throw fail('备份包含不支持的文件。');
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW),hash=createHash('sha256');try{let size;while((size=readSync(fd,buffer,0,buffer.length,null))>0)hash.update(buffer.subarray(0,size));if(durable)fsyncSync(fd);}finally{closeSync(fd);}result[key]={size:stat.size,sha256:hash.digest('hex')};
 }}walk(directory);return result;
}
function verifyBackup(tx,backup){const inventory=readUpgradeJSON(join(tx.directory,'backup-inventory.json'),16*1024*1024),text=JSON.stringify(inventory);if(!tx.backupComplete||!tx.backupSha256||createHash('sha256').update(text).digest('hex')!==tx.backupSha256||JSON.stringify(backupInventory(backup))!==text)throw fail('升级备份完整性未通过核对，未替换当前数据。');}
function verifyAppBackup(tx,backup){const inventory=readUpgradeJSON(join(tx.directory,'application-inventory.json'),16*1024*1024),text=JSON.stringify(inventory);if(!tx.appBackupComplete||!tx.appBackupSha256||createHash('sha256').update(text).digest('hex')!==tx.appBackupSha256||JSON.stringify(backupInventory(backup))!==text)throw fail('应用备份完整性未通过核对，未替换应用。');}
function restoreCopy(source,destination,verify){
 if(existsSync(destination)){try{verify(destination);return;}catch{rmSync(destination,{recursive:true,force:true});}}
 const copying=destination+'.copying-'+randomUUID();
 try{clone(source,copying);verify(copying);renameSync(copying,destination);}finally{rmSync(copying,{recursive:true,force:true});}
}
function fingerprints(dataDir){
 const names=readdirSync(dataDir).filter(name=>['computer-enrollment.json','cloud-inbox.json','computer-tunnel.json','public-entry.json','public-access.json','mobile-access.json','development-public.json','remote-preview.json','preview-address.json','computer-admin.json'].includes(name)||/^computer-key-[a-f0-9-]{36}$/.test(name));
 return Object.fromEntries(names.sort().map(name=>{const p=join(dataDir,name),s=lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.mode&0o077||process.getuid&&s.uid!==process.getuid())throw fail('连接身份配置权限不正确。');return[name,createHash('sha256').update(readFileSync(p)).digest('hex')];}));
}
export async function prepareUpgrade(options){
 const appPath=resolve(options.appPath),dataDir=resolve(options.dataDir),old=releaseAt(appPath);
 if(!/^\d+\.\d+\.\d+$/.test(options.targetVersion??'')||old.release.channel!==options.channel||options.targetVersion.split('.').map(Number).reduce((r,n,i)=>r||Math.sign(n-Number(old.release.version.split('.')[i])),0)<=0||dataDir===appPath||dataDir.startsWith(appPath+sep)||appPath.startsWith(dataDir+sep))throw fail('升级目标或数据目录不正确。');
 privateDirectory(dataDir);const parent=upgradeDirectory(dataDir);privateDirectory(parent,true);
 const prior=updateTransaction(dataDir);if(prior&&!terminal.has(prior.phase))throw fail('已有升级正在进行，请先完成恢复。');
 const id=randomUUID(),directory=join(parent,id);privateDirectory(directory,true);
 let tx={format:1,id,file:join(parent,'active.json'),directory,appPath,dataDir,projectRoot:old.root,oldVersion:old.release.version,oldBuild:old.release.buildId,targetVersion:options.targetVersion,channel:options.channel,nativePid:options.nativePid,port:options.port,createdAt:Date.now(),phase:'preparing',appBackupComplete:false,backupComplete:false};
 tx=save(tx,'preparing');let stopped=false;
 try{
  if((await options.drain()).busy)throw fail('仍有未完成的操作，请完成后再更新。');
  const space=statfsSync(parent),required=sizeOf(appPath)+sizeOf(dataDir)+128*1024**2;
  if(Number(space.bavail)*Number(space.bsize)<required)throw fail('可用磁盘空间不足，原版本已保留。');
  clone(appPath,join(directory,'application-backup'));
  const appInventory=JSON.stringify(backupInventory(join(directory,'application-backup'),true));if(Buffer.byteLength(appInventory)>16*1024*1024)throw fail('应用备份清单过大，原版本已保留。');
  writeFileSync(join(directory,'application-inventory.json'),appInventory,{mode:0o600,flag:'wx',flush:true});
  tx=save({...tx,appBackupComplete:true,appBackupSha256:createHash('sha256').update(appInventory).digest('hex')},'preparing');
  await options.stop();stopped=true;
  tx={...tx,identity:fingerprints(dataDir)};tx=save(tx,'preparing');
  clone(dataDir,join(directory,'data-backup'),source=>dirname(source)!==dataDir||!transient(basename(source)));
  privateDirectory(join(directory,'data-backup'));
  const inventory=backupInventory(join(directory,'data-backup'),true),text=JSON.stringify(inventory);if(Buffer.byteLength(text)>16*1024*1024)throw fail('数据备份清单过大，原版本已保留。');
  writeFileSync(join(directory,'backup-inventory.json'),text,{mode:0o600,flag:'wx',flush:true});
  return save({...tx,backupComplete:true,backupSha256:createHash('sha256').update(text).digest('hex')},'installing');
 }catch(error){save(tx,'cancelled');if(stopped)await options.start();throw error;}
}
export async function validateUpgrade(dataDir,{health}){
 let tx=updateTransaction(dataDir);if(!tx||terminal.has(tx.phase))return tx;
 if(!['installing','validating'].includes(tx.phase))throw fail('升级尚未进入验证阶段。');tx=save(tx,'validating');
 const current=releaseAt(tx.appPath),live=await health(tx);
 if(current.release.version!==tx.targetVersion||current.release.channel!==tx.channel||live.version!==tx.targetVersion||live.channel!==tx.channel||live.buildId!==current.release.buildId||live.projectRoot!==current.root||!live.owned||!live.quarantined)throw fail('新版实例身份或版本尚未通过核对。');
 if(JSON.stringify(fingerprints(dataDir))!==JSON.stringify(tx.identity))throw fail('升级前后的连接身份不一致，保留备份并等待恢复。');
 for(const name of readdirSync(dataDir).filter(n=>n.endsWith('.sqlite')&&!transient(n))){
  const path=join(dataDir,name),stat=lstatSync(path);if(!stat.isFile()||stat.isSymbolicLink())throw fail('数据库路径不正确。');
  const db=new DatabaseSync(path,{readOnly:true});try{const result=db.prepare('PRAGMA integrity_check').all();if(result.length!==1||Object.values(result[0])[0]!=='ok')throw fail('新版数据库完整性检查失败。');}finally{db.close();}
 }
 return save(tx,'committed');
}
export async function recoverUpgrade(dataDir,{stop,start,nativeExited}){
 let tx=updateTransaction(dataDir);if(!tx||terminal.has(tx.phase))return tx;
 const backup=join(tx.directory,'data-backup'),appBackup=join(tx.directory,'application-backup');
 const incomplete=tx.recoveryMode==='application-only'||tx.phase==='preparing'&&!tx.backupComplete;
 if(!tx.appBackupComplete||!existsSync(appBackup)||!incomplete&&!existsSync(backup))throw fail('升级备份尚未完整，未覆盖当前数据。');
 verifyAppBackup(tx,appBackup);
 if(!incomplete)verifyBackup(tx,backup);
 tx=save({...tx,recoveryMode:incomplete?'application-only':'full'},'recovering');await stop();if(!await nativeExited(tx))throw fail('请关闭当前应用窗口后重试恢复。');
 const restoredData=join(tx.directory,'restore-data'),failedData=join(tx.directory,'failed-data');
 const restoredApp=join(dirname(tx.appPath),'.'+basename(tx.appPath)+'.restore-'+tx.id),failedApp=join(dirname(tx.appPath),'.'+basename(tx.appPath)+'.failed-'+tx.id);
 // Re-enter safely after any rename: never replace the original backup or a
 // previous failed scene. New copies are prepared before the active names move.
 if(!incomplete&&(!existsSync(failedData)||!existsSync(tx.dataDir)))restoreCopy(backup,restoredData,path=>verifyBackup(tx,path));
 if(!existsSync(failedApp)||!existsSync(tx.appPath))restoreCopy(appBackup,restoredApp,path=>verifyAppBackup(tx,path));
 if(!existsSync(failedApp)&&existsSync(tx.appPath))renameSync(tx.appPath,failedApp);
 if(!existsSync(tx.appPath))renameSync(restoredApp,tx.appPath);
 verifyAppBackup(tx,tx.appPath);
 if(!incomplete){if(!existsSync(failedData))renameSync(tx.dataDir,failedData);if(!existsSync(tx.dataDir))renameSync(restoredData,tx.dataDir);}
 if(!incomplete)verifyBackup(tx,tx.dataDir);
 tx=save(tx,'restored');await start();return tx;
}
export async function cancelUpgrade(dataDir,{start}){const tx=updateTransaction(dataDir);if(!tx||terminal.has(tx.phase))return tx;if(releaseAt(tx.appPath).release.version!==tx.oldVersion)throw fail('应用已替换，请使用恢复流程。');const next=save(tx,'cancelled');await start();return next;}
