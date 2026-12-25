import {agentTarget,openPersonalKeyring,type PersonalItem} from '../shared/personal-keyring';
import type {PasswordBinding,WebPasswordStatus} from '../shared/web-passwords';
import type {ControlRequest,DelegationRequest} from '../shared/credential-control';
import {keyringConnection} from './web-passwords/connection';

import {captureAccessCheck,getAccessSignal,getToken,requirePairing} from './api';
import {computerUrl,computerStorageKey} from './computer-scope';
import {challengeMessage,type ControlAction,type ControlCatalog,type ControlChallenge} from '../shared/credential-control';
import type {CredentialMetadata,CredentialSummary} from '../shared/credential-vault';
import {encryptHostPassword} from './host-screen-api';
const encoder=new TextEncoder();
const base64=(v:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(v instanceof Uint8Array?v:new Uint8Array(v))));
const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const pem=(s:string)=>bytes(s.replace(/-----(?:BEGIN|END) PUBLIC KEY-----|\s/g,''));
const hex=(v:ArrayBuffer)=>[...new Uint8Array(v)].map(n=>n.toString(16).padStart(2,'0')).join('');
interface Terminal {version:1;deviceId:string;hostId:string;hostPublicKey:string;publicKey:string;salt:string;iv:string;encryptedKey:string}
const storageKey=()=>computerStorageKey('credential-terminal-v1');
export function readCredentialTerminal():Terminal|null{const value=localStorage.getItem(storageKey());if(!value)return null;const t=JSON.parse(value) as Terminal;if(t.version!==1||!t.deviceId||!t.hostPublicKey)throw Error('终端登记数据无效，请在主机撤销后重新登记。');return t;}
export async function controlRequest<T>(path='',body?:unknown):Promise<T>{
 const signal=AbortSignal.any([getAccessSignal(),AbortSignal.timeout(30000)]),check=captureAccessCheck(signal);check();
 let response;try{response=await fetch(computerUrl('/api/credentials/control'+path),{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json','X-Butler-Token':getToken()},...(body===undefined?{}:{body:JSON.stringify(body)}),credentials:'same-origin',redirect:'error',cache:'no-store',signal});}catch{throw Error('凭据操作结果未确认，请刷新；不会自动重试。');}
 check();if(response.status===401){requirePairing();throw Error('连接授权已失效。');}const value=await response.json();check();if(!response.ok)throw Error(value?.error??'凭据控制暂不可用。');return value as T;
}
export async function assertCredentialKeeper(binding:{accountId:string;brainId:string},digest:string|undefined):Promise<void>{
 const expected=hex(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify([binding.accountId,binding.brainId]))));
 if(digest!==expected)throw Error('当前凭据库与这台主机的账号不匹配。请切换到原账号的主机后重试。');
}
export async function controlCatalog(){
 const terminal=readCredentialTerminal();
 const value=await controlRequest<ControlCatalog>(terminal?'?deviceId='+encodeURIComponent(terminal.deviceId):'');
 if(value.version!==1||value.keeperVerified!==true||!value.keeperDigest)throw Error('当前连接未确认主机身份。请更新云舱并连接本账号的主机，再管理 SSH 和工具密钥。');
 if(terminal&&(value.hostId!==terminal.hostId||value.hostPublicKey!==terminal.hostPublicKey))throw Error('主机身份发生变化，请在主机核对终端登记。');
 return value;
}
async function wrappingKey(passphrase:string,salt:Uint8Array){
 const input=encoder.encode(passphrase);try{const key=await crypto.subtle.importKey('raw',input,'PBKDF2',false,['deriveKey']);return await crypto.subtle.deriveKey({name:'PBKDF2',salt:new Uint8Array(salt),iterations:600000,hash:'SHA-256'},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}finally{input.fill(0);}
}
export async function enrollCredentialTerminal(name:string,passphrase:string,catalog:ControlCatalog,role:'manager'|'executor'='manager'){
 if(catalog.keeperVerified!==true)throw Error('请先连接本账号的主机。');
 if(passphrase.length<12||passphrase.length>128)throw Error('请设置 12–128 字符的本终端管理口令。');
 const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const publicBytes=await crypto.subtle.exportKey('spki',pair.publicKey),encoded=base64(publicBytes),publicKey='-----BEGIN PUBLIC KEY-----\n'+encoded.match(/.{1,64}/g)!.join('\n')+'\n-----END PUBLIC KEY-----\n';
 const salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12)),key=await wrappingKey(passphrase,salt),privateBytes=new Uint8Array(await crypto.subtle.exportKey('pkcs8',pair.privateKey));
 try{
  const encryptedKey=base64(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,privateBytes));
  const device=await controlRequest<{id:string}>('/enroll',{name,publicKey,role});
  const terminal:Terminal={version:1,deviceId:device.id,hostId:catalog.hostId,hostPublicKey:catalog.hostPublicKey,publicKey,salt:base64(salt),iv:base64(iv),encryptedKey};
  localStorage.setItem(storageKey(),JSON.stringify(terminal));
 }finally{privateBytes.fill(0);}
}
export async function unlockCredentialTerminal(passphrase:string){
 const t=readCredentialTerminal();if(!t)throw Error('请先登记本终端。');let raw:Uint8Array|undefined;
 try{const key=await wrappingKey(passphrase,bytes(t.salt));raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(t.iv)},key,bytes(t.encryptedKey)));return await crypto.subtle.importKey('pkcs8',new Uint8Array(raw),{name:'ECDSA',namedCurve:'P-256'},false,['sign']);}catch{throw Error('终端管理口令不正确或登记数据已损坏。');}finally{raw?.fill(0);}
}
async function verifyHost(value:unknown,signature:string){const t=readCredentialTerminal();if(!t)throw Error('请先登记本终端。');const key=await crypto.subtle.importKey('spki',pem(t.hostPublicKey),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,bytes(signature),encoder.encode(JSON.stringify(value))))throw Error('主机签名不匹配，请停止操作并在主机核对登记。');}
export async function credentialMutate<T>(action:ControlAction,body:unknown,key:CryptoKey,beforeSend?:()=>Promise<void>):Promise<T>{
 const t=readCredentialTerminal();if(!t)throw Error('请先登记本终端。');const digest=hex(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(body))));
 const challenge=await controlRequest<ControlChallenge>('/challenge',{deviceId:t.deviceId,action,digest});
 if(challenge.hostId!==t.hostId||challenge.deviceId!==t.deviceId||challenge.action!==action||challenge.digest!==digest||challenge.expiresAt<=Date.now()||challenge.expiresAt>Date.now()+70000)throw Error('主机授权挑战不匹配或已过期。');
 await verifyHost(JSON.parse(challengeMessage(challenge)),challenge.signature);
 const signature=base64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encoder.encode(challengeMessage(challenge))));
 if(beforeSend)await beforeSend();
 if(readCredentialTerminal()?.deviceId!==t.deviceId)throw Error('管理终端已变化，请重新核对。');
 return controlRequest<T>('/mutate',{action,body,proof:{challenge,signature}});
}
export async function provisionCredential(metadata:CredentialMetadata,secret:string,key:CryptoKey,binding?:{accountId:string;brainId:string}){
 // The personal keyring also provisions directly, without opening the
 // management panel. Refuse a legacy host before encrypting anything for it.
 const catalog=await controlCatalog();
 if(binding)await assertCredentialKeeper(binding,catalog.keeperDigest);
 if(catalog.device?.status!=='trusted'||catalog.device.role!=='manager')throw Error('请先在主机批准本终端的管理权限。');
 const challenge=await credentialMutate<{id:string;publicKey:string;expiresAt:number;hostId:string;signature:string}>('provision-challenge',metadata,key),t=readCredentialTerminal()!;
 if(challenge.hostId!==t.hostId||challenge.expiresAt<=Date.now()||challenge.expiresAt>Date.now()+70000)throw Error('凭据保存目标不匹配。');
 await verifyHost({hostId:challenge.hostId,id:challenge.id,expiresAt:challenge.expiresAt,publicKey:challenge.publicKey},challenge.signature);
 const envelope=await encryptHostPassword(challenge,secret,'凭据');return credentialMutate<{saved:true;id:string}>('provision-save',envelope,key);
}

