import type {WebmailBody,WebmailProvider,WebmailRow} from '../shared/webmail';
export type {WebmailBody,WebmailProvider,WebmailRow} from '../shared/webmail';
/** Available only to an authenticated top-level desktop workbench. No arbitrary URL or send command. */
export interface WebmailAccount {
  id:string; provider:WebmailProvider; address:string;
  state:'login'|'syncing'|'list'|'message'|'offline'|'unknown'|'error'; note:string; updatedAt:number;
  rows:WebmailRow[]; total?:number; collecting?:boolean; hasMore?:boolean; message?:WebmailBody; next:boolean; previous:boolean; folder:string;
}
export interface WebmailState {accounts:WebmailAccount[]}
export type WebmailRequest =
  | {action:'list'}
  | {action:'connect';provider:WebmailProvider}
  | {action:'resume'|'show'|'refresh'|'older'|'next'|'previous'|'inbox'|'compose'|'remove';id:string}
  | {action:'open';id:string;key:string};
export interface WebmailBridge {
  request(input:WebmailRequest):Promise<WebmailState>;
  subscribe(onChange:(reset?:boolean)=>void):()=>void;
}
declare global {interface Window {cloustraWebmail?:WebmailBridge}}
