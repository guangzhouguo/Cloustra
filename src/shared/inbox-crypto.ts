import {brainCanonical,brainContentSchema,brainMessageSchema,brainPublicJwk,type BrainContent} from './brain-messages.js';
import {brainKeyId,symmetric} from './brain-message-crypto.js';
import {inboxKey,inboxPost,type InboxItem,type InboxKey,type InboxPost,type InboxRoster,type InboxWrap} from './account-inbox.js';

const utf8=new TextEncoder();
export function encodeBytes(buf:ArrayBuffer|Uint8Array){
 const data=buf instanceof ArrayBuffer?new Uint8Array(buf):buf;
 let s='';
 for(let i=0;i<data.length;i+=8192)s+=String.fromCharCode(...data.subarray(i,i+8192));
 return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
export function decodeBytes(s:string){return Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));}
const random=(n:number)=>crypto.getRandomValues(new Uint8Array(n));
const context=(kind:string,value:unknown)=>utf8.encode('cloustra-account-inbox-v2/'+kind+'\0'+brainCanonical(value));
const pair=()=>crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
async function asPublic(key:CryptoKey){
 const {kty,crv,x,y}=await crypto.subtle.exportKey('jwk',key);
 return brainPublicJwk.parse({kty,crv,x,y});
}
export async function newIdentity(accountId:string){
 const p=await pair(),jwk=await asPublic(p.publicKey);
 return {publicKey:inboxKey.parse({accountId,jwk,keyId:await brainKeyId(jwk)}),privateKey:p.privateKey};
}
type Header=Pick<BrainContent,'id'|'authorId'|'threadId'>&{roster:string};
function header(item:InboxItem):Header{
 const {id,authorId,threadId}=item.message;
 return {id,authorId,threadId,roster:item.roster};
}
async function seal(raw:Uint8Array<ArrayBuffer>,to:InboxKey,h:Header):Promise<InboxWrap>{
 if(await brainKeyId(to.jwk)!==to.keyId)throw Error('账号密钥指纹不匹配。');
 const p=await pair(),iv=random(12),salt=random(32);
 const fields={recipientId:to.accountId,keyId:to.keyId,ephemeral:await asPublic(p.publicKey),iv:encodeBytes(iv),salt:encodeBytes(salt)};
 const aad=context('wrap',{...h,...fields}),key=await symmetric(p.privateKey,to.jwk,salt,aad);
 return {...fields,sealed:encodeBytes(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,raw))};
}
async function unseal(item:InboxItem,privateKey:CryptoKey){
 const {sealed,...fields}=item.wrap;
 const aad=context('wrap',{...header(item),...fields});
 const key=await symmetric(privateKey,fields.ephemeral,decodeBytes(fields.salt),aad);
 return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:decodeBytes(fields.iv),additionalData:aad},key,decodeBytes(sealed)));
}
export async function encryptPost(message:BrainContent,roster:InboxRoster):Promise<InboxPost>{
 const {id,authorId,threadId,text}=brainContentSchema.parse(message);
 if(threadId!==roster.threadId||!roster.keys.some(k=>k.accountId===authorId))throw Error('账号与收件名单不匹配。');
 const h={id,authorId,threadId,roster:roster.roster},raw=random(32),iv=random(12);
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
 const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:context('body',h)},key,utf8.encode(text));
 const wraps=await Promise.all(roster.keys.map(k=>seal(raw,k,h)));
 return inboxPost.parse({id,roster:h.roster,iv:encodeBytes(iv),ciphertext:encodeBytes(ciphertext),wraps});
}
export async function decryptPost(item:InboxItem,privateKey:CryptoKey){
 const key=await crypto.subtle.importKey('raw',await unseal(item,privateKey),'AES-GCM',false,['decrypt']);
 const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:decodeBytes(item.iv),additionalData:context('body',header(item))},key,decodeBytes(item.ciphertext));
 const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 brainMessageSchema.parse({...item.message,text});
 return {...item.message,text};
}
// Never export an account key. Only re-encrypt the single message key for the
// current account, or for an existing recipient of our own outgoing message.
export async function wrapDevice(item:InboxItem,privateKey:CryptoKey,key:InboxKey){
 if(item.wrap.recipientId!==key.accountId&&item.message.authorId!==item.wrap.recipientId)throw Error('无权同步其他账号的消息。');
 return seal(await unseal(item,privateKey),key,header(item));
}
export async function wrapFor(item:InboxItem,privateKey:CryptoKey,key:InboxKey){
 if(item.message.authorId!==item.wrap.recipientId)throw Error('只有发件人能补发。');
 return seal(await unseal(item,privateKey),key,header(item));
}