async function personalManager(binding:PasswordBinding){
 const catalog=await controlCatalog();
 await assertCredentialKeeper(binding,catalog.keeperDigest);
 if(catalog.personalDelegation!==true)throw Error('请先更新主机，再使用个人密码串授权。');
 if(catalog.device?.status!=='trusted'||catalog.device.role!=='manager'||catalog.paused)
  throw Error('请先在主机核对管理终端及代用状态。');
 return catalog;
}

function linkMetadata(item:PersonalItem){
 const metadata=agentTarget(item);
 if(!metadata)throw Error('此条目不支持代用。');
 return {reference:{id:item.id,revision:item.revision},metadata};
}
export async function linkPersonalCredential(item:PersonalItem,key:CryptoKey,binding:PasswordBinding,beforeSend:()=>Promise<void>){
 await personalManager(binding);
 return credentialMutate<{saved:true;id:string}>('personal-link',linkMetadata(item),key,beforeSend);
}

// Only a trusted manager can release a single, signed operation. The password
// store and the credential broker must resolve to the same owner and brain.
export async function approvePersonalCredential(r:ControlRequest,shown:CredentialSummary,phrase:string,key:CryptoKey,check:()=>void){
 const owner=await keyringConnection();
 const catalog=await personalManager(owner.binding);
 check();
 if(!r.personal||r.status!=='pending'||!catalog.requests.some(v=>v.id===r.id&&v.status==='pending'))
  throw Error('请求已变化，请刷新后重试。');
 const status=await owner.send({action:'status'}) as WebPasswordStatus;
 check();
 if(!status.check)throw Error('请先在个人密码串核对记录。');
 const vault=await openPersonalKeyring(owner.binding,status,phrase,async op=>{
  check();if(op.action!=='status'&&op.action!=='list')throw Error('本次审批只允许核对记录。');
  const response=await owner.send(op);check();return response;
 }).catch(()=>{throw Error('个人密码串解锁失败，请核对口令。');});
 const item=await vault.describe(r.personal);
 if(!item)throw Error('密码串记录已变更，请重新授权。');
 const {credentialId,projectId,sessionId,operation}=r;
 const request:DelegationRequest={credentialId,projectId,sessionId,operation};
 const body={requestId:r.id,request,...linkMetadata(item)};
 const target=body.metadata;
 if(shown.id!==credentialId||shown.name!==target.name||r.credentialName!==target.name||
    (target.kind==='ssh'?shown.kind!=='ssh'||shown.host!==target.host||shown.port!==target.port||shown.account!==target.account:
     shown.kind!=='api'||shown.provider!==target.provider||shown.resource!==target.resource))throw Error('代用目标与密码串不一致，请刷新后核对。');
 const digest=hex(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(body))));
 await owner.verify();check();
 const consent=await credentialMutate<{id:string;publicKey:string;expiresAt:number;hostId:string;deviceId:string;requestId:string;digest:string;signature:string}>('personal-challenge',body,key);
 const t=readCredentialTerminal();
 if(!t||consent.hostId!==t.hostId||consent.deviceId!==t.deviceId||consent.requestId!==r.id||consent.digest!==digest||
   consent.expiresAt<=Date.now()||consent.expiresAt>Date.now()+70000)throw Error('主机或审批目标已变化。');
 const {hostId,requestId,deviceId,id,expiresAt,publicKey}=consent;
 await verifyHost({hostId,requestId,deviceId,digest,id,expiresAt,publicKey},consent.signature);
 const envelope=await encryptHostPassword(consent,await vault.reveal(item),'凭据');
 await owner.verify();check();
 return credentialMutate('decide',{requestId:r.id,decision:'once',envelope},key,async()=>{await owner.verify();check();});
}
