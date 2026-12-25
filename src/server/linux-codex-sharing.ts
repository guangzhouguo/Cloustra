import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {access,link,lstat,mkdir,readFile,readlink,realpath,unlink,writeFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import type {CodexConnectionInfo} from '../shared/host-capabilities.js';
const execute=promisify(execFile);
const failed=(message:string)=>Object.assign(Error(message),{status:409});
const executable=async(file:string)=>{try{await access(file,constants.X_OK);return true;}catch{return false;}};
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const marker='# Cloustra ChatGPT menu v1 ';
function quoted(value:string){
 if(!isAbsolute(value)||/[\0\r\n]/.test(value))throw failed('启动路径不可用。');
 return '"'+value.replace(/%/g,'%%').replace(/[\\"`$]/g,'\\$&')+'"';
}
type Paths={system:string;user:string;script:string;node:string};
/** User opt-in only. Preserve the vendor's desktop file ID, icon, MIME types and URL arguments. */
export class LinuxChatGPTMenu {
 constructor(private paths:Paths){}
 private async entry(){
  const {system,script,node}=this.paths;
  const template=await readFile(system,'utf8');
  if(!/^\[Desktop Entry\]/.test(template)||!/^Exec=(?:\/usr\/bin\/)?chatgpt %U$/m.test(template)||
     template.match(/^Exec=/gm)?.length!==1||/^DBusActivatable=true/m.test(template))throw failed('当前 ChatGPT 菜单入口不支持自动共享。');
  await access(script,constants.R_OK);await access(node,constants.X_OK);
  const body=template.replace(/^Exec=.*$/m,()=>'Exec='+quoted(node)+' '+quoted(script)+' --shared-codex %U');
  return marker+digest(body)+'\n'+body;
 }
 private async existing(){
  const {user}=this.paths;
  let st;
  try{st=await lstat(user);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 'absent';throw error;}
  if(!st.isFile()||st.uid!==process.getuid?.()||st.nlink!==1||st.size>65536)return 'conflict';
  const text=await readFile(user,'utf8'),split=text.indexOf('\n');
  return split>0&&text.slice(0,split)===marker+digest(text.slice(split+1))?'enabled':'conflict';
 }
 async state():Promise<CodexConnectionInfo['menu']>{
  try{
   const state=await this.existing();
   if(state!=='absent')return state;
   await this.entry();return 'available';
  }catch{return 'unsupported';}
 }
 async set(enabled:boolean){
  const {user}=this.paths,dir=dirname(user);
  const state=await this.existing();
  if(state==='conflict')throw failed('已存在自定义 ChatGPT 菜单入口，云舱不会覆盖或删除它。');
  if(!enabled){if(state==='enabled')await unlink(user);return;}
  if(state==='enabled')return;
  const text=await this.entry();
  await mkdir(dir,{recursive:true,mode:0o755});
  const temp=join(dir,'.cloustra-'+randomUUID());
  await writeFile(temp,text,{mode:0o644,flag:'wx'});
  try{await link(temp,user);}finally{await unlink(temp);}
 }
}

// Match both ends of the live Unix socket. A process name or a ready daemon
// alone does not prove that ChatGPT uses this particular connection.
export function socketPeers(rows:string,target:string){
 const sockets=rows.split('\n').map(line=>line.trim().split(/\s+/)).filter(r=>r[1]==='ESTAB'&&r.length>=9);
 const pairs=new Set(sockets.filter(r=>r[4]===target).map(r=>r[7]+':'+r[5]));
 const peers=new Set<number>();
 for(const row of sockets){
  if(!pairs.has(row[5]+':'+row[7]))continue;
  for(const match of row.slice(8).join(' ').matchAll(/\bpid=(\d+)/g))peers.add(Number(match[1]));
 }
 return peers;
}
async function desktopStatus():Promise<CodexConnectionInfo['desktop']>{
 try{
  const target=await realpath(process.env.MAC_BUTLER_CODEX_SOCKET||join(process.env.CODEX_HOME||join(homedir(),'.codex'),'app-server-control/app-server-control.sock'));
  const {stdout}=await execute('/usr/bin/ss',['-xnpH'],{timeout:2000,maxBuffer:4*1024*1024});
  for(const pid of socketPeers(stdout,target)){
   const proc='/proc/'+pid;
   if((await lstat(proc)).uid===process.getuid?.()&&await readlink(proc+'/exe')==='/usr/lib/chatgpt/ChatGPT')return 'shared';
  }
  return 'unconfirmed';
 }catch{return 'unknown';}
}
export function linuxSharing(root:string){
 const script=join(root,'scripts/install-linux-desktop.mjs');
 const xdg=process.env.XDG_DATA_HOME;
 const menu=new LinuxChatGPTMenu({script,node:process.execPath,system:'/usr/share/applications/chatgpt.desktop',
  user:join(xdg&&isAbsolute(xdg)?xdg:join(homedir(),'.local/share'),'applications/chatgpt.desktop')});
 async function info(connected:boolean):Promise<CodexConnectionInfo>{
  const canOpen=await executable('/usr/bin/chatgpt')&&await executable(process.execPath)&&await access(script).then(()=>true,()=>false);
  const state=await menu.state();
  return {canOpen,menu:canOpen||state==='enabled'?state:'unsupported',desktop:!canOpen?'unavailable':connected?await desktopStatus():'unknown'};
 }
 async function open(){
  if(!await executable('/usr/bin/chatgpt'))throw failed('请先安装 ChatGPT 桌面端。');
  try{
   await execute(process.execPath,[script,'--open-shared'],{cwd:root,timeout:24000,maxBuffer:8192});
  }catch{throw failed('无法打开共享 ChatGPT，请确认桌面已登录并检查本机连接。');}
 }
 return {menu,info,open};
}
