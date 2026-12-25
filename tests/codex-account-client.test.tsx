import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexAccountPanel,CodexAccountSettings} from '../src/client/CodexAccountSettings';
import {confirmedResetCreditBody,resetCreditAttempt,forgetResetCreditAttempt,resetCreditResponseCurrent,rememberPendingResetCreditAttempt,readPendingResetCreditAttempt,forgetPendingResetCreditAttempt,retryResetCreditBody,clearUnsubmittedResetCreditAttempt} from '../src/client/codex-account-state';
import {ApiResponseError,ApiTransportError} from '../src/client/api';
import type {CodexAccountView,CodexResetCredit} from '../src/shared/codex-account';

const card:CodexResetCredit={id:'card-1',title:'额度重置卡',description:'重置 Codex 使用额度',resetType:'codexRateLimits',status:'available',grantedAt:'2026-10-01T00:00:00Z',expiresAt:'2027-01-01T00:00:00Z'};
const account:CodexAccountView={account:{type:'chatgpt',email:'user@example.com',planType:'pro'},accountKey:'account-1',limits:[],resetCredits:{availableCount:2,credits:[card]},canUseResetCredits:true,ordinaryUsageAllowed:true,usageError:null,observedAt:'2026-10-13T10:00:00Z'};
const now=Date.parse('2026-10-13T10:00:00Z');
const props={data:account,online:true,loading:false,stale:false,error:'',notice:'',pending:false,confirmation:null,onChoose:()=>{},onCancel:()=>{},onConfirm:()=>{},onRefresh:()=>{},now};

