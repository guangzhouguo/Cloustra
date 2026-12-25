import {newIdentity,encodeBytes,decodeBytes} from '../../shared/inbox-crypto';
import {brainKeyId} from '../../shared/brain-message-crypto';
import {inboxKey,type InboxKey,type InboxItem} from '../../shared/account-inbox';

type Identity={publicKey:InboxKey;locked:ArrayBuffer;iv:Uint8Array<ArrayBuffer>;device:CryptoKey};
type Checkpoint={cursor:number;events:number[];gaps:string[]};
const alg={name:'ECDH',namedCurve:'P-256'};
const utf8=new TextEncoder();
const random=(n:number)=>crypto.getRandomValues(new Uint8Array(n));
const aad=(id:string)=>utf8.encode('cloustra-inbox-key/'+id);
function result<T>(r:IDBRequest<T>){return new Promise<T>((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
function committed(tx:IDBTransaction){return new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??Error('本机保存失败。'));});}
async function protect(publicKey:InboxKey,privateKey:CryptoKey){
 const device=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['wrapKey','unwrapKey']);
 const iv=random(12),locked=await crypto.subtle.wrapKey('jwk',privateKey,device,{name:'AES-GCM',iv,additionalData:aad(publicKey.accountId)});
 return {publicKey,device,iv,locked};
}
function unlock(id:Identity,canTransfer=false){
 return crypto.subtle.unwrapKey('jwk',id.locked,id.device,{name:'AES-GCM',iv:id.iv,additionalData:aad(id.publicKey.accountId)},alg,canTransfer,['deriveBits']);
}
async function transferKey(password:string,salt:Uint8Array<ArrayBuffer>){
 if(password.length<12)throw Error('请使用至少 12 个字符的独立备份口令。');
 const key=await crypto.subtle.importKey('raw',utf8.encode(password),'PBKDF2',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},key,{name:'AES-GCM',length:256},false,['wrapKey','unwrapKey']);
}

/** A browser keeps only its non-exportable device key and wrapped account identity. */
export class InboxVault{
 private db:Promise<IDBDatabase>;
 constructor(readonly account:string){
  this.db=new Promise((resolve,reject)=>{
   const open=indexedDB.open('cloustra-account-inbox-v2-'+account,1);
   open.onupgradeneeded=()=>{open.result.createObjectStore('settings');open.result.createObjectStore('mail');};
   open.onsuccess=()=>{open.result.onversionchange=()=>open.result.close();resolve(open.result);};
   open.onerror=()=>reject(open.error);
  });
 }
 close(){void this.db.then(db=>db.close(),()=>{});}
 async get<T>(name:string):Promise<T|undefined>{
  return result((await this.db).transaction('settings').objectStore('settings').get(name));
 }
 async put(name:string,value:unknown){
  const tx=(await this.db).transaction('settings','readwrite');
  const s=tx.objectStore('settings');if(value===undefined)s.delete(name);else s.put(value,name);
  await committed(tx);
 }
 private namespace='';
 useDevice(id:string){this.namespace=id?'device:'+id+':':'';}
 private threadKey(thread:string){return this.namespace+thread;}
 async hasPrimary(keyId:string){
  return (await this.get<Identity>('key'))?.publicKey.keyId===keyId;
 }
 async identity(registered:string|null,device=false){
  const slot=device?'endpoint':'key';
  let id=await this.get<Identity>(slot);
  if(!id&&!registered){
   const next=await newIdentity(this.account),protectedKey=await protect(next.publicKey,next.privateKey);
   const tx=(await this.db).transaction('settings','readwrite'),store=tx.objectStore('settings');
   const check=store.get(slot);
   // IndexedDB can reject a CryptoKey synchronously, even when WebCrypto works.
   // Preserve that cause across the transaction abort and never register an unsaved identity.
   let writeError:unknown;
   check.onsuccess=()=>{
    if(check.result)return;
    try{store.add(protectedKey,slot);}
    catch(error){writeError=error;tx.abort();}
   };
   try{await committed(tx);}
   catch(error){
    const cause=writeError??error;
    if(cause instanceof DOMException&&cause.name==='DataCloneError'){
     throw Error('当前浏览器无法安全保存收信密钥，已暂停发送。请使用支持安全存储的浏览器，或在已授权设备上打开消息。');
    }
    throw cause;
   }
   id=await this.get<Identity>(slot);
  }
  if(!id||registered&&registered!==id.publicKey.keyId)throw Error('此账号已有加密收件箱，请在「消息与设备」中导入可信设备的收信备份。');
  return {publicKey:id.publicKey,privateKey:await unlock(id)};
 }
 async backup(password:string){
  const id=await this.get<Identity>('key');if(!id)throw Error('本机没有此账号的收信密钥。');
  const salt=random(16),iv=random(12),key=await transferKey(password,salt);
  const data=await crypto.subtle.wrapKey('jwk',await unlock(id,true),key,{name:'AES-GCM',iv,additionalData:aad(this.account)});
  return JSON.stringify({version:2,key:id.publicKey,salt:encodeBytes(salt),iv:encodeBytes(iv),data:encodeBytes(data)});
 }
 async restore(raw:string,password:string,expected:string){
  if(raw.length>8192)throw Error('收信备份格式错误。');
  const obj=JSON.parse(raw),publicKey=inboxKey.parse(obj.key);
  if(obj.version!==2||publicKey.accountId!==this.account||publicKey.keyId!==expected||await brainKeyId(publicKey.jwk)!==expected)
   throw Error('这个备份与当前账号不匹配。');
  const key=await transferKey(password,decodeBytes(obj.salt));
  const privateKey=await crypto.subtle.unwrapKey('jwk',decodeBytes(obj.data),key,{name:'AES-GCM',iv:decodeBytes(obj.iv),additionalData:aad(this.account)},alg,true,['deriveBits']);
  if(await brainKeyId(await crypto.subtle.exportKey('jwk',privateKey))!==expected)throw Error('收信密钥不匹配。');
  await this.put('key',await protect(publicKey,privateKey));
 }
 async checkpoint(){return await this.get<Checkpoint>(this.namespace+'sync')??{cursor:0,events:[],gaps:[]};}
 async save(rows:InboxItem[],next:Checkpoint){
  const tx=(await this.db).transaction(['mail','settings'],'readwrite'),store=tx.objectStore('settings');
  const name=this.namespace+'sync',check=store.get(name);
  check.onsuccess=()=>{
   const old=check.result as Checkpoint|undefined;
   if(old&&old.cursor>next.cursor)return;
   for(const row of rows)tx.objectStore('mail').put(row,[this.threadKey(row.message.threadId),row.message.seq]);
   store.put(next,name);
  };
  await committed(tx);
 }
 async saveArchive(rows:InboxItem[]){
  const tx=(await this.db).transaction('mail','readwrite');
  for(const row of rows)tx.objectStore('mail').put(row,[this.threadKey(row.message.threadId),row.message.seq]);
  await committed(tx);
 }
 async page(thread:string,joined:number,before:number){
  const store=(await this.db).transaction('mail').objectStore('mail'),rows:InboxItem[]=[];
  if(joined>=before)return rows;
  const cursor=store.openCursor(IDBKeyRange.bound([this.threadKey(thread),joined],[this.threadKey(thread),before],false,true),'prev');
  return new Promise<InboxItem[]>((resolve,reject)=>{
   cursor.onerror=()=>reject(cursor.error);
   cursor.onsuccess=()=>{const c=cursor.result;if(!c||rows.length===51){resolve(rows);return;}rows.push(c.value);c.continue();};
  });
 }
}
