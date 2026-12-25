import {execFile} from 'node:child_process';
import {constants,realpathSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {isUpgradeBlocked} from './desktop-update-lib.mjs';

const execute=promisify(execFile);
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const dataDir=resolve(process.env.MAC_BUTLER_DATA_DIR || join(root,'.local'));

// Start only through the existing lock, version, process and origin guards.
// That launcher refuses an existing desktop/runtime; this path never stops one.
export async function resumeCloudInbox(enabled,run,desktopRelay=false){
  if(!enabled)return {enabled:false};
  try{
    const current=await run('status');
    if(current.canSend)return current;
    return await run(desktopRelay?'open-desktop':'start');
  }catch(error){return {canSend:false,reason:error.message};}
}

async function main(){
  // The Mac daemon is managed by the host even if an old inbox plist survives.
  if(process.platform==='darwin')return;
  if(isUpgradeBlocked(dataDir))return;
  let file;
  try{file=await open(join(dataDir,'cloud-inbox-login.json'),constants.O_RDONLY|constants.O_NOFOLLOW);}
  catch(error){if(error.code==='ENOENT')return;throw error;}
  let enabled=false;
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>1024||stat.nlink!==1||(stat.mode&0o077)!==0||stat.uid!==process.getuid())throw Error('云端留言登录启动配置权限不正确。');
    enabled=JSON.parse(await file.readFile('utf8')).autoStartCodex===true;
  }finally{await file.close();}
  let desktopRelay=false,marker;
  try{
    marker=await open(join(dataDir,'codex-connection.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
    const stat=await marker.stat();
    if(stat.isFile()&&stat.size<1024&&(stat.mode&0o077)===0&&stat.uid===process.getuid()){
      const value=JSON.parse(await marker.readFile('utf8'));desktopRelay=value.version===1&&value.mode==='desktop-relay';
    }
  }catch{}finally{await marker?.close();}
  const result=await resumeCloudInbox(enabled,async action=>{
    if(action==='open-desktop'){
      await execute(join(dataDir,'codex-launch/open-codex.command'),[],{timeout:5000});
      return {canSend:false,reason:'正在等待 Codex 正常启动并自动连接。'};
    }
    const {stdout}=await execute(process.execPath,[join(root,'scripts','codex-shared-session.mjs'),action,...(action==='start'?['--confirm']:[])],{cwd:root,timeout:45000,maxBuffer:32768});
    return JSON.parse(stdout);
  },desktopRelay);
  if(result.canSend===false)console.error('云端留言已保留，等待 Codex 会话连接恢复：'+String(result.reason??'未就绪').slice(0,600));
  else if(result.canSend)console.log('云端留言：Codex 原会话连接已就绪。');
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
  // The Butler UI remains available even when Codex requires user attention.
  main().catch(error=>console.error('云端留言登录启动未完成：'+error.message));
}
