import {accessSync,constants,readFileSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,isAbsolute,join,relative,resolve} from 'node:path';

function installedAppServerHelper(bundle) {
 const versions=join(bundle,'Contents/Frameworks/Codex Framework.framework/Versions');
 const suffix='Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)';
 try {
  const executable=realpathSync(join(versions,'Current',suffix));
  const [version]=relative(versions,executable).split('/');
  if(/^\d+(?:\.\d+)*$/.test(version)&&executable===join(versions,version,suffix)&&usableExecutable(executable))return executable;
 }catch{}
 return null;
}

export function desktopCandidates(home=homedir()) {
 return ['/Applications',join(home,'Applications')].flatMap(root=>[
  {bundle:join(root,'ChatGPT.app'),desktopHelper:installedAppServerHelper(join(root,'ChatGPT.app')),desktop:join(root,'ChatGPT.app/Contents/MacOS/ChatGPT'),kernel:join(root,'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')},
  {bundle:join(root,'Codex.app'),desktop:join(root,'Codex.app/Contents/MacOS/Codex'),kernel:join(root,'Codex.app/Contents/Resources/codex')},
 ]);
}
export function usableExecutable(path,{dataDir}={}) {
 if(!path||!isAbsolute(path))return null;
 try {
  accessSync(path,constants.X_OK);const actual=realpathSync(path);
  if(!statSync(actual).isFile())return null;
  if(dataDir&&[join(dataDir,'codex-launch/codex'),resolve(dataDir,'../codex-launch/codex')].some(p=>{try{return realpathSync(p)===actual;}catch{return false;}}))return null;
  // Reject both the relay module and shell wrappers that invoke it, including copied launchers.
  const stat=statSync(actual);
  if(stat.size<65536&&/codex-desktop-(?:relay|sidecar)\.mjs/.test(readFileSync(actual,'utf8')))return null;
  return actual;
 }catch{return null;}
}
export function discoverCodex({home=homedir(),env=process.env,dataDir,desktops=desktopCandidates(home)}={}) {
 const desktop=desktops.find(d=>usableExecutable(d.desktop));
 const explicit=env.MAC_BUTLER_CODEX_CLI||env.MAC_BUTLER_CODEX_BIN;
 const windows=[];
 if(process.platform==='win32'){
  const directory=join(env.LOCALAPPDATA||join(home,'AppData/Local'),'OpenAI/Codex/bin');
  try{for(const name of readdirSync(directory).reverse())windows.push(join(directory,name,'codex.exe'));}catch{}
 }
 const candidates=explicit?[explicit]:[...desktops.map(d=>d.kernel),...(env.PATH??'').split(delimiter).filter(isAbsolute).map(p=>join(p,process.platform==='win32'?'codex.exe':'codex')),...windows];
 const executable=candidates.map(p=>usableExecutable(p,{dataDir})).find(Boolean)??null;
 return {executable,desktop:desktop?.desktop??null,bundle:desktop?.bundle??null,desktopHelper:desktop?.desktopHelper??null};
}

// Legacy location: the bundled kernel inside the desktop app. Current ChatGPT builds no
// longer ship it, so this stays only as the last-resort default.
export const defaultCodexExecutable='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
export const codexCliEnv='MAC_BUTLER_CODEX_CLI';

/** Resolve the real kernel, never the installed relay launcher. */
export function resolveCodexExecutable({dataDir,env=process.env,fallback,executable}={}){
 if(executable)return executable;
 if(fallback!==undefined){
  for(const candidate of [env[codexCliEnv],fallback]){const found=usableExecutable(candidate,{dataDir});if(found)return found;}
  return null;
 }
 return discoverCodex({dataDir,env}).executable;
}
