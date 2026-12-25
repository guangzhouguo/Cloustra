import type {ServerRpc} from './connection.js';
import type {CodexAccountView} from '../../shared/codex-account.js';
import {codexAccountLimit} from '../codex-account.js';
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const text=(v:unknown)=>typeof v==='string'&&v.length<=512?v:null;
/** Read-only account projection for this app-server connection, never the desktop relay. */
export async function readServerAccount(rpc:ServerRpc):Promise<CodexAccountView>{
 const raw=object(await rpc.request('account/read',{refreshToken:false})),account=object(raw.account);
 const view:CodexAccountView={account:typeof account.type==='string'?{type:account.type,email:text(account.email),planType:text(account.planType)}:null,accountKey:null,limits:[],resetCredits:null,canUseResetCredits:false,ordinaryUsageAllowed:null,usageError:null,observedAt:new Date().toISOString()};
 if(!view.account)return view;
 try{
  const usage=object(await rpc.request('account/rateLimits/read'));
  // Reject an explicit identity mismatch; never return authentication tokens.
  if(account.id&&usage.accountId&&account.id!==usage.accountId)throw Error('Account changed');
  const entries=Object.entries(object(usage.rateLimitsByLimitId));
  view.limits=entries.length?entries.map(([id,value])=>codexAccountLimit(value,id)):usage.rateLimits?[codexAccountLimit(usage.rateLimits,text(object(usage.rateLimits).limitId)??'codex')]:[];
  view.ordinaryUsageAllowed=typeof usage.ordinaryUsageAllowed==='boolean'?usage.ordinaryUsageAllowed:null;
 }catch{view.usageError='当前 Server 暂未返回额度，请稍后刷新。';}
 return view;
}
