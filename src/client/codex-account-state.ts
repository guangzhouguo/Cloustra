import type {CodexResetCredit} from '../shared/codex-account';
import {computerStorageKey} from './computer-scope';
import {ApiResponseError} from './api-response-error';
import type {QuotaAccountView} from './codex-quota';

export interface ResetCreditConfirmation {accountKey:string;credit:CodexResetCredit}
export interface ResetCreditEligibility {online:boolean;loading:boolean;stale:boolean;now:number}
type AttemptStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export interface ResetCreditAttempt {key:string;requestId:string}
export interface PendingResetCreditAttempt extends ResetCreditAttempt {accountKey:string;creditId:string;cardTitle:string}
const fallback=new Map<string,string>();
const pendingFallback=new Map<string,PendingResetCreditAttempt>();
function sessionStore():AttemptStorage|undefined {try{return typeof window==='undefined'?undefined:window.sessionStorage;}catch{return undefined;}}

export function usableResetCredit(data:QuotaAccountView|null,credit:CodexResetCredit,flags:ResetCreditEligibility):boolean {
 return !!data?.account && !!data.accountKey && data.canUseResetCredits && (data.resetCredits?.availableCount??0)>0 && flags.online && !flags.loading && !flags.stale && credit.resetType==='codexRateLimits' && credit.status==='available' && (!credit.expiresAt || Number.isFinite(Date.parse(credit.expiresAt)) && Date.parse(credit.expiresAt)>flags.now);
}
export function confirmedResetCreditBody(data:QuotaAccountView|null,confirmation:ResetCreditConfirmation,requestId:string,flags:ResetCreditEligibility):{requestId:string;accountKey:string;creditId:string;confirmed:true}|null {
 const credit=data?.resetCredits?.credits?.find(item=>item.id===confirmation.credit.id);
 if(!requestId || data?.accountKey!==confirmation.accountKey || !credit || !usableResetCredit(data,credit,flags))return null;
 return {requestId,accountKey:confirmation.accountKey,creditId:credit.id,confirmed:true};
}
export function resetCreditResponseCurrent(data:QuotaAccountView|null,accountKey:string,requestGeneration:number,currentGeneration:number):boolean {
 return data?.accountKey===accountKey && requestGeneration===currentGeneration;
}
/** Keep a receipt across closing the panel or a reload. A transport timeout may
 * already have consumed the card, so an explicit retry must reuse this ID. */
// The desktop shell serves multiple computers from one origin. The web app
// already scopes storage by computer URL and must share receipts with Settings.
function creditKey(accountKey:string,creditId:string,device?:string) {
 return computerStorageKey(`codex-reset-credit:${JSON.stringify(device?[accountKey,creditId,device]:[accountKey,creditId])}`);
}
export function resetCreditAttempt(accountKey:string,creditId:string,storage:AttemptStorage|undefined=sessionStore(),randomId:()=>string=()=>crypto.randomUUID(),device?:string):ResetCreditAttempt {
 const key=creditKey(accountKey,creditId,device);
 let requestId=fallback.get(key);
 try {requestId=storage?.getItem(key)??requestId;}catch{/* Restricted storage retains the in-memory receipt. */}
 if(!requestId){requestId=randomId();try{storage?.setItem(key,requestId);}catch{/* Keep the in-memory receipt. */}}
 fallback.set(key,requestId);
 return {key,requestId};
}
export function forgetResetCreditAttempt(attempt:ResetCreditAttempt,storage:AttemptStorage|undefined=sessionStore()):void {
 fallback.delete(attempt.key);try{storage?.removeItem(attempt.key);}catch{/* Storage can be unavailable. */}
}
const pendingKey=(accountKey:string,device?:string)=>computerStorageKey(`codex-reset-pending:${device?JSON.stringify([accountKey,device]):accountKey}`);
export function rememberPendingResetCreditAttempt(attempt:PendingResetCreditAttempt,storage:AttemptStorage|undefined=sessionStore(),device?:string):PendingResetCreditAttempt {
 const key=pendingKey(attempt.accountKey,device);pendingFallback.set(key,attempt);
 try{storage?.setItem(key,JSON.stringify(attempt));}catch{/* Keep the receipt in memory. */}
 return attempt;
}
export function readPendingResetCreditAttempt(accountKey:string,storage:AttemptStorage|undefined=sessionStore(),device?:string):PendingResetCreditAttempt|null {
 const key=pendingKey(accountKey,device);let value=pendingFallback.get(key)??null;
 try{
  const stored=storage?.getItem(key);
  if(stored){
   const parsed:unknown=JSON.parse(stored);
   if(parsed&&typeof parsed==='object'){
    const item=parsed as Record<string,unknown>;
    if(item.accountKey===accountKey&&typeof item.creditId==='string'&&item.creditId&&typeof item.requestId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.requestId)&&typeof item.cardTitle==='string'&&item.key===creditKey(accountKey,item.creditId,device))value=item as unknown as PendingResetCreditAttempt;
   }
  }
 }catch{/* Storage can be unavailable; retain a known receipt in memory. */}
 if(value)pendingFallback.set(key,value);
 return value;
}
export function forgetPendingResetCreditAttempt(attempt:PendingResetCreditAttempt,storage:AttemptStorage|undefined=sessionStore(),device?:string):void {
 const key=pendingKey(attempt.accountKey,device);
 // A late completed response must not erase another outstanding operation.
 if(readPendingResetCreditAttempt(attempt.accountKey,storage,device)?.requestId!==attempt.requestId)return;
 pendingFallback.delete(key);try{storage?.removeItem(key);}catch{/* Storage can be unavailable. */}
}
/** A known submitted operation is checked by its original ID even if the card
 * has since disappeared. This never authorizes a new card selection. */
export function retryResetCreditBody(data:QuotaAccountView|null,attempt:PendingResetCreditAttempt,flags:ResetCreditEligibility):{requestId:string;accountKey:string;creditId:string;confirmed:true}|null {
 if(!data?.account||data.accountKey!==attempt.accountKey||!flags.online||flags.loading||flags.stale)return null;
 return {requestId:attempt.requestId,accountKey:attempt.accountKey,creditId:attempt.creditId,confirmed:true};
}
/** Only the server's authoritative preflight code proves that neither a
 * durable nor native operation exists. An HTTP status alone proves nothing. */
export function clearUnsubmittedResetCreditAttempt(attempt:PendingResetCreditAttempt,error:unknown,storage:AttemptStorage|undefined=sessionStore(),device?:string):boolean {
 if(!(error instanceof ApiResponseError)||error.code!=='CODEX_RESET_NOT_SUBMITTED')return false;
 forgetResetCreditAttempt(attempt,storage);forgetPendingResetCreditAttempt(attempt,storage,device);return true;
}
