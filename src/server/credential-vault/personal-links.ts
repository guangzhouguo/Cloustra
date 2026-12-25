import {createHash,generateKeyPairSync,privateDecrypt,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {privatePath} from '../../shared/private-files.mjs';
import {credentialMetadata,credentialRecord,credentialSummary,type CredentialSummary} from '../../shared/credential-vault.js';
import {personalReference,type PersonalReference} from '../../shared/credential-control.js';

export const linkBody=z.object({reference:personalReference,metadata:credentialMetadata}).strict();
const stored=z.object({reference:personalReference,record:credentialSummary,boxHash:z.string().length(64)}).strict();
type Link=z.infer<typeof stored>;
const matches=(a:PersonalReference,b:PersonalReference)=>a.id===b.id&&a.revision===b.revision;
export const personalEnvelope=z.object({challengeId:z.string().uuid(),ciphertext:z.string().regex(/^[A-Za-z0-9+/]{342}==$/)}).strict();
export class PersonalLinkError extends Error{}
const invalid=()=>new PersonalLinkError('个人密码串记录已变更，请重新核对并授权。');

// Access only the verified keeper's existing store, in read-only mode. No
// passphrase or decryption key for the personal keyring reaches this process.
export function fingerprints(dataDir:string,binding:string,refs:PersonalReference[]){
 if(!refs.length)return [];
 const [accountId,brainId]=z.tuple([z.string().uuid(),z.string().uuid()]).parse(JSON.parse(binding));
 const root=join(dataDir,'web-passwords'),dir=join(root,accountId),path=join(dir,brainId+'.sqlite');
 for(const f of [root,dir,path]){
  const stat=lstatSync(f);
  if(!privatePath(f,stat)||(f===path?(!stat.isFile()||stat.nlink!==1):!stat.isDirectory()))throw invalid();
 }
 const db=new DatabaseSync(path,{readOnly:true});
 try{
  const stmt=db.prepare('SELECT site,box FROM records WHERE id=? AND revision=? LIMIT 2');
  return refs.map(({id,revision})=>{
   const rows=stmt.all(id,revision);
   return rows.length===1?createHash('sha256').update(JSON.stringify([rows[0].site,rows[0].box])).digest('hex'):null;
  });
 }finally{db.close();}
}

// Only metadata of explicitly linked entries is persisted. Preference is
// sticky so removing the last link never silently re-enables native discovery.
export class PersonalLinks{
 constructor(private db:DatabaseSync,private root:string,private revoke:(id:string)=>void){}
 get adopted(){return !!this.db.prepare("SELECT 1 FROM objects WHERE kind='policy' AND id='personal-links'").get();}
 private rows(){
  return this.db.prepare("SELECT id,data FROM objects WHERE kind='personal'").all().map(row=>{
   const link=stored.parse(JSON.parse(String(row.data)));
   if(link.record.id!==row.id)throw invalid();
   return link;
  });
 }
 private valid(binding:string,links:Link[]){
  let hashes:(string|null)[];
  try{hashes=fingerprints(this.root,binding,links.map(l=>l.reference));}
  catch{
   for(const link of links)this.revoke(link.record.id);
   throw new PersonalLinkError('个人密码串暂不可用。请重新连接主机并核对记录。');
  }
  return links.filter((link,i)=>{
   if(link.boxHash===hashes[i])return true;
   this.revoke(link.record.id);
   return false;
  });
 }
 list(binding:string){return this.valid(binding,this.rows()).map(link=>link.record);}
 find(binding:string,id:string){
  const row=this.db.prepare("SELECT data FROM objects WHERE kind='personal' AND id=?").get(id);
  if(!row)return undefined;
  const link=stored.parse(JSON.parse(String(row.data)));
  if(link.record.id!==id||!this.valid(binding,[link]).length)throw invalid();
  return link;
 }
 link(binding:string,input:unknown,now:number){
  const {reference,metadata}=linkBody.parse(input);
  if(metadata.id||metadata.projectIds||!metadata.agentEnabled||metadata.delegationOnly!==undefined)throw invalid();
  const boxHash=fingerprints(this.root,binding,[reference])[0];
  if(!boxHash)throw invalid();
  const active=this.valid(binding,this.rows());
  const previous=active.find(l=>matches(l.reference,reference));
  if(previous){
   this.check(previous,{reference,metadata});
   return previous.record.id;
  }
  if(active.length>=40)throw invalid();
  const id=randomUUID();
  const record=credentialSummary.parse({...metadata,id,delegationOnly:true,updatedAt:new Date(now).toISOString()});
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const remove=this.db.prepare("DELETE FROM objects WHERE kind='personal' AND id=?");
   for(const row of this.rows())if(!active.some(a=>a.record.id===row.record.id))remove.run(row.record.id);
   this.db.prepare("INSERT INTO objects VALUES('personal',?,?)").run(id,JSON.stringify({reference,boxHash,record}));
   this.db.exec("INSERT OR IGNORE INTO objects VALUES('policy','personal-links','true'); COMMIT");
  }catch(e){this.db.exec('ROLLBACK');throw e;}
  return id;
 }
 check(link:Link,input:z.infer<typeof linkBody>){
  const {id,delegationOnly,updatedAt,...metadata}=link.record;
  if(!matches(link.reference,input.reference)||JSON.stringify(metadata)!==JSON.stringify(input.metadata))throw invalid();
 }
 remove(id:string){
  if(!this.db.prepare("DELETE FROM objects WHERE kind='personal' AND id=?").run(id).changes)throw invalid();
 }
}

// The sealed one-use grant lives only in RAM and is never part of a request
// object returned to a client. Decrypt only after the execution gate is won.
function createGrant(device:string,expiresAt:number){
 const pair=generateKeyPairSync('rsa',{modulusLength:2048});
 return {device,expiresAt,id:randomUUID(),privateKey:pair.privateKey,
  publicKey:pair.publicKey.export({type:'spki',format:'pem'}).toString(),ciphertext:''};
}
export class PersonalGrants{
 private values=new Map<string,ReturnType<typeof createGrant>>();
 private timers=new Map<string,ReturnType<typeof setTimeout>>();
 clear(){for(const id of this.values.keys())this.drop(id);}
 drop(id:string){clearTimeout(this.timers.get(id));this.timers.delete(id);this.values.delete(id);}
 issue(requestId:string,device:string,now:number){
  this.drop(requestId);
  const grant=createGrant(device,now+60000);
  this.values.set(requestId,grant);
  const timer=setTimeout(()=>this.drop(requestId),60000);timer.unref();this.timers.set(requestId,timer);
  return {id:grant.id,expiresAt:grant.expiresAt,publicKey:grant.publicKey};
 }
 approve(requestId:string,device:string,now:number,input:unknown){
  const grant=this.values.get(requestId),envelope=personalEnvelope.parse(input);
  if(!grant||grant.device!==device||grant.expiresAt<=now||grant.id!==envelope.challengeId||grant.ciphertext)throw invalid();
  grant.ciphertext=envelope.ciphertext;
  return grant.expiresAt;
 }
 consume(requestId:string,record:CredentialSummary,now:number){
  const grant=this.values.get(requestId);this.drop(requestId);
  if(!grant?.ciphertext||grant.expiresAt<=now)throw invalid();
  const bytes=privateDecrypt({key:grant.privateKey,oaepHash:'sha256'},Buffer.from(grant.ciphertext,'base64'));
  try{return credentialRecord.parse({...record,password:new TextDecoder('utf-8',{fatal:true}).decode(bytes)});}
  finally{bytes.fill(0);}
 }
}
