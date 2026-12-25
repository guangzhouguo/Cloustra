import {execFile} from 'node:child_process';
import {createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID} from 'node:crypto';
import {constants,existsSync} from 'node:fs';
import {lstat,mkdir,open,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {privatePath,secureDirectory,windowsScript} from '../shared/private-files.mjs';
import {connectionLabel,modelAssignment,modelServiceInput,modelReminder} from '../shared/model-service.js';
import {LinuxSecretError,LinuxSecretStore} from './credential-vault/linux-secret.js';

export class ModelOperationError extends Error {
 constructor(message:string,readonly status=409){super(message);}
}
const inaccessible=(error?:unknown)=>new ModelOperationError(error instanceof LinuxSecretError
 ?error.message+'模型配置保持不变。'
 :'无法读取本机模型配置或访问系统密钥库。请确认密钥库已解锁且原配置可读，再重试。未改写原文件。',503);
export const savedConnection=modelServiceInput.extend({
 id:z.string().uuid(),name:connectionLabel,disabled:z.boolean().optional(),monthlyReminder:modelReminder,connectionRevision:z.string().min(1).max(100),
 apiKey:z.string().min(1).max(8192).regex(/^[^\s\u0000-\u001f\u007f]+$/u).nullable(),
});
export type SavedConnection=z.infer<typeof savedConnection>;
const legacyProfile=savedConnection.omit({id:true,name:true,monthlyReminder:true,disabled:true}).extend({version:z.literal(1)});
const collectionSchema=z.object({
 activeId:z.string().uuid(),
 connections:z.array(savedConnection).min(1).max(40),
 assignments:z.array(modelAssignment).max(1000),
}).strict().refine(({connections,activeId,assignments})=>{
 const ids=new Set(connections.map(c=>c.id));
 return ids.size===connections.length&&ids.has(activeId)&&assignments.every(a=>ids.has(a.connectionId))
  &&new Set(assignments.map(a=>a.scope+':'+a.targetId)).size===assignments.length;
});
export type ModelCollection=z.infer<typeof collectionSchema>;
const envelope=z.object({
 version:z.literal(2),keyId:z.string().min(1).max(4096),iv:z.string().length(16),
 tag:z.string().length(24),ciphertext:z.string().min(1),
}).strict();

export interface ModelKeyStore {
 create(value:string):Promise<string>;
 read(id:string):Promise<string|null>;
 remove(id:string):Promise<void>;
}

/** Separate Keychain service, with the signed helper handling only fixed-size
 * model keys in this mode. Neither secrets nor errors pass through argv. */
export function macModelKeys(executable?:string):ModelKeyStore {
 const installed=fileURLToPath(new URL('../native/ButlerMailVault',import.meta.url));
 const helper=executable??(existsSync(installed)?installed:fileURLToPath(new URL('../../dist/server/native/ButlerMailVault',import.meta.url)));
 const invoke=(action:'get'|'put'|'remove',id:string,key?:string):Promise<string>=>new Promise((resolve,reject)=>{
  if(!z.string().uuid().safeParse(id).success)return reject(inaccessible());
  const input=Buffer.from(JSON.stringify({id,...(key?{secret:{key}}:{})}));
  const child=execFile(helper,['model-'+action],{timeout:10000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}},(error,stdout)=>{
   input.fill(0);
   try{
    if(error)throw error;
    const result=JSON.parse(stdout);
    if(action==='get'&&typeof result.secret?.key==='string')return resolve(result.secret.key);
    if(action!=='get'&&result.ok===true)return resolve(id);
   }catch{/* Discard helper output. */}
   reject(inaccessible());
  });
  child.stdin?.on('error',()=>{});
  child.stdin?.end(input,()=>input.fill(0));
 });
 return {
  create:value=>invoke('put',randomUUID(),value),
  read:id=>invoke('get',id),
  remove:async id=>{await invoke('remove',id);},
 };
}

