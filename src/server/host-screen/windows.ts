import {windowsScript} from '../../shared/private-files.mjs';
import type {HostScreenNative,HostScreenNativeAction,HostScreenStatus} from '../../shared/host-screen.js';
const declaration=`Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class ButlerDesktop{[DllImport("user32.dll",SetLastError=true)]public static extern IntPtr OpenInputDesktop(uint a,bool b,uint c);[DllImport("user32.dll")]public static extern bool CloseDesktop(IntPtr d);[DllImport("user32.dll")]public static extern bool LockWorkStation();}';`;
export class WindowsHostScreen implements HostScreenNative{
 readonly lockOnly=true;
 async inspect():Promise<HostScreenStatus>{
  try{
   const state=windowsScript(declaration+'$d=[ButlerDesktop]::OpenInputDesktop(0,$false,256);if($d -eq [IntPtr]::Zero){"locked"}else{[void][ButlerDesktop]::CloseDesktop($d);"unlocked"}');
   if(state!=='locked'&&state!=='unlocked')throw Error();
   return {platform:'win32',state,user:process.env.USERNAME??null,accessibility:false,canLock:state==='unlocked',canUnlock:false,quickUnlockConfigured:false,loginPreparation:'unavailable',detail:state==='locked'?'Windows 已锁屏，请在本机使用 Windows Hello 或登录密码解锁。':'Windows 桌面已登录；支持锁屏，安全登录界面由 Windows 管理。'};
  }catch{return {platform:'win32',state:'unavailable',user:null,accessibility:false,canLock:false,canUnlock:false,detail:'无法读取当前 Windows 桌面状态。'};}
 }
 async run(action:HostScreenNativeAction):Promise<HostScreenStatus>{
  if(action!=='lock')throw Error('请在 Windows 本机完成解锁或登录设置。');
  windowsScript(declaration+'if(![ButlerDesktop]::LockWorkStation()){throw "Lock failed"}');
  for(let attempt=0;attempt<10;attempt++){const status=await this.inspect();if(status.state==='locked')return status;await new Promise(resolve=>setTimeout(resolve,100));}
  throw Error('尚未确认 Windows 锁屏状态。');
 }
}
