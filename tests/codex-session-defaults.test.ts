import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync,linkSync,symlinkSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {secureDirectory,windowsScript} from '../src/shared/private-files.mjs';
import {readCodexSessionDefaults} from '../src/server/codex-session-defaults';

const roots:string[]=[];
const policy={model:'fixture-model',effort:'high',permissionMode:'workspace'};
function fixture(){const root=mkdtempSync(join(tmpdir(),'session-defaults-'));roots.push(root);secureDirectory(root);return {root,file:join(root,'codex-session-defaults.json')};}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
it('reads only explicit private host policy and rejects malformed or oversized settings',()=>{
 const {root,file}=fixture();expect(readCodexSessionDefaults(root)).toBeUndefined();
 writeFileSync(file,JSON.stringify(policy),{mode:0o600});expect(readCodexSessionDefaults(root)).toEqual(policy);
 for(const text of ['{}',JSON.stringify({...policy,extra:true}),' '.repeat(4097)]){
  writeFileSync(file,text);expect(()=>readCodexSessionDefaults(root)).toThrow('默认设置无效');
 }
});
it('rejects shared permissions and additional hard links',()=>{
 const {root,file}=fixture();writeFileSync(file,JSON.stringify(policy),{mode:0o600});
 linkSync(file,join(root,'alias.json'));expect(()=>readCodexSessionDefaults(root)).toThrow('默认设置无效');rmSync(join(root,'alias.json'));
 if(process.platform==='win32')windowsScript('$acl=Get-Acl -LiteralPath $env:BUTLER_ACL_TARGET;$rule=New-Object System.Security.AccessControl.FileSystemAccessRule([System.Security.Principal.SecurityIdentifier]"S-1-1-0","Read","Allow");$acl.AddAccessRule($rule);Set-Acl -LiteralPath $env:BUTLER_ACL_TARGET -AclObject $acl',{env:{BUTLER_ACL_TARGET:file}});
 else chmodSync(file,0o644);
 expect(()=>readCodexSessionDefaults(root)).toThrow('默认设置无效');
});
it('rejects a symbolic policy file even when its target is private',context=>{
 const {root,file}=fixture(),target=join(root,'target.json');writeFileSync(target,JSON.stringify(policy),{mode:0o600});
 try{symlinkSync(target,file,'file');}catch(error){if(process.platform==='win32'&&(error as NodeJS.ErrnoException).code==='EPERM'){context.skip();return;}throw error;}
 expect(()=>readCodexSessionDefaults(root)).toThrow('默认设置无效');
});