export function systemKeys(dataDir:string):ModelKeyStore {
 if(process.platform==='darwin')return macModelKeys();
 if(process.platform==='win32'){
  // DPAPI returns a wrapped key. No separate plaintext key file is needed.
  const crypt=(action:'Protect'|'Unprotect',input:string)=>windowsScript('Add-Type -AssemblyName System.Security;$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());$entropy=[Text.Encoding]::UTF8.GetBytes("Cloustra.model-vault.v2");[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::'+action+'($bytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)))',{input});
  return {create:async value=>crypt('Protect',value),read:async id=>crypt('Unprotect',id),remove:async()=>{}};
 }
 if(process.platform==='linux'){
  const store=new LinuxSecretStore(dataDir,'model');
  return {
   create:async value=>{const id=randomUUID();await store.write(id,value);return id;},
   read:id=>store.read(id),remove:id=>store.remove(id),
  };
 }
 const fail=async()=>{throw inaccessible();};
 return {create:fail,read:fail,remove:fail};
}

const digest=(key:Buffer)=>createHash('sha256').update(key).digest('hex');
export const modelFile=(dataDir:string,keeper?:string)=>join(dataDir,keeper?'model-service.brain-'+digest(Buffer.from(keeper))+'.json':'model-service.json');
const context=(keyId:string,keeper?:string)=>Buffer.from(keeper?JSON.stringify(['Cloustra.model-service.brain.v2',keeper,keyId]):'Cloustra.model-service.v2:'+keyId);
export function initialCollection(connection:Omit<SavedConnection,'id'|'name'>):ModelCollection {
 const id=randomUUID();
 return {activeId:id,connections:[{id,name:'个人模型',...connection}],assignments:[]};
}

/** Shared authenticated envelopes. Neither a failed read nor a locked system
 * keyring may create a replacement key. Each service supplies a separate AAD. */
// Windows inherits the parent ACL on creation. Do not silently change
// permissions on an existing, shared directory.
export async function ensureSettingsDirectory(dir:string){
 if(process.platform!=='win32'){await mkdir(dir,{recursive:true,mode:0o700});return;}
 if(!existsSync(dir))secureDirectory(dir);
 if(!privatePath(dir))throw inaccessible();
}

