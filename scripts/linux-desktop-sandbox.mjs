import {lstat,mkdir,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {desktopEnvironment} from '../native/desktop/updates/layout.mjs';

// Chromium prefers an adjacent chrome-sandbox over CHROME_DEVEL_SANDBOX.
// Repackaging restores Electron's non-setuid copy, so prepare on every launch.
export async function prepareLinuxDesktopSandbox(directory,{environment=process.env,platform=process.platform}={}){
 const env=desktopEnvironment(environment,{platform});
 if(platform!=='linux'||!env.CHROME_DEVEL_SANDBOX)return {env,changed:false};
 const helper=await lstat(env.CHROME_DEVEL_SANDBOX);
 if(!(helper.mode&0o001))throw Error('系统沙箱助手必须允许当前用户执行。');
 const bundled=join(directory,'chrome-sandbox');
 let info;try{info=await lstat(bundled);}catch(error){if(error.code==='ENOENT')return {env,changed:false};throw error;}
 // Leave administrator-managed helpers intact. Only move this user's package file.
 if(info.uid!==process.getuid()||info.isFile()&&info.uid===0&&info.mode&0o4000)return {env,changed:false};
 if(!info.isFile()&&!info.isSymbolicLink())throw Error('安装包中的沙箱助手类型不正确，未修改。');
 const app=await lstat(directory);
 if(!app.isDirectory()||app.isSymbolicLink()||app.uid!==process.getuid()||app.mode&0o022)throw Error('云舱安装目录必须属于当前用户且不可由其他用户写入。');
 const backups=join(directory,'.cloustra-sandbox-backups');
 try{await mkdir(backups,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const parent=await lstat(backups);
 if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||parent.mode&0o077)throw Error('沙箱恢复目录必须属于当前用户且仅本人可访问。');
 const backup=join(backups,'chrome-sandbox-'+randomUUID());
 try{await rename(bundled,backup);}catch(error){if(error.code==='ENOENT')return {env,changed:false};throw error;}
 return {env,changed:true,backup};
}
