import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import type {Duplex} from 'node:stream';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

type WindowsSshClient = NodeJS.EventEmitter & {
 connect(options:Record<string,unknown>):void;
 exec(command:string,ready:(error:Error|undefined,stream:Duplex&{stderr:NodeJS.ReadableStream})=>void):void;
 end():void;
};
function sshClient():WindowsSshClient {
 const moduleDir=fileURLToPath(new URL('.',import.meta.url));
 const root=resolve(moduleDir,existsSync(resolve(moduleDir,'../../../native/windows/package.json'))?'../../..':'../../../..');
 const {Client}=createRequire(join(root,'native/windows/package.json'))('ssh2');
 return new Client();
}
import {z} from 'zod';
import {privatePath,secureDirectory,windowsScript} from '../../shared/private-files.mjs';
import {credentialRecord,type CredentialRecord,type CredentialNative,type SshResult} from '../../shared/credential-vault.js';
import {windowsCredentialApi} from './windows-api.js';

export function knownWindowsHost(text:string,host:string,port:number,key:Buffer):boolean{
 const name=port===22?host:`[${host}]:${port}`;
 if(text.split(/\r?\n/).some(line=>{const fields=line.trim().split(/\s+/);return fields[0]==='@revoked'&&fields[3]===key.toString('base64');}))return false;
 return text.split(/\r?\n/).some(line=>{
  const [names,,encoded]=line.trim().split(/\s+/);if(!names||names.startsWith('#')||names.startsWith('@')||!encoded)return false;
  const matches=names.split(',').some(value=>{
   if(value===name)return true;
   const parts=value.split('|');if(parts.length!==4||parts[1]!=='1')return false;
   const expected=Buffer.from(parts[3],'base64'),actual=createHmac('sha1',Buffer.from(parts[2],'base64')).update(name).digest();
   return expected.length===actual.length&&timingSafeEqual(expected,actual);
  });
  const expected=Buffer.from(encoded,'base64');return matches&&expected.length===key.length&&timingSafeEqual(expected,key);
 });
}
/** DPAPI CurrentUser protects secrets at rest; only public summaries leave this class. */
export class WindowsCredentialVault implements CredentialNative{
 readonly storage='windows-dpapi' as const;
 private file:string;
 constructor(dataDir:string){secureDirectory(dataDir);this.file=join(dataDir,'windows-credentials.dpapi');}
 private crypt(action:'Protect'|'Unprotect',bytes:Buffer):Buffer{
  return Buffer.from(windowsScript('Add-Type -AssemblyName System.Security;$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());$entropy=[Text.Encoding]::UTF8.GetBytes("Cloustra.credentials.v1");[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+action+'($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)))',{input:bytes.toString('base64')}),'base64');
 }
 private read():CredentialRecord[]{
  if(!existsSync(this.file))return [];
  if(!privatePath(this.file))throw Error('Windows 凭据文件访问权限无效。');
  const encrypted=readFileSync(this.file);if(encrypted.length>256*1024)throw Error('Windows 凭据文件过大。');
  const clear=this.crypt('Unprotect',encrypted);try{return z.array(credentialRecord).max(100).parse(JSON.parse(clear.toString('utf8')));}finally{clear.fill(0);}
 }
 private save(records:CredentialRecord[]){
  const clear=Buffer.from(JSON.stringify(z.array(credentialRecord).max(100).parse(records)));let cipher:Buffer;
  try{cipher=this.crypt('Protect',clear);}finally{clear.fill(0);}
  const temporary=this.file+'.'+randomUUID()+'.tmp';writeFileSync(temporary,cipher,{flag:'wx',mode:0o600,flush:true});renameSync(temporary,this.file);
 }
 async list(){return this.read().map(({password,...record})=>record);}
 async put(record:CredentialRecord){const saved=credentialRecord.parse(record);this.save([...this.read().filter(item=>item.id!==saved.id),saved]);}
 async remove(id:string){this.save(this.read().filter(record=>record.id!==id));}
 async setEnabled(id:string,enabled:boolean){this.save(this.read().map(record=>record.id===id?{...record,agentEnabled:enabled}:record));}
 async api(id:string,operation:'github-issues'|'deepseek-models'){
  const record=this.read().find(item=>item.id===id);if(!record)throw Error('凭据不存在。');
  return windowsCredentialApi(record,operation);
 }
 async ssh(id:string,command:string):Promise<SshResult>{
  const record=this.read().find(item=>item.id===id&&item.agentEnabled);if(!record||record.kind!=='ssh')throw Error('此凭据未允许 Agent 使用 SSH。');
  return windowsCredentialSsh(record,command,'host');
 }
}