class ProtectedSettings<T> {
 private keyId?:string;
 private keyHash?:string;
 private revision?:string;
 constructor(
  private dataDir:string,
  private path:string,
  private schema:{parse(value:unknown):T},
  private aad:(keyId:string)=>Buffer,
  private keys:ModelKeyStore=systemKeys(dataDir),
  private legacy?:(value:unknown)=>T,
 ){}
 storage(){
  if(!this.keyId)return 'legacy-file' as const;
  return process.platform==='darwin'?'keychain' as const:process.platform==='win32'?'dpapi' as const:'secret-service' as const;
 }
 private async key(id:string){
  const encoded=await this.keys.read(id);
  const key=Buffer.from(encoded??'','base64');
  if(key.length!==32||key.toString('base64')!==encoded||this.keyHash&&this.keyHash!==digest(key)){key.fill(0);throw inaccessible();}
  return key;
 }
 private async readFile(){
  const entry=await lstat(this.path).catch(error=>{
   if(error.code==='ENOENT')return null;
   throw inaccessible();
  });
  if(!entry)return null;
  if(!entry.isFile()||entry.nlink!==1||!privatePath(this.path,entry))throw inaccessible();
  if(process.platform==='win32'&&!privatePath(this.dataDir))throw inaccessible();
  const file=await open(this.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(()=>{throw inaccessible();});
  try{
   const info=await file.stat();
   if(!info.isFile()||info.nlink!==1||info.dev!==entry.dev||info.ino!==entry.ino||info.size>4*1024*1024||!privatePath(this.path,info))throw inaccessible();
   return await file.readFile();
  }catch{throw inaccessible();}
  finally{await file.close();}
 }
 // For an owner edit, compare the loaded ciphertext again after any long
 // keychain/authorization waits. Never recreate a removed or replaced file.
 async assertUnchanged(){
  const current=await this.readFile();
  if(!current||digest(current)!==this.revision)throw new ModelOperationError('模型配置已更改。');
 }
 async read():Promise<T|null>{
  const bytes=await this.readFile();
  if(!bytes)return null;
  try{
   const saved=JSON.parse(bytes.toString('utf8'));
   if(this.legacy&&saved?.version===1)return this.legacy(saved);
   const data=envelope.parse(saved);
   const key=await this.key(data.keyId);
   let clear:Buffer|undefined;
   try{
    const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(data.iv,'base64'));
    decipher.setAAD(this.aad(data.keyId));
    decipher.setAuthTag(Buffer.from(data.tag,'base64'));
    clear=Buffer.concat([decipher.update(data.ciphertext,'base64'),decipher.final()]);
    const collection=this.schema.parse(JSON.parse(clear.toString('utf8')));
    this.keyId=data.keyId;
    this.keyHash=digest(key);
    this.revision=digest(bytes);
    return collection;
   }finally{key.fill(0);clear?.fill(0);}
  }catch(error){throw error instanceof ModelOperationError?error:inaccessible(error);}
 }
 async write(collection:T,beforeCommit?:()=>Promise<void>){
  const clear=Buffer.from(JSON.stringify(this.schema.parse(collection)));
  let newId:string|undefined,key:Buffer|undefined,temporary:string|undefined;
  try{
   if(process.platform==='win32'&&!privatePath(this.dataDir))throw inaccessible();
   if(!this.keyId){
    key=randomBytes(32);
    newId=await this.keys.create(key.toString('base64'));
    const check=await this.key(newId);
    try{if(!check.equals(key))throw inaccessible();}finally{check.fill(0);}
   }else key=await this.key(this.keyId);
   const keyId=this.keyId??newId!;
   const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
   cipher.setAAD(this.aad(keyId));
   const ciphertext=Buffer.concat([cipher.update(clear),cipher.final()]).toString('base64');
   const data=envelope.parse({version:2,keyId,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext});
   const bytes=Buffer.from(JSON.stringify(data));
   const path=join(this.dataDir,'.service-settings-'+randomUUID()+'.tmp');
   const file=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
   temporary=path;
   try{
    if(process.platform==='win32'&&!privatePath(path))throw inaccessible();
    await file.writeFile(bytes);
    await file.sync();
   }finally{await file.close();}
   await beforeCommit?.();
   if(process.platform==='win32'&&(!privatePath(this.dataDir)||!privatePath(path)))throw inaccessible();
   await rename(path,this.path);
   this.keyId=keyId;
   this.keyHash=digest(key);
   this.revision=digest(bytes);
   newId=temporary=undefined;
  }catch(error){throw error instanceof ModelOperationError?error:inaccessible(error);}
  finally{
   key?.fill(0);clear.fill(0);
   if(temporary)await unlink(temporary).catch(()=>{});
   if(newId)await this.keys.remove(newId).catch(()=>{});
  }
 }
}

// Keep the original v1 migration, v2 filename and authenticated data unchanged.
export class ModelStorage extends ProtectedSettings<ModelCollection> {
 constructor(dataDir:string,keys?:ModelKeyStore,keeper?:string){
  super(dataDir,modelFile(dataDir,keeper),collectionSchema,id=>context(id,keeper),keys,keeper?undefined:value=>{
   const {baseUrl,model,apiKey,connectionRevision}=legacyProfile.parse(value);
   return initialCollection({baseUrl,model,apiKey,connectionRevision});
  });
 }
}

export const travelFile=(dataDir:string,keeper:string)=>join(dataDir,'travel-services.brain-'+digest(Buffer.from(keeper))+'.json');
export function travelStorage<T>(dataDir:string,keeper:string,schema:{parse(value:unknown):T},keys?:ModelKeyStore){
 if(!keeper)throw inaccessible();
 return new ProtectedSettings(dataDir,travelFile(dataDir,keeper),schema,
  id=>Buffer.from(JSON.stringify(['Cloustra.travel-services.brain.v2',keeper,id])),keys);
}
