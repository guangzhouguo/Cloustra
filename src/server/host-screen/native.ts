import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,chmodSync,writeFileSync,readFileSync,statSync,rmSync,createWriteStream,openSync,closeSync,constants,type WriteStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import type {HostScreenNative,HostScreenStatus,HostScreenNativeAction} from '../../shared/host-screen.js';
import {MacLoginPreparation,type LoginPreparationNative} from './preparation.js';
const status=z.object({state:z.enum(['locked','unlocked','unknown','unavailable','no-user']),user:z.string().nullable().default(null),accessibility:z.boolean(),canLock:z.boolean(),canUnlock:z.boolean(),detail:z.string().max(400),quickUnlockConfigured:z.boolean().optional()}).strict();
export class MacHostScreen implements HostScreenNative {
 private preparation:LoginPreparationNative;
 constructor(private executable=fileURLToPath(new URL('../../native/ButlerScreenControl.app/Contents/MacOS/ButlerScreenControl',import.meta.url)),preparation?:LoginPreparationNative){
  this.preparation=preparation??new MacLoginPreparation(join(dirname(dirname(dirname(dirname(executable)))),'ButlerLoginPreparation.app/Contents/MacOS/ButlerLoginPreparation'));
 }
 private unavailable(detail:string):HostScreenStatus{return {state:'unavailable',user:null,accessibility:false,canLock:false,canUnlock:false,detail};}
 async inspect():Promise<HostScreenStatus>{
  if(process.platform!=='darwin')return this.unavailable('当前仅支持已登录的 macOS 主机会话。');
  if(!existsSync(this.executable))return this.unavailable('此主机版本尚未安装锁屏组件，请更新主机云舱。');
  try{const [value,loginPreparation]=await Promise.all([this.execute('status'),this.preparation.inspect()]);return {...value,loginPreparation};}catch{return this.unavailable('无法读取系统锁屏状态，请检查主机组件。');}
 }
 async run(action:HostScreenNativeAction,password?:string):Promise<HostScreenStatus>{
  if(action==='wake'){
   if(await this.preparation.inspect()==='ready')await this.preparation.prepare();
   else await this.execute('wake'); // Preserve existing behavior until the new component is authorized.
   return this.inspect();
  }
  if(action==='permissions'){
   const before=await this.execute('status');
   if(before.state!=='unlocked')throw Error('请先在 Mac 本机解锁后设置系统权限。');
   if(before.accessibility&&await this.preparation.inspect()==='permission-required'){
    await this.preparation.permissions();return this.inspect();
   }
  }
  return this.execute(action,password);
 }
 private async execute(action:HostScreenNativeAction|'status',password?:string):Promise<HostScreenStatus>{
  // LaunchServices gives the helper its own app identity. Direct spawn inherits
  // the server/terminal's TCC responsibility and ignores a grant to the helper.
  const directory=mkdtempSync(join(tmpdir(),'butler-screen-ipc-'));chmodSync(directory,0o700);
  const output=join(directory,'status.json'),input=join(directory,'input.pipe');
  let writer:WriteStream|undefined,closed:Promise<void>|undefined,secret:Buffer|undefined;
  const args=['-n','-g','-W',dirname(dirname(dirname(this.executable))),'--stdin',password===undefined?'/dev/null':input,'--stdout',output,'--stderr','/dev/null','--args',action];
  let child:ReturnType<typeof spawn>|undefined;
  try{
   writeFileSync(output,'',{flag:'wx',mode:0o600});
   if(password!==undefined){
    if(spawnSync('/usr/bin/mkfifo',['-m','600',input],{stdio:'ignore'}).status!==0)throw Error();
    // Only a kernel FIFO carries the credential: no regular credential file,
    // argv, environment variable, shell expansion or clipboard is involved.
    secret=Buffer.from(JSON.stringify({password}));writer=createWriteStream(input);
    closed=new Promise(resolve=>writer!.once('close',()=>{secret?.fill(0);resolve();}));writer.on('error',()=>{});writer.end(secret);
   }
   const deadline=Date.now()+15000;
   child=spawn('/usr/bin/open',args,{stdio:'ignore',timeout:15000,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
   await new Promise<void>((resolve,reject)=>{child!.once('error',reject);child!.once('close',()=>resolve());});
   // open -W can report GetProcessPID/kevent races for very short-lived apps.
   // Completion requires a valid helper report, never just open's exit code.
   while(Date.now()<deadline){
    const length=statSync(output).size;if(length>8192)throw Error();
    if(length)try{return status.parse(JSON.parse(readFileSync(output,'utf8')));}catch{}
    await new Promise(resolve=>setTimeout(resolve,50));
   }
   throw Error();
  }catch{throw Error('主机锁屏组件操作未完成。');}
  finally{
   if(child&&child.exitCode===null&&!child.killed)child.kill();
   // If LaunchServices never opened stdin, release the pending FIFO writer.
   // Destroying a stream alone cannot cancel a blocking open(2) on macOS.
   if(writer&&!writer.closed){
    let reader:number|undefined;
    try{reader=openSync(input,constants.O_RDONLY|constants.O_NONBLOCK);writer.destroy();await closed;}
    finally{if(reader!==undefined)closeSync(reader);}
   }
   secret?.fill(0);rmSync(directory,{recursive:true,force:true});
  }
 }
}
