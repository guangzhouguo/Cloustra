import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
export const windowsGitVersion='2.56.0.windows.4';
export const windowsGitArchiveSha256='e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877';
export function bootstrapWindowsGit(root){
 const cache=join(root,'.local/windows-downloads'),directory=join(root,'.local/windows-git');
 mkdirSync(cache,{recursive:true});mkdirSync(directory,{recursive:true});
 const archive=join(cache,'MinGit-2.56.0.4-64-bit.zip');
 const valid=()=>existsSync(archive)&&createHash('sha256').update(readFileSync(archive)).digest('hex')===windowsGitArchiveSha256;
 if(!valid()){
  const fetched=spawnSync('curl.exe',['--fail','--location','--retry','2','--connect-timeout','15','--max-time','180','--silent','--show-error','--output',archive,'https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.4/MinGit-2.56.0.4-64-bit.zip'],{windowsHide:true,stdio:'inherit'});
  if(fetched.status!==0||!valid())throw Error('Windows Git download checksum mismatch');
 }
 const extracted=spawnSync('tar.exe',['-xf',archive,'-C',directory],{windowsHide:true,stdio:'inherit'});
 if(extracted.status!==0)throw Error('Windows Git extraction failed');
 const probe=spawnSync(join(directory,'cmd/git.exe'),['--version'],{windowsHide:true,encoding:'utf8'});
 if(probe.status!==0||probe.stdout.trim()!=='git version '+windowsGitVersion)throw Error('Bundled Windows Git version mismatch');
 return resolve(directory);
}
