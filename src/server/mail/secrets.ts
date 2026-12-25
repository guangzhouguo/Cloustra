import {spawn} from 'node:child_process';
import {LinuxSecretStore} from '../credential-vault/linux-secret.js';
import {WindowsMailStore} from './windows-store.js';
import {access,constants,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import type {MailSecret,MailSecretVault} from './types.js';

const oauth=z.object({provider:z.enum(['google','microsoft']),accessToken:z.string().min(1).max(16384),refreshToken:z.string().min(1).max(16384),expiresAt:z.number().finite().nonnegative(),scope:z.string().max(4096)}).strict();
const secretSchema=z.union([z.object({password:z.string().min(1).max(8192)}).strict(),z.object({oauth}).strict()]);
const unavailable=()=>Object.assign(Error('邮件凭据暂不可用，请在主机检查系统凭据存储或重新连接邮箱。'),{status:503});
function helperPath(){
 const packaged=fileURLToPath(new URL('../../native/ButlerMailVault',import.meta.url));
 return existsSync(packaged)?packaged:fileURLToPath(new URL('../../../dist/server/native/ButlerMailVault',import.meta.url));
}
export interface MacMailSecretVaultOptions {executable?:string;platform?:NodeJS.Platform}
/** Independent mail namespace. Secrets cross only bounded private pipes. */
export class MacMailSecretVault implements MailSecretVault {
 private executable:string;private platform:NodeJS.Platform;
 constructor(options:MacMailSecretVaultOptions={}){this.executable=options.executable??helperPath();this.platform=options.platform??process.platform;}
 async available(){return this.platform==='darwin'&&await new Promise<boolean>(resolve=>access(this.executable,constants.X_OK,error=>resolve(!error)));}
 private async execute(action:'get'|'put'|'replace'|'remove',id:string,secret?:MailSecret):Promise<unknown>{
  const parsed=secret===undefined?undefined:secretSchema.safeParse(secret);
  if(!z.string().uuid().safeParse(id).success||parsed&&!parsed.success||!await this.available())throw unavailable();
  return new Promise((resolve,reject)=>{
   const input=Buffer.from(JSON.stringify({id,...(parsed?.success?{secret:parsed.data}:{})})),chunks:Buffer[]=[];
   let bytes=0,settled=false;
   const child=spawn(this.executable,[action],{stdio:['pipe','pipe','ignore'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},timeout:10000,killSignal:'SIGKILL'});
   const finish=(value?:unknown)=>{if(settled)return;settled=true;input.fill(0);for(const part of chunks)part.fill(0);value===undefined?reject(unavailable()):resolve(value);};
   child.stdin.on('error',()=>{});child.stdin.end(input,()=>input.fill(0));
   child.stdout.on('data',(part:Buffer)=>{bytes+=part.length;if(bytes>131072){child.kill('SIGKILL');finish();}else chunks.push(part);});
   child.once('error',()=>finish());child.once('close',code=>{
    if(code!==0)return finish();const output=Buffer.concat(chunks);
    try{finish(JSON.parse(output.toString('utf8')));}catch{finish();}finally{output.fill(0);}
   });
  });
 }
 async get(id:string):Promise<MailSecret>{const result=z.object({secret:secretSchema}).strict().safeParse(await this.execute('get',id));if(!result.success)throw unavailable();return result.data.secret;}
 private async write(action:'put'|'replace'|'remove',id:string,secret?:MailSecret){const result=z.object({ok:z.literal(true)}).strict().safeParse(await this.execute(action,id,secret));if(!result.success)throw unavailable();}
 async put(id:string,secret:MailSecret){await this.write('put',id,secret);}
 async replace(id:string,secret:MailSecret){await this.write('replace',id,secret);}
 async remove(id:string){await this.write('remove',id);}
}

// Keep mail separate from the delegated password catalog, including OAuth refresh tokens.
type MailStore=Pick<LinuxSecretStore,'available'|'read'|'remove'>&{write(id:string,value:string,action:'create'|'replace'):Promise<void>};
export class SystemMailVault implements MailSecretVault {
 constructor(private readonly store:MailStore){}
 available(){return this.store.available();}
 private async checked<T>(id:string,action:()=>Promise<T>){
  if(!z.string().uuid().safeParse(id).success)throw unavailable();
  try{return await action();}catch{throw unavailable();}
 }
 get(id:string){return this.checked(id,async()=>{
  const value=await this.store.read(id);
  if(!value)throw unavailable();
  return secretSchema.parse(JSON.parse(value));
 });}
 put(id:string,secret:MailSecret){return this.checked(id,()=>this.store.write(id,JSON.stringify(secretSchema.parse(secret)),'create'));}
 replace(id:string,secret:MailSecret){return this.checked(id,()=>this.store.write(id,JSON.stringify(secretSchema.parse(secret)),'replace'));}
 remove(id:string){return this.checked(id,()=>this.store.remove(id));}
}
export function hostMailVault(dataDir:string):MailSecretVault{
 if(process.platform==='linux')return new SystemMailVault(new LinuxSecretStore(dataDir,'mail'));
 if(process.platform==='win32')return new SystemMailVault(new WindowsMailStore(dataDir));
 return new MacMailSecretVault();
}
