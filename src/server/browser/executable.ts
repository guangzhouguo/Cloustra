import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
export function windowsBrowser(env:NodeJS.ProcessEnv=process.env,platform:NodeJS.Platform=process.platform,exists:(path:string)=>boolean=existsSync):string|undefined{
 if(platform!=='win32')return undefined;
 const roots=[env.ProgramFiles||'C:\\Program Files',env['ProgramFiles(x86)']||'C:\\Program Files (x86)',env.LOCALAPPDATA||join(homedir(),'AppData/Local')];
 return [...roots.map(root=>join(root,'Google/Chrome/Application/chrome.exe')),...roots.map(root=>join(root,'Microsoft/Edge/Application/msedge.exe'))].find(exists);
}
