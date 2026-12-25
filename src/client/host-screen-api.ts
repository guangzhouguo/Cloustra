import type {HostScreenStatus,HostScreenChallenge,HostScreenEnvelope} from '../shared/host-screen';
import {captureAccessCheck,getAccessSignal,getToken,requirePairing} from './api';
import {computerUrl} from './computer-scope';
/** Security control deliberately uses authenticated HTTPS, including when business
 * direct mode is selected. Never put login material into the mutation journal. */
export async function hostScreenRequest<T>(action:'status'|'challenge'|'unlock'|'lock'|'wake'|'permissions'|'remember'|'forget'|'quick-unlock',body?:unknown,signal?:AbortSignal):Promise<T>{
 const active=AbortSignal.any([getAccessSignal(),AbortSignal.timeout(20000),...(signal?[signal]:[])]),check=captureAccessCheck(active);check();
 let response:Response;
 try{response=await fetch(computerUrl('/api/host-screen/'+action),{method:action==='status'?'GET':'POST',headers:{'Content-Type':'application/json','X-Butler-Token':getToken()},...(action==='status'?{}:{body:JSON.stringify(body??{})}),cache:'no-store',credentials:'same-origin',redirect:'error',signal:active});}
 catch{throw Error('主机操作结果尚未确认，请刷新状态。不会自动重试解锁。');}
 check();if(response.status===401){requirePairing();throw Error('连接授权已失效，请重新配对。');}
 const value=await response.json();check();if(!response.ok)throw Error(typeof value?.error==='string'?value.error:'主机操作未完成。');return value as T;
}
export async function encryptHostPassword(challenge:HostScreenChallenge,password:string,label='主机登录密码'):Promise<HostScreenEnvelope>{
 if(!globalThis.crypto?.subtle)throw Error('请通过云舱 HTTPS 地址使用解锁功能。');
 const bytes=new TextEncoder().encode(password);
 try{
  if(!bytes.length||bytes.length>128||/[\u0000-\u001f\u007f]/u.test(password))throw Error(`请输入 128 字节以内的${label}。`);
  const der=Uint8Array.from(atob(challenge.publicKey.replace(/-----(?:BEGIN|END) PUBLIC KEY-----|\s/g,'')),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('spki',der,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'RSA-OAEP'},key,bytes));
  return {challengeId:challenge.id,ciphertext:btoa(String.fromCharCode(...ciphertext))};
 }finally{bytes.fill(0);}
}
export const readHostScreen=(signal?:AbortSignal)=>hostScreenRequest<HostScreenStatus>('status',undefined,signal);
