import {existsSync,lstatSync,renameSync,writeFileSync} from 'node:fs';
import {basename,join} from 'node:path';

// Check before createDesktopApp initializes login-client.json. Never probe a protected
// directory for consent. This marker records an offer, not a macOS permission grant.
function firstLaunchPending(profile,pending,offered){
 if(existsSync(offered))return false;
 if(existsSync(pending))return true;
 try{lstatSync(join(profile,'login-client.json'));return false;}
 catch(error){if(error.code!=='ENOENT')return false;}
 try{
  writeFileSync(pending,'1\n',{flag:'wx',mode:0o600});
  return true;
 }catch{return false;}
}

export function macFileAccess({platform,packaged,profile,appPath,interactive,systemVersion,language,showDialog,openExternal,showMessage}){
 if(platform!=='darwin'||!packaged||!appPath.endsWith('.app')||appPath.startsWith('/Volumes/')||
    appPath.includes('/AppTranslocation/')||/^next(-launcher)?\.app$/i.test(basename(appPath)))return;
 const name=basename(appPath,'.app');
 const pending=join(profile,'mac-file-access-pending'),offered=join(profile,'mac-file-access-offered');
 let available=firstLaunchPending(profile,pending,offered);
 const offer=interactive&&available;
 let detach;
 function consume(){
  if(!available)return false;
  available=false;
  detach?.();
  try{renameSync(pending,offered);return true;}catch{return false;}
 }
 const url=Number.parseInt(systemVersion,10)>=13
  ?'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles'
  :'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
 async function open(locale){
  consume();
  try{await openExternal(url);return true;}
  catch{showMessage(locale==='en'?'Open System Settings → Privacy & Security → Full Disk Access.':'请打开系统设置 → 隐私与安全性 → 完全磁盘访问权限。');return false;}
 }
 async function present(window){
  if(!offer||!available||window.isDestroyed())return;
  if(!window.isVisible()||!window.isFocused()){
   if(detach)return;
   const retry=()=>void present(window).catch(()=>{});
   detach=()=>{
    window.removeListener('focus',retry);
    window.removeListener('closed',detach);
    detach=undefined;
   };
   window.on('focus',retry);
   window.once('closed',detach);
   return;
  }
  if(!consume())return;
  const english=language==='en';
  const choice=await showDialog(window,{
   type:'info',cancelId:1,defaultId:0,
   message:english?'Set up Full Disk Access for Cloustra?':'要为云舱开启完全磁盘访问权限吗？',
   detail:english
    ?'This can reduce prompts when Cloustra opens files in Downloads and other folders. It also covers sensitive data such as Mail and Messages. You can skip this and still chat.\n\nIn System Settings, turn on “'+name+'”. If it’s missing, click + to add the app.'
    :'开启后，云舱读取“下载”等文件夹时可以减少授权提示。这项权限也覆盖邮件和信息等敏感数据。只用聊天可以跳过。\n\n如需开启，请在系统设置中打开“'+name+'”的开关。如果列表中没有它，点“+”添加应用。',
   buttons:english?['Open System Settings','Skip']:['打开系统设置','跳过'],
  });
  if(choice.response===0&&!window.isDestroyed())await open(language);
 }
 return {offer,present,open};
}
