import * as z from 'zod';
import type {CodexAccountView} from '../shared/codex-account';
import {computerStorageKey} from './computer-scope';
import {quotaResetDate,quotaWindowCaption,quotaWindowDuration} from './formatting';

export type QuotaAccountView=Pick<CodexAccountView,'limits'|'accountKey'|'observedAt'|'usageError'|'resetCredits'|'canUseResetCredits'>&{
  account:{type:string}|null;
};
const quotaRow=z.object({label:z.string(),caption:z.string().optional(),usedPercent:z.number(),resetsAt:z.string().nullable().transform(quotaResetDate)});
const snapshotSchema=z.object({
  accountKey:z.string().nullable(),
  observedAt:z.iso.datetime(),
  rows:z.array(quotaRow),
});
type QuotaSnapshot=z.infer<typeof snapshotSchema>;
export const mobileQuotaStorageKey=()=>computerStorageKey('cloustra:android-quota:v1');

export function summarizeQuota(view:QuotaAccountView):QuotaSnapshot {
  const rows:QuotaSnapshot['rows']=[];
  for(const limit of view.limits){
    const name=limit.id==='codex'?undefined:limit.name;
    const prefix=name?name+' · ':'';
    for(const window of limit.windows){
      const period=quotaWindowDuration(window.durationMins);
      const caption=limit.windows.length>1?prefix+quotaWindowCaption(window.durationMins):name;
      rows.push({label:prefix+period,caption,usedPercent:window.usedPercent,resetsAt:quotaResetDate(window.resetsAt)});
    }
    if(limit.individualLimit){
      const label=prefix+'单项额度';
      rows.push({label,caption:label,usedPercent:100-limit.individualLimit.remainingPercent,resetsAt:quotaResetDate(limit.individualLimit.resetsAt)});
    }
  }
  return {accountKey:view.accountKey,observedAt:view.observedAt,rows};
}

export function readQuotaSnapshot(key:string):QuotaSnapshot|null {
  try{
    const stored=localStorage.getItem(key);
    if(!stored)return null;
    return snapshotSchema.parse(JSON.parse(stored));
  }catch{return null;}
}

export function storeQuotaSnapshot(key:string,value:QuotaSnapshot|null):void {
  try{
    if(value)localStorage.setItem(key,JSON.stringify(value));
    else localStorage.removeItem(key);
  }catch{/* The active workspace still holds the last result in memory. */}
}
