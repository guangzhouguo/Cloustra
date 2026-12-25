import {createHash,randomBytes,randomUUID} from 'node:crypto';
import type {BrowserLabOwner} from './types.js';

export const LAB_ORIGIN='https://124.222.223.85:8449';
export const LAB_COOKIE='__Host-butler-browser-lab';
type Grant={owner:BrowserLabOwner;expiresAt:number;sessionId?:string};
export type BrowserLabSessions={
 issue(owner:BrowserLabOwner):{ticket:string;expiresAt:string};
 claim(ticket:string):{cookie:string;sessionId:string};
 authorize(cookieHeader:string|undefined,origin:string|undefined):BrowserLabOwner;
 closeInvalid():void;close():void;onInvalidation(listener:()=>void):()=>void;
};
type Options={now?:()=>number;assertOwner:(owner:BrowserLabOwner)=>void;origin?:string};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const denied=()=>Object.assign(Error('请从已配对的云舱重新打开此试验。'),{status:401});
export function createBrowserLabSessions({now=Date.now,assertOwner,origin=LAB_ORIGIN}:Options):BrowserLabSessions{
 const tickets=new Map<string,Grant>(),sessions=new Map<string,Grant>(),listeners=new Set<()=>void>();let closed=false;
 function live(grant:Grant){if(closed||now()>=grant.expiresAt)throw denied();try{assertOwner(grant.owner);}catch{throw denied();}}
 function notify(){for(const listener of listeners)listener();}
 function closeInvalid(){for(const map of [tickets,sessions])for(const [key,grant] of map){try{live(grant);}catch{map.delete(key);}}notify();}
 return {
  issue(owner){if(closed)throw denied();assertOwner(owner);closeInvalid();if(tickets.size>=256)throw Object.assign(Error('试验启动请求过多'),{status:429});const ticket=randomBytes(32).toString('base64url'),expiresAt=now()+60_000;tickets.set(hash(ticket),{owner:structuredClone(owner),expiresAt});return {ticket,expiresAt:new Date(expiresAt).toISOString()};},
  claim(ticket){
   if(typeof ticket!=='string'||!/^[-\w]{43}$/.test(ticket))throw denied();const key=hash(ticket),grant=tickets.get(key);tickets.delete(key);if(!grant)throw denied();live(grant);
   if(sessions.size>=256)throw Object.assign(Error('试验连接过多'),{status:429});
   const token=randomBytes(32).toString('base64url'),sessionId=randomUUID();sessions.set(hash(token),{owner:grant.owner,expiresAt:now()+12*60*60*1000,sessionId});
   return {sessionId,cookie:`${LAB_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200`};
  },
  authorize(cookieHeader,requestOrigin){
   if(requestOrigin!==undefined&&requestOrigin!==origin)throw Object.assign(Error('试验来源不匹配'),{status:403});
   const matches=(cookieHeader??'').split(';').map(value=>value.trim()).filter(value=>value.startsWith(`${LAB_COOKIE}=`));
   if(matches.length!==1)throw denied();const token=matches[0].slice(LAB_COOKIE.length+1);if(!/^[-\w]{43}$/.test(token))throw denied();const grant=sessions.get(hash(token));if(!grant)throw denied();live(grant);return structuredClone(grant.owner);
  },
  closeInvalid,
  close(){closed=true;tickets.clear();sessions.clear();notify();listeners.clear();},
  onInvalidation(listener){listeners.add(listener);return()=>listeners.delete(listener);},
 };
}
