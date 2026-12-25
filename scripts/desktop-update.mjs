#!/usr/bin/env node
// This recovery process is copied outside the bundle before Sparkle replaces it.
// Only Node builtins and the adjacent recovery library are required afterwards.
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {existsSync,readFileSync,writeFileSync,cpSync,mkdirSync,chmodSync,realpathSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {installRecoveryAgent,removeRecoveryAgent} from './desktop-update-agent.mjs';
import {prepareUpgrade,validateUpgrade,recoverUpgrade,cancelUpgrade,updateTransaction,readUpgradeJSON} from './desktop-update-lib.mjs';
process.umask(0o077);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function lifecycle(tx,action){
 if(action==='stop')return stopOwnedBackend(tx);
 const environment={...process.env,MAC_BUTLER_ROOT:tx.projectRoot,MAC_BUTLER_DATA_DIR:tx.dataDir,MAC_BUTLER_PORT:String(tx.port),BUTLER_NATIVE_CHANNEL:tx.channel,BUTLER_DEV_DATA_DIR:tx.dataDir,BUTLER_DEV_PORT:String(tx.port)};
 delete environment.NODE_OPTIONS;delete environment.NODE_PATH;
 const result=spawnSync('/bin/sh',[join(tx.projectRoot,'scripts/portable.sh'),action],{env:environment,cwd:tx.projectRoot,encoding:'utf8',timeout:45_000,maxBuffer:1024*1024});
 if(result.error||result.status!==0)throw Error(action==='stop'?'后台身份核对或停止失败，未替换应用。':'应用后台启动失败，备份已保留。');
}
export async function stopOwnedBackend(tx){
 const lock=new DatabaseSync(join(tx.dataDir,'lifecycle.sqlite'));
 try{
  lock.exec('PRAGMA busy_timeout=10000; BEGIN EXCLUSIVE');
  const identity=join(tx.dataDir,'server-process.json'),pidFile=join(tx.dataDir,'server.pid');
  if(!existsSync(identity)){if(existsSync(pidFile)&&alive(Number(readFileSync(pidFile,'utf8').trim())))throw Error('后台进程身份不完整，未停止其他进程。');return;}
  const record=readUpgradeJSON(identity),entry=join(tx.projectRoot,'dist/server/server/index.js');
  if(record.root!==tx.projectRoot||record.entry!==entry||record.port!==tx.port||!Number.isSafeInteger(record.pid)||record.pid<2)throw Error('后台进程身份不匹配。');
  if(alive(record.pid)){
   const ps=field=>{const result=spawnSync('/bin/ps',['-p',String(record.pid),'-o',field+'='],{encoding:'utf8'});return result.status===0?result.stdout.trim():'';};
   let command=ps('command');
   if(process.platform==='linux'){
    // The installer may rename the old bundle, changing /proc/pid/cwd while
    // the original argv, start time and owner still identify this backend.
    try{command=readFileSync(`/proc/${record.pid}/cmdline`,'utf8').replace(/\0$/,'').split('\0').join(' ');}
    catch{throw Error('无法核对 Linux 后台进程身份，未停止其他进程。');}
   }
   if(ps('lstart')!==record.started||ps('uid')!==String(process.getuid())||command!==record.node+' '+entry)throw Error('后台进程身份已变化，未停止其他进程。');
   process.kill(record.pid,'SIGTERM');for(let i=0;i<50&&alive(record.pid);i++)await delay(200);
   if(alive(record.pid))throw Error('后台仍在正常结束操作，未强制停止。');
  }
  rmSync(identity,{force:true});if(existsSync(pidFile)&&Number(readFileSync(pidFile,'utf8').trim())===record.pid)rmSync(pidFile);
 }finally{lock.close();}
}
async function local(port,path,options={}){
 const response=await fetch(`http://127.0.0.1:${port}/api/desktop-updates/${path}`,{...options,redirect:'error',signal:AbortSignal.timeout(10_000)});
 if(!response.ok)throw Error('本机更新连接暂不可用。');const text=await response.text();if(text.length>8192)throw Error('本机更新响应无效。');return JSON.parse(text);
}
function alive(pid){if(!Number.isInteger(pid)||pid<2)return false;try{process.kill(pid,0);return true;}catch{return false;}}
async function nativeExited(tx){
 const executable=join(tx.appPath,'Contents/MacOS/MacButler');
 for(let i=0;i<50;i++){
  const output=spawnSync('/bin/ps',['-axo','comm='],{encoding:'utf8'});if(output.status!==0)return false;
  if(!output.stdout.split('\n').some(line=>line.trim()===executable))return true;
  await delay(200);
 }
 return false;
}
async function health(tx){
 const value=await local(tx.port,'status'),record=readUpgradeJSON(join(tx.dataDir,'server-process.json'));
 if(!value.owned||value.launchId!==record.launchId||value.buildId!==record.buildId||record.root!==tx.projectRoot||!alive(record.pid))throw Error('启动响应不属于目标后台。');return value;
}
async function watch(dataDir){
 const tx=updateTransaction(dataDir);if(!tx)return;
 const lock=new DatabaseSync(join(tx.directory,'monitor.sqlite'));
 try{try{lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}catch{return;}await watchOwned(dataDir);}finally{lock.close();const latest=updateTransaction(dataDir);if(latest&&['committed','restored','cancelled'].includes(latest.phase))removeRecoveryAgent(latest);}
}
export async function watchOwned(dataDir,{timeoutMs=180_000,relaunch=true}={}){
 let tx=updateTransaction(dataDir);if(!tx)return;
 const end=Date.now()+timeoutMs;let attempted=false;
 while(Date.now()<end){
  tx=updateTransaction(dataDir);if(!tx||['committed','restored','cancelled'].includes(tx.phase))return;
  if(tx.phase==='recovering')break;
  try{
   const release=JSON.parse(readFileSync(join(tx.projectRoot,'dist/server/release-info.json'),'utf8'));
   if(release.version===tx.targetVersion){
    if(!attempted){attempted=true;lifecycle(tx,'start');}
    await validateUpgrade(dataDir,{health});return;
   }
  }catch{/* A failed health check never commits or creates another identity. */}
  await delay(1000);
 }
 tx=updateTransaction(dataDir);if(!tx)return;
 let old=false;try{old=JSON.parse(readFileSync(join(tx.projectRoot,'dist/server/release-info.json'),'utf8')).version===tx.oldVersion;}catch{}
 if(old&&tx.phase==='preparing'){await cancelUpgrade(dataDir,{start:async()=>lifecycle(tx,'start')});return;}
 // A timeout is not an installer cancellation. A delayed Sparkle process may
 // still replace this old app; keep its quarantine and persistent supervisor.
 if(old&&tx.phase!=='recovering')return;
 await recoverUpgrade(dataDir,{stop:async()=>lifecycle(tx,'stop'),start:async()=>lifecycle(tx,'start'),nativeExited});
 if(relaunch)spawn('/usr/bin/open',[tx.appPath],{detached:true,stdio:'ignore'}).unref();
}
async function main(){try{
 const[action,...args]=process.argv.slice(2);
 if(action==='prepare'){
  const[application,data,targetVersion,pid,portText]=args;if(args.length!==5)throw Error('Invalid prepare arguments');
  const appPath=resolve(application),dataDir=resolve(data),port=Number(portText),nativePid=Number(pid),projectRoot=join(appPath,'Contents/Resources/app');
  if(!Number.isInteger(port)||port<1024||port>65535||!Number.isInteger(nativePid)||nativePid<2)throw Error('Invalid native installation');
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',appPath],{stdio:'ignore'});
  const command=execFileSync('/bin/ps',['-p',String(nativePid),'-o','comm='],{encoding:'utf8'}).trim();if(command!==join(appPath,'Contents/MacOS/MacButler'))throw Error('Native application identity mismatch');
  const status=await local(port,'status');if(!status.owned||status.projectRoot!==projectRoot)throw Error('当前后台不属于此安装应用。');
  const tx=await prepareUpgrade({appPath,dataDir,targetVersion,port,nativePid,channel:status.channel,
   drain:()=>local(port,'drain',{method:'POST',headers:{'X-Butler-Token':status.csrfToken,'Content-Type':'application/json'},body:'{}'}),
   stop:async()=>lifecycle({projectRoot,dataDir,port,channel:status.channel},'stop'),start:async()=>lifecycle({projectRoot,dataDir,port,channel:status.channel},'start')});
  try{
   const runner=join(tx.directory,'runner');mkdirSync(runner,{mode:0o700});
   execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',join(tx.directory,'application-backup')],{stdio:'ignore'});
   const here=dirname(fileURLToPath(import.meta.url));for(const name of ['desktop-update.mjs','desktop-update-lib.mjs','desktop-update-agent.mjs'])cpSync(join(here,name),join(runner,name));
   cpSync(process.execPath,join(runner,'node'));chmodSync(join(runner,'node'),0o700);
   installRecoveryAgent(tx);
  }catch(error){await cancelUpgrade(dataDir,{start:async()=>lifecycle(tx,'start')});throw error;}
  console.log(JSON.stringify({prepared:true,id:tx.id}));
 }else if(action==='watch'&&args.length===1){await watch(resolve(args[0]));}
 else if(action==='cancel'&&args.length===1){const tx=updateTransaction(resolve(args[0]));if(tx)await cancelUpgrade(tx.dataDir,{start:async()=>lifecycle(tx,'start')});}
 else if(action==='status'&&args.length===1){const tx=updateTransaction(resolve(args[0]));console.log(JSON.stringify({phase:tx?.phase??'none'}));}
 else if(action==='recover'&&args.length===1){const tx=updateTransaction(resolve(args[0]));if(tx)await recoverUpgrade(tx.dataDir,{stop:async()=>lifecycle(tx,'stop'),start:async()=>lifecycle(tx,'start'),nativeExited});}
 else throw Error('Usage: desktop-update.mjs prepare <app> <data> <version> <native-pid> <port> | watch|cancel|status|recover <data>');
}catch(error){console.error(error instanceof Error?error.message:'应用更新未完成，原配置和备份已保留。');process.exitCode=1;}}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))await main();