it('provides an accessible account settings entry without a request on render',()=>{
 const html=renderToStaticMarkup(<CodexAccountSettings active online/>);
 expect(html).toContain('账户与额度');expect(html).toContain('aria-haspopup="dialog"');
});
it('shows missing usage as unknown rather than an empty quota',()=>{
 const html=renderToStaticMarkup(<CodexAccountPanel {...props}/>);
 expect(html).toContain('user@example.com');expect(html).toContain('额度数据未提供');expect(html).not.toContain('剩余 0%');
});
it('renders the actual seven-day window, legitimate zero remainder and credit units',()=>{
 const data={...account,limits:[{id:'codex',name:'Codex',windows:[{usedPercent:23,remainingPercent:77,durationMins:10080,resetsAt:'2026-10-20T10:00:00Z'},{usedPercent:100,remainingPercent:0,durationMins:300,resetsAt:null}],credits:{hasCredits:true,unlimited:false,balance:'12.5'},individualLimit:null,blocked:false}]};
 const html=renderToStaticMarkup(<CodexAccountPanel {...props} data={data}/>);
 expect(html).toContain('7 天');expect(html).toContain('剩余 77%');expect(html).toContain('剩余 0%');expect(html).toContain('12.5 credits');expect(html).not.toMatch(/[¥$]/);
});
it('keeps credits compact on a phone while preserving the exact balance',()=>{
 const data={...account,limits:[{id:'codex',name:'Codex',windows:[],credits:{hasCredits:true,unlimited:false,balance:'62168.0233500000'},individualLimit:null,blocked:false}]};
 const html=renderToStaticMarkup(<CodexAccountPanel {...props} data={data}/>);
 expect(html).toContain('62,168.0234 credits');expect(html).toContain('title="62168.0233500000 credits"');
});
it('explains cards whose count is known but details are unavailable',()=>{
 const html=renderToStaticMarkup(<CodexAccountPanel {...props} data={{...account,resetCredits:{availableCount:2,credits:null}}}/>);
 expect(html).toContain('2 张');expect(html).toContain('未提供卡片明细');expect(html).not.toContain('使用此卡');
});
it('disables expired, unavailable and unsupported cards',()=>{
 for(const changed of [{expiresAt:'2026-10-01T00:00:00Z'},{status:'redeemed'},{resetType:'unknown'}]){
  const html=renderToStaticMarkup(<CodexAccountPanel {...props} data={{...account,resetCredits:{availableCount:1,credits:[{...card,...changed}]}}}/>);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>使用此卡/);
 }
 for(const flags of [{online:false},{loading:true},{stale:true},{data:{...account,accountKey:null}},{data:{...account,canUseResetCredits:false}},{data:{...account,resetCredits:{availableCount:0,credits:[card]}}}]){
  const html=renderToStaticMarkup(<CodexAccountPanel {...props} {...flags}/>);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>使用此卡/);
 }
});
it('names the selected card and its irreversible consumption in the second step',()=>{
 const html=renderToStaticMarkup(<CodexAccountPanel {...props} confirmation={{accountKey:'account-1',credit:card}}/>);
 expect(html).toContain('确认使用「额度重置卡」');expect(html).toContain('消耗 1 张');expect(html).toContain('确认使用并重置');
 expect(html).toContain('https://chatgpt.com/codex/settings/usage');
});
it('rejects old-account confirmation and any card that became unusable',()=>{
 expect(confirmedResetCreditBody(account,{accountKey:'account-1',credit:card},'request-1',{online:true,loading:false,stale:false,now})).toEqual({requestId:'request-1',accountKey:'account-1',creditId:'card-1',confirmed:true});
 expect(confirmedResetCreditBody({...account,accountKey:'account-2'},{accountKey:'account-1',credit:card},'request-1',{online:true,loading:false,stale:false,now})).toBeNull();
 expect(confirmedResetCreditBody({...account,resetCredits:{availableCount:0,credits:[{...card,status:'redeemed'}]}},{accountKey:'account-1',credit:card},'request-1',{online:true,loading:false,stale:false,now})).toBeNull();
});
it('reuses one request id for explicit unknown-result retries and isolates accounts',()=>{
 const values=new Map<string,string>();const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
 const first=resetCreditAttempt('account-1','card-1',storage,()=> 'id-1');
 expect(resetCreditAttempt('account-1','card-1',storage,()=> 'id-2').requestId).toBe('id-1');
 expect(resetCreditAttempt('account-2','card-1',storage,()=> 'id-3').requestId).toBe('id-3');
 forgetResetCreditAttempt(first,storage);
 expect(resetCreditAttempt('account-1','card-1',storage,()=> 'id-4').requestId).toBe('id-4');
});
it('does not show a late reset result under a different account or reopened dialog',()=>{
 expect(resetCreditResponseCurrent(account,'account-1',4,4)).toBe(true);
 expect(resetCreditResponseCurrent({...account,accountKey:'account-2'},'account-1',4,4)).toBe(false);
 expect(resetCreditResponseCurrent(account,'account-1',4,6)).toBe(false);
 expect(resetCreditResponseCurrent(null,'account-1',4,4)).toBe(false);
});
it('retains a recovered request id when browser storage later becomes unavailable',()=>{
 const storage={getItem:()=> 'recovered-id',setItem:()=>{},removeItem:()=>{}};
 expect(resetCreditAttempt('storage-account','card',storage,()=> 'new-id').requestId).toBe('recovered-id');
 const unavailable={getItem:()=>{throw new Error('blocked');},setItem:()=>{throw new Error('blocked');},removeItem:()=>{}};
 expect(resetCreditAttempt('storage-account','card',unavailable,()=> 'new-id').requestId).toBe('recovered-id');
});
it('keeps an ambiguous request available for explicit result checks after its card disappears',()=>{
 const values=new Map<string,string>();const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
 const requestId='11111111-1111-4111-8111-111111111111';
 const attempt=resetCreditAttempt('retry-account','card-1',storage,()=>requestId);
 rememberPendingResetCreditAttempt({...attempt,accountKey:'retry-account',creditId:'card-1',cardTitle:'额度重置卡'},storage);
 const restored=readPendingResetCreditAttempt('retry-account',storage)!;
 const refreshed={...account,accountKey:'retry-account',canUseResetCredits:false,resetCredits:{availableCount:0,credits:[]}};
 expect(retryResetCreditBody(refreshed,restored,{online:true,loading:false,stale:false,now})).toEqual({requestId,accountKey:'retry-account',creditId:'card-1',confirmed:true});
 const html=renderToStaticMarkup(<CodexAccountPanel {...props} data={refreshed} outstanding={restored} onRetry={()=>{}}/>);
 expect(html).toContain('核对本次重置');expect(html).not.toMatch(/<button[^>]*disabled[^>]*>核对本次重置/);expect(html).not.toContain('使用此卡');
 forgetPendingResetCreditAttempt(restored,storage);forgetResetCreditAttempt(attempt,storage);
 expect(readPendingResetCreditAttempt('retry-account',storage)).toBeNull();
});
it('disables an outstanding request check for a changed, offline or unverified account',()=>{
 const outstanding={key:'existing',requestId:'11111111-1111-4111-8111-111111111111',accountKey:'account-1',creditId:'card-1',cardTitle:'额度重置卡'};
 for(const flags of [{data:{...account,accountKey:'account-2'}},{online:false},{loading:true},{stale:true}]){
  const current={...props,...flags};
  expect(retryResetCreditBody(current.data,outstanding,{online:current.online,loading:current.loading,stale:current.stale,now})).toBeNull();
  const html=renderToStaticMarkup(<CodexAccountPanel {...current} outstanding={outstanding} onRetry={()=>{}}/>);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>核对本次重置/);
 }
});
it('releases another card only after authoritative proof the first request was not submitted',()=>{
 const values=new Map<string,string>();const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);},removeItem:(key:string)=>{values.delete(key);}};
 const attempt=resetCreditAttempt('preflight-account','expired-card',storage,()=> '22222222-2222-4222-8222-222222222222');
 const pending=rememberPendingResetCreditAttempt({...attempt,accountKey:'preflight-account',creditId:'expired-card',cardTitle:'已失效重置卡'},storage);
 for(const error of [new ApiTransportError('timeout','TIMEOUT'),new ApiResponseError('conflict',409),new Error('CODEX_RESET_NOT_SUBMITTED')]){
  expect(clearUnsubmittedResetCreditAttempt(pending,error,storage)).toBe(false);
  expect(readPendingResetCreditAttempt('preflight-account',storage)?.requestId).toBe('22222222-2222-4222-8222-222222222222');
 }
 expect(clearUnsubmittedResetCreditAttempt(pending,new ApiResponseError('卡片已过期',409,'CODEX_RESET_NOT_SUBMITTED'),storage)).toBe(true);
 expect(readPendingResetCreditAttempt('preflight-account',storage)).toBeNull();
 const fresh={...account,accountKey:'preflight-account',resetCredits:{availableCount:1,credits:[{...card,id:'other-card'}]}};
 const html=renderToStaticMarkup(<CodexAccountPanel {...props} data={fresh} outstanding={readPendingResetCreditAttempt('preflight-account',storage)} onRetry={()=>{}}/>);
 expect(html).not.toMatch(/<button[^>]*disabled[^>]*>使用此卡/);
 expect(html).not.toContain('核对本次重置');
 expect(resetCreditAttempt('preflight-account','expired-card',storage,()=> '33333333-3333-4333-8333-333333333333').requestId).toBe('33333333-3333-4333-8333-333333333333');
});
