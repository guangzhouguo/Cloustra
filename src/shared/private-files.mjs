import {promisify} from 'node:util';
// The hub bundle already declares createRequire in its ESM bootstrap.
import {createRequire as createAclRequire} from 'node:module';
import {execFile,execFileSync} from 'node:child_process';
import {closeSync,constants,fsyncSync,lstatSync,mkdirSync,openSync} from 'node:fs';
import {join,resolve} from 'node:path';

const windows=process.platform==='win32';
let nativeAcl;
if(windows && process.arch==='x64' && !process.versions.electron && process.env.MAC_BUTLER_RELEASE_CHANNEL==='development'){
 try{nativeAcl=createAclRequire(import.meta.url)('./windows-private-acl.cjs');}
 catch{/* Standalone tools and older runtimes retain the PowerShell checks. */}
}
const aclCache=new Map();
export const powershell=join(process.env.SystemRoot||process.env.SYSTEMROOT||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
function windowsInvocation(script,{env={},timeout=15000}={}){
 // Worker-thread environment keys are case-sensitive even on Windows. Remove
 // every spelling before setting PSModulePath, or CreateProcess may retain the
 // inherited PowerShell 7 path for a Windows PowerShell 5.1 child.
 const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>key.toUpperCase()!=='PSMODULEPATH'));
 const args=['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from('$ErrorActionPreference="Stop";$ProgressPreference="SilentlyContinue";[Console]::InputEncoding=[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);'+script,'utf16le').toString('base64')];
 const options={encoding:'utf8',windowsHide:true,timeout,maxBuffer:1024*1024,env:{...inherited,PSModulePath:join(process.env.SystemRoot||process.env.SYSTEMROOT||'C:\\Windows','System32/WindowsPowerShell/v1.0/Modules'),...env}};
 return {args,options};
}
export function windowsScript(script,{input,...settings}={}){
 const {args,options}=windowsInvocation(script,settings);
 return execFileSync(powershell,args,{...options,input,stdio:['pipe','pipe','pipe']}).trim();
}
export async function windowsScriptAsync(script,settings){
 const {args,options}=windowsInvocation(script,settings);
 const {stdout}=await promisify(execFile)(powershell,args,options);
 return stdout.trim();
}
const identity='$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User;';
const checkPrivate='function Test-Private([string]$target){if(([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw "Reparse point"};$acl=Get-Acl -LiteralPath $target;$owner=$acl.GetOwner([System.Security.Principal.SecurityIdentifier]);$allowed=@($sid.Value,"S-1-5-18","S-1-5-32-544");if($owner.Value -notin $allowed){throw "Foreign owner"};$ownAccess=$false;foreach($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -eq "Allow"){if($rule.IdentityReference.Value -notin $allowed){throw "Shared access"};if($rule.IdentityReference.Value -eq $sid.Value){$ownAccess=$true}}};if(!$ownAccess){throw "Missing owner grant"};"private"}';
const aclStamp=info=>[info.dev,info.ino,info.ctimeMs,info.size].join(':');
function remember(key,stamp){
 if(aclCache.size>512)aclCache.clear();aclCache.set(key,stamp);
}

/** Amortize PowerShell startup for known existing siblings only. Never interpret
 * a missing response, failed check or changed file as an authorization. Each
 * consumer still supplies its own current stat to privatePath. */
export function primePrivatePaths(paths){
 if(!windows||nativeAcl)return;
 const pending=new Map();
 for(const path of paths){
  const key=resolve(path);
  try{
   const info=lstatSync(key),stamp=aclStamp(info);
   if(!info.isSymbolicLink()&&(info.isDirectory()||info.isFile())&&aclCache.get(key)!==stamp)pending.set(key,stamp);
  }catch{/* The normal access path handles missing or inaccessible files. */}
 }
 if(pending.size<2)return;
 const keys=[...pending.keys()];
 try{
  const bits=windowsScript(identity+checkPrivate+
   ';$paths=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd());foreach($path in $paths){try{if((Test-Private $path) -eq "private"){[Console]::Write("1")}else{[Console]::Write("0")}}catch{[Console]::Write("0")}}',
   {input:JSON.stringify(keys)});
  if(bits.length!==keys.length||/[^01]/.test(bits))return;
  for(const [i,key] of keys.entries()){
   if(bits[i]!=='1')continue;
   const info=lstatSync(key),stamp=aclStamp(info);
   if(!info.isSymbolicLink()&&stamp===pending.get(key))remember(key,stamp);
  }
 }catch{/* Fall back to the same individual DACL checks. */}
}
/** Windows chmod does not remove inherited access. Protect the application's
 * own data root with a DACL for its user, SYSTEM and administrators instead. */
export function secureDirectory(path){
 mkdirSync(path,{recursive:true,mode:0o700});
 if(lstatSync(path).isSymbolicLink())throw Error('Private data cannot use a symbolic link');
 if(!windows||privatePath(path))return;
 windowsScript(identity+'$acl=New-Object System.Security.AccessControl.DirectorySecurity;$acl.SetAccessRuleProtection($true,$false);foreach($id in @($sid.Value,"S-1-5-18","S-1-5-32-544")){$rule=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]$id,"FullControl","ContainerInherit,ObjectInherit","None","Allow");$acl.AddAccessRule($rule)};[System.IO.Directory]::SetAccessControl($env:BUTLER_ACL_TARGET,$acl)',{env:{BUTLER_ACL_TARGET:resolve(path)}});
 aclCache.clear();
}
/** Inspect the real Windows DACL; never interpret POSIX mode bits as ACLs.
 * Cache by file identity/change time, so normal reads don't spawn PowerShell. */
export function privatePath(path,info=lstatSync(path)){
 if(info.isSymbolicLink())return false;
 if(!windows)return !(info.mode&0o077)&&(!process.getuid||info.uid===process.getuid());
 const key=resolve(path),stamp=aclStamp(info);
 if(nativeAcl){
  try{
   const answer=nativeAcl(key);
   if(typeof answer==='boolean')return answer;
  }catch{/* An unsupported result must fall through to the full check. */}
  aclCache.delete(key);
 }
 if(aclCache.get(key)===stamp)return true;
 try{
  if(windowsScript(identity+checkPrivate+';Test-Private $env:BUTLER_ACL_TARGET',{env:{BUTLER_ACL_TARGET:key}})!=='private')return false;
  remember(key,stamp);return true;
 }catch{return false;}
}
export function syncDirectory(path){
 // Windows cannot open directory handles with fs.open. Files are flushed before
 // atomic replacement; POSIX additionally persists the directory entry.
 if(windows)return;
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{fsyncSync(fd);}finally{closeSync(fd);}
}
