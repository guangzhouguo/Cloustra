import {windowsScript} from '../../src/shared/private-files.mjs';
export function windowsProcess(pid){
 if(!Number.isSafeInteger(pid)||pid<2)return null;
 try{
  return JSON.parse(windowsScript('$p=Get-CimInstance Win32_Process -Filter "ProcessId = '+pid+'";if(!$p){exit 1};$owner=Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid;@{pid=[int]$p.ProcessId;started=$p.CreationDate.ToUniversalTime().ToString("o");command=$p.CommandLine;node=$p.ExecutablePath;uid=$owner.Sid;currentSid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value}|ConvertTo-Json -Compress'));
 }catch{return null;}
}
export function windowsCommandMatches(command,node,entry){
 const quote=value=>'"'+value+'"';
 return [node,quote(node)].some(n=>[entry,quote(entry)].some(e=>command===n+' '+e));
}
