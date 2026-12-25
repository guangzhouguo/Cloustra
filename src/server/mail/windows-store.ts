import {createHash,randomUUID} from 'node:crypto';
import {existsSync,linkSync,lstatSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {powershell,privatePath,secureDirectory,windowsScript} from '../../shared/private-files.mjs';

// DPAPI CurrentUser is bound to the installation and credential id. Only the
// encrypted payload is written to disk. Neither value goes on the command line.
export class WindowsMailStore {
 private readonly directory:string;
 constructor(dataDir:string){this.directory=resolve(dataDir,'mail-credentials');}
 async available(){return process.platform==='win32'&&existsSync(powershell);}
 private path(id:string){
  if(process.platform!=='win32'||!/^[0-9a-f-]{36}$/i.test(id))throw Error();
  secureDirectory(this.directory);
  return join(this.directory,id+'.dpapi');
 }
 private crypt(action:'Protect'|'Unprotect',id:string,bytes:Buffer){
  const entropy=createHash('sha256').update(JSON.stringify(['Cloustra.mail.v1',this.directory,id])).digest('base64');
  return Buffer.from(windowsScript('Add-Type -AssemblyName System.Security;$data=[Convert]::FromBase64String([Console]::In.ReadToEnd());$entropy=[Convert]::FromBase64String($env:CLOUSTRA_MAIL_SCOPE);[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+action+'($data,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)))',{input:bytes.toString('base64'),env:{CLOUSTRA_MAIL_SCOPE:entropy}}),'base64');
 }
 private check(file:string){
  const info=lstatSync(file);
  if(!info.isFile()||info.nlink!==1||info.size>256*1024||!privatePath(file,info))throw Error();
 }
 async read(id:string){
  const file=this.path(id);
  this.check(file);
  const bytes=this.crypt('Unprotect',id,readFileSync(file));
  try{return bytes.toString('utf8');}finally{bytes.fill(0);}
 }
 async write(id:string,value:string,action:'create'|'replace'){
  const file=this.path(id),temp=file+'.'+randomUUID()+'.tmp',bytes=Buffer.from(value);
  let cipher:Buffer;
  try{cipher=this.crypt('Protect',id,bytes);}finally{bytes.fill(0);}
  if(!cipher.length)throw Error();
  writeFileSync(temp,cipher,{mode:0o600,flag:'wx',flush:true});
  try{
   this.check(temp);
   if(action==='replace'){this.check(file);renameSync(temp,file);}
   else linkSync(temp,file);
  }finally{if(existsSync(temp))unlinkSync(temp);}
 }
 async remove(id:string){
  const file=this.path(id);
  if(existsSync(file)){this.check(file);unlinkSync(file);}
 }
}