/** Shared SSH transport. It reads only the public host-key list. */
export async function windowsCredentialSsh(record:CredentialRecord,command:string,source:'personal'|'host'='personal'):Promise<SshResult>{
 if(process.platform!=='win32'||record.kind!=='ssh'||!record.agentEnabled||!command||command.length>8192||command.includes('\0'))
  throw Error('此凭据未允许当前 SSH 操作。');
 const known=readFileSync(join(homedir(),'.ssh/known_hosts'),'utf8');
 if(Buffer.byteLength(known)>1024*1024)throw Error('SSH 主机记录过大。');
 return new Promise((resolve,reject)=>{
  const client=sshClient();
  // Keep the existing host-vault limits. Personal SSH uses the OpenSSH
  // timeout and a single output budget covering both streams.
  const personal=source==='personal',limit=personal?65536:262144;
  const output=()=>({data:Buffer.alloc(limit),size:0});
  const stdout=output(),stderr=output();
  let sent=false,done=false;
  const finish=(exitCode:number|null=null,truncated=false)=>{
   if(done)return;
   done=true;
   clearTimeout(timer);
   try{
    client.end();
    if(!sent){reject(Error('SSH 连接未通过验证，请先在本机核对目标主机密钥。'));return;}
    // Decode only complete streams. A multibyte password may span chunks.
    const uncertain=truncated||exitCode===null;
    const redact=(out:typeof stdout)=>out.data.toString('utf8',0,out.size).replaceAll(record.password,'[密码已隐藏]');
    resolve({ok:exitCode===0&&!uncertain,exitCode,truncated,uncertain,stdout:uncertain?'':redact(stdout),
     stderr:uncertain?'SSH 操作未确认，请核对已知主机和执行结果。':redact(stderr)});
   }catch{reject(Error('SSH 操作未确认。'));}
   finally{stdout.data.fill(0);stderr.data.fill(0);}
  };
  const append=(out:typeof stdout,chunk:Buffer)=>{
   if(done)return;
   const used=personal?stdout.size+stderr.size:out.size;
   if(used+chunk.length>limit){finish(null,true);return;}
   out.size+=chunk.copy(out.data,out.size);
  };
  const timer=setTimeout(()=>finish(),personal?20000:25000);
  client.on('error',()=>finish());client.once('close',()=>finish());
  client.once('ready',()=>{
   if(done)return;
   sent=true;
   try{
    client.exec(command,(error,stream)=>{
     if(error){finish();return;}
     stream.on('error',()=>finish());stream.stderr.on('error',()=>finish());
     stream.on('data',(chunk:Buffer)=>append(stdout,chunk));
     stream.stderr.on('data',(chunk:Buffer)=>append(stderr,chunk));
     stream.once('close',(code:number)=>finish(Number.isInteger(code)?code:null));
    });
   }catch{finish();}
  });
  try{
   client.connect({host:record.host,port:record.port,username:record.account,password:record.password,
    authHandler:['password'],readyTimeout:10000,hostVerifier:(key:Buffer)=>knownWindowsHost(known,record.host,record.port,key)});
  }catch{finish();}
 });
}
