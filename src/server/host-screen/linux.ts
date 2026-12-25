import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {HostScreenNative,HostScreenNativeAction,HostScreenStatus} from '../../shared/host-screen.js';

const execute=promisify(execFile);
async function loginctl(args:string[]){
 return (await execute('/usr/bin/loginctl',args,{timeout:2000,maxBuffer:4096,encoding:'utf8'})).stdout.trim();
}

// Only the current user's local graphical login is eligible. Never operate on
// all sessions or collect an unlock credential for the OS login screen.
export class LinuxHostScreen implements HostScreenNative {
 readonly lockOnly=true;
 constructor(private readonly query=loginctl,private readonly uid=process.getuid?.()){}
 private async graphicalSession(){
  if(this.uid===undefined)throw Error();
  const id=await this.query(['show-user',String(this.uid),'-p','Display','--value']);
  if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||id.startsWith('-'))throw Error();
  const details=await this.query(['show-session',id,'-p','User','-p','Type','-p','Remote','-p','LockedHint','-p','Active']);
  const p=Object.fromEntries(details.split('\n').map(line=>line.split('=')));
  if(p.User!==String(this.uid)||p.Remote!=='no'||!['x11','wayland'].includes(p.Type)||
     !['yes','no'].includes(p.LockedHint)||p.Active!=='yes'&&p.LockedHint!=='yes')throw Error();
  return {id,locked:p.LockedHint==='yes'};
 }
 private status(locked:boolean):HostScreenStatus{
  return {platform:'linux',user:null,accessibility:false,canUnlock:false,canLock:!locked,state:locked?'locked':'unlocked',detail:'请在 Linux 主机上解锁。'};
 }
 async inspect():Promise<HostScreenStatus>{
  try {
   const {locked}=await this.graphicalSession();
   return this.status(locked);
  }catch{return {...this.status(true),state:'unavailable',detail:'未检测到可控制的 Linux 图形登录会话。'};}
 }
 async run(action:HostScreenNativeAction):Promise<HostScreenStatus>{
  if(action!=='lock')throw Error('请在 Linux 主机上解锁或管理登录设置。');
  const session=await this.graphicalSession();
  if(!session.locked)await this.query(['lock-session',session.id]);
  for(let i=0;i<8;i++){
   const current=await this.graphicalSession();
   if(current.id!==session.id)break;
   if(current.locked)return this.status(true);
   await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error('未能确认 Linux 锁屏状态。');
 }
}
