import {mkdtempSync,realpathSync,chmodSync,existsSync,statSync,linkSync,symlinkSync} from 'node:fs';
import {secureDirectory,windowsScript} from '../../src/shared/private-files.mjs';
export function privateTemp(prefix:string){const path=realpathSync.native(mkdtempSync(prefix));secureDirectory(path);return path;}
export function shareFixtureDirectory(path:string){
 if(process.platform!=='win32'){chmodSync(path,0o755);return;}
 const kind=statSync(path).isDirectory()?'Directory':'File';
 windowsScript(`$acl=[System.IO.${kind}]::GetAccessControl($env:BUTLER_ACL_TARGET,[System.Security.AccessControl.AccessControlSections]::Access);$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-5-32-545","ReadAndExecute","Allow")));[System.IO.${kind}]::SetAccessControl($env:BUTLER_ACL_TARGET,$acl)`,{env:{BUTLER_ACL_TARGET:path}});
}
/** Junctions and hard links exercise Windows reparse/alias rejection without
 * requesting the system-wide privilege required for Unix-style symlinks. */
export function fixtureLink(target:string,path:string,type?:'dir'|'file'|'junction'){
 if(process.platform!=='win32')return symlinkSync(target,path,type);
 if(existsSync(target)&&statSync(target).isFile())return linkSync(target,path);
 return symlinkSync(target,path,'junction');
}
