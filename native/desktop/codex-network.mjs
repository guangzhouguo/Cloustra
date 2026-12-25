import {accessSync,constants,lstatSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,dirname,isAbsolute,join,resolve} from 'node:path';

// Use the same CLI for service startup and the child backend, including when
// the desktop environment did not read the user's shell startup files.
export function desktopCodexBinary(env,{platform=process.platform,home=homedir(),service}={}){
 if(platform!=='linux'&&platform!=='win32')return;
 if(env.MAC_BUTLER_CODEX_BIN)return env.MAC_BUTLER_CODEX_BIN;
 if(env.MAC_BUTLER_CODEX_CLI)return env.MAC_BUTLER_CODEX_CLI;
 if(platform==='win32')return service?.ready||service?.starting?service.executable:undefined;
 const dirs=(env.PATH??'').split(delimiter).filter(isAbsolute);
 const codexHome=env.CODEX_HOME||join(home,'.codex');
 for(const directory of [...dirs,join(home,'.local/bin'),join(home,'.npm-global/bin'),join(codexHome,'packages/app-server-daemon/current/bin')]){
  if(!isAbsolute(directory))continue;
  const path=join(directory,'codex');
  try{accessSync(path,constants.X_OK);if(statSync(path).isFile())return path;}catch{/* Continue discovery. */}
 }
}

export function sharedDesktopEnvironment(env){
 const socket=resolve(env.MAC_BUTLER_CODEX_SOCKET||join(env.CODEX_HOME||join(homedir(),'.codex'),'app-server-control/app-server-control.sock'));
 const target=realpathSync(socket),entry=lstatSync(socket),file=lstatSync(target),uid=process.getuid();
 const privateDir=path=>{const info=lstatSync(dirname(path));return info.isDirectory()&&info.uid===uid&&!(info.mode&0o077);};
 if(entry.uid!==uid||(!entry.isSocket()&&!entry.isSymbolicLink())||!privateDir(socket)||!privateDir(target)||
    file.uid!==uid||!file.isSocket()||file.mode&0o077)throw Error('Codex 共享连接权限异常。');
 // ws+unix splits the path at the first colon and does not unescape URL paths.
 const usable=path=>!path.includes(':')&&new URL('ws+unix://localhost'+path).pathname===path;
 const path=usable(socket)?socket:target;
 if(!usable(path))throw Error('Codex 共享连接路径不可用。');
 const next={...env,CODEX_APP_SERVER_USE_LOCAL_DAEMON:'1',CODEX_APP_SERVER_WS_URL:'ws+unix://localhost'+path+':/rpc'};
 delete next.CODEX_APP_SERVER_FORCE_CLI;
 delete next.CODEX_CLI_PATH;
 next.MAC_BUTLER_CODEX_TRANSPORT='daemon';
 return next;
}

const proxyKeys=['HTTPS_PROXY','https_proxy','HTTP_PROXY','http_proxy','ALL_PROXY','all_proxy'];
const loopback=['localhost','127.0.0.1','::1'];

function proxyURL(value){
 // Chromium returns routes in priority order. Keep the first route rather
 // than silently falling back to a different proxy or a direct connection.
 const first=value.split(';')[0].trim();
 if(first==='DIRECT')return;
 const match=first.match(/^(PROXY|HTTPS|SOCKS5|SOCKS4|SOCKS)\s+(\[[^\]]+\]|[a-zA-Z0-9._-]+):([0-9]+)$/);
 if(!match||Number(match[3])<1||Number(match[3])>65535)throw Error('Unsupported system proxy');
 const protocol={PROXY:'http',HTTPS:'https',SOCKS5:'socks5h',SOCKS4:'socks4a',SOCKS:'socks4a'}[match[1]];
 const url=new URL(`${protocol}://${match[2]}:${Number(match[3])}`);
 return `${url.protocol}//${url.host}`;
}

/** CLI daemons do not inherit Chromium's system proxy resolution. Resolve it
 * before the first start: subsequent desktop launches reuse this daemon's env.
 * Only the CLI child receives these values; explicit user env takes priority.
 */
export async function codexDaemonEnvironment(environment,{resolveProxy,timeoutMs=5000}={}){
 const env={...environment};
 if(!resolveProxy||proxyKeys.some(key=>!!env[key]))return env;
 let timer;
 try{
  const [http,https]=await Promise.race([
   Promise.all(['http://chatgpt.com','https://chatgpt.com'].map(async url=>proxyURL(await resolveProxy(url)))),
   new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('System proxy lookup timed out')),timeoutMs);}),
  ]);
  if(!http&&!https)return env;
  // Explicit empty values prevent another scheme's proxy from handling DIRECT.
  env.HTTP_PROXY=env.http_proxy=http??'';
  env.HTTPS_PROXY=env.https_proxy=https??'';
  for(const key of ['NO_PROXY','no_proxy'])env[key]=[...new Set([...(env[key]??'').split(',').filter(Boolean),...loopback])].join(',');
  return env;
 }finally{clearTimeout(timer);}
}
