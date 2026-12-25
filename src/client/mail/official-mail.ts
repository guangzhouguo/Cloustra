import {isPairedRoomAccess} from '../computer-scope';
import type {WebmailProvider} from '../webmail-bridge';

type MailAction='inbox'|'compose';
type MailResult='opened'|'unsupported'|'blocked';
declare global {
 interface Window {
  cloustraOfficialMail?:{
   prepare:(provider:WebmailProvider,address:string)=>Promise<void>;
   open:(provider:WebmailProvider,address:string,action:MailAction)=>Promise<boolean>;
  };
 }
}

// Preparing the provider is optional. Never delay rendering saved messages.
export function prepareOfficialMail(provider:WebmailProvider,address:string):void{
 if(typeof window==='undefined'||isPairedRoomAccess()||!address)return;
 void window.cloustraOfficialMail?.prepare(provider,address).catch(()=>{});
}

// A denied or uncertain native action is not an instruction to open another
// window. Only a client with no native bridge should use the host web reader.
export async function openOfficialMail(provider:WebmailProvider,address:string,action:MailAction='inbox'):Promise<MailResult>{
 if(isPairedRoomAccess()||!address)return 'blocked';
 if(typeof window==='undefined'||!window.cloustraOfficialMail)return 'unsupported';
 try{return await window.cloustraOfficialMail.open(provider,address,action)===true?'opened':'blocked';}
 catch{return 'blocked';}
}
