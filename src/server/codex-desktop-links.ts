import {windowsScriptAsync} from '../shared/private-files.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {win32} from 'node:path';
const execute=promisify(execFile);
// Require an installed desktop protocol handler as well as a verifiable mode.
export async function desktopModeHandler(platform:NodeJS.Platform){
  if(platform==='darwin')return true;
  try{
    if(platform==='linux'){
      const {stdout}=await execute('/usr/bin/xdg-mime',['query','default','x-scheme-handler/codex'],{timeout:2000,maxBuffer:4096});
      return /^(?:com\.openai\.)?(?:chatgpt|codex)(?:-desktop)?\.desktop$/i.test(stdout.trim());
    }
    if(platform==='win32'){
      const reg=win32.join(process.env.SystemRoot||'C:\\Windows','System32','reg.exe');
      const {stdout}=await execute(reg,['query','HKCR\\codex\\shell\\open\\command','/ve'],{windowsHide:true,timeout:2000,maxBuffer:8192});
      return /\bREG_SZ\s+"?[a-z]:\\[^"\r\n]*\\(?:codex|chatgpt)\.exe"?\s/i.test(stdout);
    }
  }catch{/* No registered handler. */}
  return false;
}
export async function launchCodexLink(url:string,platform:NodeJS.Platform){
 if(!/^codex:\/\/(?:new(?:\?mode=(?:codex|work))?|threads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(url))throw Error('无效的桌面应用地址。');
 if(platform==='win32')return windowsScriptAsync('Start-Process -FilePath $env:CLOUSTRA_MODE_URL',{env:{CLOUSTRA_MODE_URL:url},timeout:10000});
 if(platform==='linux')return execute('/usr/bin/xdg-open',[url],{timeout:10000,maxBuffer:4096});
 if(platform!=='darwin')throw Error('主机没有可用的桌面应用入口。');
 return execute('/usr/bin/open',['-a','/Applications/ChatGPT.app',url],{timeout:10000,maxBuffer:4096});
}
