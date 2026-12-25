import {execFile} from 'node:child_process';
import {homedir} from 'node:os';
import {promisify} from 'node:util';
import {accessSync,constants,chmodSync,lstatSync,mkdirSync,readlinkSync,realpathSync,statSync,symlinkSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {prepareWindowsCodexHome} from './windows-auth-reference.js';
/** Separate thread stores prevent the desktop app from acquiring this server's writer locks.
 * Authentication stays in the host's existing store; no tokens are read or copied here. */
export function prepareCodexServerHome(home:string,authHome:string){
 if(process.platform==='win32')return prepareWindowsCodexHome(home,authHome);
 home=resolve(home);authHome=resolve(authHome);
 if(home===authHome)throw Error('Codex Server 必须使用独立运行目录。');
 mkdirSync(home,{recursive:true,mode:0o700});
 if(lstatSync(home).isSymbolicLink()||realpathSync(home)===realpathSync(authHome))throw Error('Codex Server 运行目录不能指向桌面数据。');
 chmodSync(home,0o700);
 const source=join(authHome,'auth.json'),target=join(home,'auth.json');
 try{if(!lstatSync(source).isFile())throw Error();}catch{throw Error('主机 Codex 登录文件尚不可用，请先完成主机 Codex 登录。');}
 let stat;try{stat=lstatSync(target);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 if(!stat)symlinkSync(source,target);
 else if(!stat.isSymbolicLink()||resolve(home,readlinkSync(target))!==source)throw Error('Codex Server 登录引用不匹配，已保留现有文件。');
 return home;
}

const exec=promisify(execFile);
async function gnomeSetting(schema:string,key:string){
 const {stdout}=await exec('/usr/bin/gsettings',['get',schema,key],{timeout:1200,maxBuffer:2048});
 return stdout.trim().replace(/^'(.*)'$/,'$1');
}

/** GUI-launched Linux services may lack the user's terminal proxy environment. */
export async function linuxCodexEnvironment(env=process.env,platform=process.platform,setting=gnomeSetting){
 const proxyKeys=['HTTPS_PROXY','https_proxy','HTTP_PROXY','http_proxy','ALL_PROXY','all_proxy'];
 if(platform!=='linux'||proxyKeys.some(key=>env[key]))return env;
 const schema='org.gnome.system.proxy';
 try{
  if(await setting(schema,'mode')!=='manual')return env;
  const useHTTP=await setting(schema,'use-same-proxy')==='true';
  const section=schema+(useHTTP?'.http':'.https');
  const [host,port]=await Promise.all([setting(section,'host'),setting(section,'port')]);
  if(!['localhost','127.0.0.1','::1'].includes(host)||!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535)return env;
  const proxy='http://'+(host==='::1'?'[::1]':host)+':'+port;
  return {...env,HTTPS_PROXY:proxy,https_proxy:proxy};
 }catch{return env;}
}

/** Match the desktop's selected Linux engine when a separate PATH install has an older model catalog. */
export function personalCodexServerExecutable(fallback:string|null,env=process.env,platform=process.platform){
 if(platform!=='linux'||env.MAC_BUTLER_CODEX_CLI||env.MAC_BUTLER_CODEX_BIN)return fallback;
 const packages=resolve(env.CODEX_HOME||join(homedir(),'.codex'),'packages','app-server-daemon');
 try{
  const executable=realpathSync(join(packages,'current','bin','codex'));
  accessSync(executable,constants.X_OK);
  if(statSync(executable).isFile())return executable;
 }catch{/* Standalone CLI installations have no managed daemon package. */}
 return fallback;
}
