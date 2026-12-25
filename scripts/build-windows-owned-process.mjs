import {execFileSync} from 'node:child_process';
import {existsSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
export function buildWindowsOwnedProcess(root,out){
 if(process.platform!=='win32')return;
 const compiler=join(process.env.SystemRoot||'C:/Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe');
 if(!existsSync(compiler))throw Error('Windows .NET Framework C# compiler is unavailable');
 const directory=join(out,'native');mkdirSync(directory,{recursive:true});
 execFileSync(compiler,['/nologo','/optimize+','/target:exe','/r:System.Web.Extensions.dll','/out:'+join(directory,'CloustraOwnedProcess.exe'),join(root,'native/windows/OwnedProcess.cs'),join(root,'native/windows/CodeSandbox.cs')],{windowsHide:true,stdio:'pipe'});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))buildWindowsOwnedProcess(process.cwd(),resolve('.local/windows-owned-process'));
