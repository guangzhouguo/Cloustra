import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {constants,existsSync} from 'node:fs';
import {privatePath,windowsScriptAsync} from '../../shared/private-files.mjs';
import {lstat,open,writeFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import {z} from 'zod';
import {MailError} from './errors.js';
import type {MailSecretVault} from './types.js';

// A developer registers the app once. No file paths, Google secrets or credentials
// can be supplied by a renderer. The picker runs on the host and never reads Downloads en masse.
async function chooseRegistration(signal:AbortSignal){
 try{
  if(process.platform==='win32'){
   const path=await windowsScriptAsync('Add-Type -AssemblyName System.Windows.Forms;$dialog=New-Object System.Windows.Forms.OpenFileDialog;$dialog.Filter="Google Desktop JSON (*.json)|*.json";if($dialog.ShowDialog() -eq "OK"){[Console]::Write($dialog.FileName)}',{timeout:90000});
   signal.throwIfAborted();
   if(!/^[a-z]:\\[^:\r\n]+\.json$/i.test(path))throw Error();
   return path;
  }
  if(process.platform==='linux'){
   const title='云舱邮箱 · 选择 Google 桌面客户端 JSON';
   const [command,...args]=existsSync('/usr/bin/zenity')?['/usr/bin/zenity','--file-selection','--title='+title,'--file-filter=*.json']:
    ['/usr/bin/kdialog','--title',title,'--getopenfilename','.','*.json'];
   if(!existsSync(command!))throw new MailError('选择配置文件需要主机安装 Zenity 或 KDialog。');
   const {stdout}=await promisify(execFile)(command!,args,{signal,timeout:90000,maxBuffer:8192});
   return stdout.replace(/\r?\n$/,'');
  }
  const {stdout}=await promisify(execFile)('/usr/bin/osascript',['-e',
   'POSIX path of (choose file with prompt "云舱邮局 · 请选择云舱在 Google Cloud 注册的桌面客户端 JSON" of type {"public.json"})'],
   {signal,timeout:90000,maxBuffer:8192,env:{PATH:'/usr/bin:/bin'}});
  return stdout.replace(/\r?\n$/,'');
 }catch(error){if(error instanceof MailError)throw error;throw new MailError('未选择 Google 客户端文件，登录尚未开始。');}
}
const client=z.object({
 client_id:z.string().max(512).regex(/^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/),
 client_secret:z.string().min(1).max(1024).regex(/^[\w-]+$/)
});
const downloaded=z.object({
 installed:client.extend({
  redirect_uris:z.array(z.string()).refine(uris=>uris.some(uri=>/^http:\/\/(localhost|127\.0\.0\.1)\/?$/.test(uri))),
  // All endpoints and scopes are pinned by MailOAuth, never taken from the file.
  auth_uri:z.literal('https://accounts.google.com/o/oauth2/auth').or(z.literal('https://accounts.google.com/o/oauth2/v2/auth')),
  token_uri:z.literal('https://oauth2.googleapis.com/token')
 })
}).strict();
const saved=z.object({kind:z.literal('google-desktop-v1'),client:client.strict()}).strict();

async function readSmall(path:string,limit:number,privateFile=false){
 if(!isAbsolute(path))throw Error();
 const before=await lstat(path);
 if(!before.isFile())throw Error();
 if(process.platform==='win32'&&!privateFile){
  const owner=await windowsScriptAsync("((Get-Acl -LiteralPath $env:CLOUSTRA_REGISTRATION).GetOwner([System.Security.Principal.SecurityIdentifier]) -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().User)",{env:{CLOUSTRA_REGISTRATION:path}});
  if(owner!=='True')throw Error();
 }
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 const buffer=Buffer.alloc(limit+1);
 try{
  const meta=await handle.stat();
  if(!meta.isFile()||meta.size>limit||meta.size<1||meta.dev!==before.dev||meta.ino!==before.ino||
    process.platform!=='win32'&&meta.uid!==process.getuid?.()||
    privateFile&&(meta.nlink!==1||!privatePath(path,meta)))throw Error();
  const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
  if(bytesRead!==meta.size)throw Error();
  return buffer.toString('utf8',0,bytesRead);
 }finally{buffer.fill(0);await handle.close();}
}

/** MailStore has already secured the per-instance mail directory. Only a random
 * keychain reference is persisted there. Never replace a registration on login. */
export class GoogleDesktopRegistration {
 private readonly file:string;
 private choosing=false;
 constructor(directory:string,private vault:MailSecretVault,private choose=chooseRegistration){
  this.file=join(directory,'google-desktop.ref');
 }
 get registered(){return existsSync(this.file);}
 async setup(guard:()=>void,signal:AbortSignal){
  guard();signal.throwIfAborted();
  if(this.choosing||this.registered)throw new MailError('已配置或正在配置 Google 登录。请重新打开邮局。',409);
  this.choosing=true;
  try{
   if(!await this.vault.available())throw new MailError('请先在主机启用邮件凭据库。',503);
   const path=await this.choose(signal);
   guard();signal.throwIfAborted();
   let config;
   try{config=client.parse(downloaded.parse(JSON.parse(await readSmall(path,32768))).installed);}
   catch{throw new MailError('请选择 Google Cloud 下载的云舱桌面应用客户端 JSON。');}
   const id=randomUUID();
   guard();signal.throwIfAborted();
   await this.vault.put(id,{password:JSON.stringify({kind:'google-desktop-v1',client:config})});
   try{
    guard();signal.throwIfAborted();
    await writeFile(this.file,id,{flag:'wx',mode:0o600});
   }catch(error){await this.vault.remove(id).catch(()=>{});throw error;}
  }catch(e){
   if(e instanceof MailError)throw e;
   throw new MailError('未能完成 Google 登录配置，请检查主机凭据库。',503);
  }finally{this.choosing=false;}
 }
 async load(){
  try{
   const id=z.string().uuid().parse(await readSmall(this.file,36,true));
   const entry=await this.vault.get(id);
   const {client}=saved.parse(JSON.parse(entry.password??''));
   return {googleClientId:client.client_id,googleClientSecret:client.client_secret};
  }catch{throw new MailError('无法读取已配置的 Google 登录，请检查主机凭据库。',503);}
 }
}
