import {dirname,join} from 'node:path';
import {lstatSync,realpathSync} from 'node:fs';

// Keep the existing macOS bundle layout and use Electron's Linux layout.
export function resourcesDirectory(appPath,platform=process.platform){
 if(platform==='darwin')return join(appPath,'Contents/Resources');
 if(platform==='linux')return join(appPath,'resources');
 throw Error('Unsupported desktop platform');
}
export function applicationDirectory(resourcesPath,platform=process.platform){
 if(platform==='darwin')return dirname(dirname(resourcesPath));
 if(platform==='linux')return dirname(resourcesPath);
 throw Error('Unsupported desktop platform');
}
export function applicationExecutable(appPath,platform=process.platform){
 if(platform==='darwin')return join(appPath,'Contents/MacOS/Butler Browser Dev');
 if(platform==='linux')return join(appPath,'cloustra-development');
 throw Error('Unsupported desktop platform');
}
export function desktopEnvironment(environment=process.env,{platform=process.platform}={}){
 const env={...environment};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;delete env.NODE_PATH;
 if(platform==='linux'){
  const explicit=env.CHROME_DEVEL_SANDBOX;
  for(const candidate of explicit?[explicit]:['/opt/google/chrome/chrome-sandbox','/usr/lib/chromium/chrome-sandbox','/usr/lib/chromium-browser/chrome-sandbox']){
   try{
    const path=realpathSync(candidate),file=lstatSync(path);
    if(!file.isFile()||file.uid!==0||(file.mode&0o4000)===0||(file.mode&0o022)!==0||(file.mode&0o111)===0)throw Error('Invalid sandbox helper');
    env.CHROME_DEVEL_SANDBOX=path;break;
   }catch{if(explicit)throw Error('CHROME_DEVEL_SANDBOX 必须指向 root 拥有、不可由其他用户写入的 setuid 沙箱助手。');}
  }
 }
 return env;
}
