import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';

export function desktopInstallation(resources,{platform=process.platform}={}){
 const manifest=join(resources,'cloustra-installation.json');
 if(existsSync(manifest)){
  const value=JSON.parse(readFileSync(manifest,'utf8'));
  if(platform!=='linux'||value.format!==1||value.mode!=='local-development'||value.updates!==false)throw Error('本机开发安装标记无效。');
  return {localInstall:true,updatesEnabled:false};
 }
 if(!existsSync(join(resources,'cloustra-update-public.pem')))throw Error('更新验签配置缺失。请重新构建对应的统一应用。');
 return {localInstall:false,updatesEnabled:true};
}

// Linux replaces all options on each call. Electron does not populate the GTK version or support comments.
export function linuxAboutPanelOptions(resources,{name,version,localInstall,language='zh-CN'}){
 const english=language==='en';
 const lines=[`${english?'Version':'版本'} ${version} · Linux ${process.arch}`];
 let runtime;
 try{runtime=JSON.parse(readFileSync(join(resources,'cloustra-runtime.json'),'utf8'));}
 catch{/* Older or incomplete installs can still display their packaged version. */}
 if(runtime?.platform==='linux'&&runtime.arch===process.arch&&runtime.version===version&&
    typeof runtime.buildId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(runtime.buildId)){
  lines.push(`${english?'Build':'构建'} ${runtime.buildId}`);
 }
 if(localInstall)lines.push(english?'Local development build · Package updates not configured':'本机开发安装 · 安装包更新尚未配置');
 const iconPath=join(resources,'octopus.png');
 return {applicationName:name,applicationVersion:lines.join('\n'),...(existsSync(iconPath)?{iconPath}:{})};
}
