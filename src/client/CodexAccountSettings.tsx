import {interfaceLanguage, uiText} from './language';
import {QuotaResetCountdown} from './QuotaResetCountdown';
import {useToolWindowEnvironment} from './tool-window-environment';
import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {CodexAccountView,CodexConsumeResetResult,CodexResetCredit} from '../shared/codex-account';
import {apiGet,apiPost,errorText} from './api';
import {dateTime} from './formatting';
import {Icon} from './icons';
import {createSyncScheduler} from './session-sync';
import {subscribeSyncEvents} from './sync-events';
import {confirmedResetCreditBody,forgetResetCreditAttempt,resetCreditAttempt,resetCreditResponseCurrent,usableResetCredit,rememberPendingResetCreditAttempt,readPendingResetCreditAttempt,forgetPendingResetCreditAttempt,retryResetCreditBody,clearUnsubmittedResetCreditAttempt,type ResetCreditConfirmation,type PendingResetCreditAttempt} from './codex-account-state';
import './codex-account.css';

const usageUrl='https://chatgpt.com/codex/settings/usage';
function percent(value:number):string {return Number.isFinite(value)?`${Math.round(value*10)/10}%`:'未提供';}
function creditsBalance(balance:string):string {const value=Number(balance);return Number.isFinite(value)?new Intl.NumberFormat(interfaceLanguage(),{maximumFractionDigits:4}).format(value):balance;}
function windowDuration(mins:number|null):string {
 if(mins===null || !Number.isFinite(mins) || mins<=0)return '周期未提供';
 return mins%1440===0?`${mins/1440} 天`:mins%60===0?`${mins/60} 小时`:`${mins} 分钟`;
}
function cardStatus(credit:CodexResetCredit,now:number):string {
 if(credit.expiresAt && (!Number.isFinite(Date.parse(credit.expiresAt)) || Date.parse(credit.expiresAt)<=now))return '已过期或有效期未核实';
 if(credit.status==='redeemed')return '已使用';
 if(credit.status==='expired')return '已过期';
 if(credit.status!=='available')return uiText('不可使用 · {0}',credit.status||uiText('状态未提供'));
 if(credit.resetType!=='codexRateLimits')return '暂不支持此卡类型';
 return '可用';
}
interface PanelProps {data:CodexAccountView|null;online:boolean;loading:boolean;stale:boolean;error:string;notice:string;pending:boolean;confirmation:ResetCreditConfirmation|null;outstanding?:PendingResetCreditAttempt|null;now:number;onChoose:(credit:CodexResetCredit)=>void;onCancel:()=>void;onConfirm:()=>void;onRetry?:()=>void;onRefresh:()=>void}
export function CodexAccountPanel({data,online,loading,stale,error,notice,pending,confirmation,outstanding=null,now,onChoose,onCancel,onConfirm,onRetry,onRefresh}:PanelProps){
 const flags={online,loading,stale,now};
 const confirmed=!outstanding && confirmation && !!confirmedResetCreditBody(data,confirmation,'confirmation-check',flags);
 return <>
  <div className="codex-account-status" aria-live="polite">
   {!online&&<p role="status">{uiText('电脑离线。显示的是上次读取的信息，连接后刷新。')}</p>}
   {online&&loading&&<p role="status">{uiText('正在读取账户与额度…')}</p>}
   {online&&stale&&!loading&&<p role="status">{uiText('信息尚未核实，请刷新后再使用额度重置卡。')}</p>}
   {error&&<p className="codex-account-error" role="alert">{uiText(error)}</p>}
   {notice&&<p role="status">{uiText(notice)}</p>}
  </div>
  <section className="codex-account-section" aria-labelledby="codex-account-identity"><h3 id="codex-account-identity">{uiText('当前账户')}</h3>
   {data?.account?<div className="codex-account-identity"><strong>{data.account.email??uiText('邮箱未提供')}</strong><span>{data.account.planType?data.account.planType.toUpperCase():uiText('套餐未提供')}</span></div>:<p>{uiText('账户未提供，请确认 Codex 已登录。')}</p>}
  </section>
  <section className="codex-account-section" aria-labelledby="codex-account-limits"><h3 id="codex-account-limits">{uiText('剩余额度')}</h3>
   {!data?.limits.length&&<p>{uiText('额度数据未提供。')}</p>}
   {data?.usageError&&<p className="codex-account-error">{uiText(data.usageError)}</p>}
   {data?.ordinaryUsageAllowed===false&&<p>{uiText('当前账户暂不能使用常规额度。')}</p>}
   {data?.limits.map(limit=><div className="codex-account-limit" key={limit.id}><h4>{limit.name}</h4>
    {!limit.windows.length&&!limit.individualLimit&&<p>{uiText('此项额度数据未提供。')}</p>}
    {limit.windows.map((window,index)=><div className="codex-account-window" key={index}>
     <div className="codex-account-window-title"><span>{windowDuration(window.durationMins)}</span><strong>{uiText('剩余 ')}{percent(window.remainingPercent)}</strong></div>
     {Number.isFinite(window.remainingPercent)&&<progress max="100" value={Math.max(0,Math.min(100,window.remainingPercent))} aria-label={uiText('{0} {1}剩余额度', limit.name, windowDuration(window.durationMins))}/>}
     <small>{uiText('已使用 ')}{percent(window.usedPercent)} · <QuotaResetCountdown resetsAt={window.resetsAt}/>{window.resetsAt&&<> · {dateTime(window.resetsAt)}</>}</small>
    </div>)}
    {limit.individualLimit&&<div className="codex-account-window"><div className="codex-account-window-title"><span>{uiText('单项额度')}</span><strong>{uiText('剩余 ')}{percent(limit.individualLimit.remainingPercent)}</strong></div><small>{uiText('已用 ')}{limit.individualLimit.used} / {limit.individualLimit.limit} · <QuotaResetCountdown resetsAt={limit.individualLimit.resetsAt}/>{limit.individualLimit.resetsAt&&<> · {dateTime(limit.individualLimit.resetsAt)}</>}</small></div>}
    {limit.credits&&<div className="codex-account-balance"><span>{uiText('补充 credits')}</span><strong title={limit.credits.balance!==null?`${limit.credits.balance} credits`:undefined}>{limit.credits.unlimited?uiText('不限量'):limit.credits.balance!==null?`${creditsBalance(limit.credits.balance)} credits`:uiText('余额未提供')}</strong></div>}
    {limit.blocked===true&&<p>{uiText('此项额度当前受限。')}</p>}
   </div>)}
  </section>
  <section className="codex-account-section" aria-labelledby="codex-account-cards"><h3 id="codex-account-cards">{uiText('额度重置卡 ')}<span>{data?.resetCredits?uiText('{0} 张可用', data.resetCredits.availableCount):uiText('数量未提供')}</span></h3>
   <p className="codex-account-explanation">{uiText('额度重置卡用于恢复 Codex 使用额度；补充 credits 的购买与管理请前往官方页面。')}</p>
   {data?.resetCredits?.credits===null&&<p>{uiText('账户提供了可用数量，但未提供卡片明细；请前往官方页面查看和使用。')}</p>}
   {!data?.resetCredits&&<p>{uiText('额度重置卡信息未提供。')}</p>}
   {data?.resetCredits?.credits?.length===0&&<p>{data.resetCredits.availableCount?uiText('可用数量已提供，但暂无卡片明细。'):uiText('暂无额度重置卡。')}</p>}
   {data?.resetCredits?.credits?.map(credit=><article className="codex-account-credit" key={credit.id}><div className="codex-account-credit-title"><strong>{credit.title||uiText('Codex 额度重置卡')}</strong><span>{cardStatus(credit,now)}</span></div>
    {credit.description&&<p>{uiText(credit.description)}</p>}
    <small>{uiText('发放时间：')}{dateTime(credit.grantedAt)}<br/>{uiText('有效期：')}{credit.expiresAt?dateTime(credit.expiresAt):uiText('未提供')}</small>
    <button type="button" className="button" disabled={pending||!!outstanding||!usableResetCredit(data,credit,flags)} onClick={()=>onChoose(credit)}>{uiText('使用此卡')}</button>
   </article>)}
   {data?.resetCredits?.credits&&data.resetCredits.availableCount>data.resetCredits.credits.length&&<p>{uiText('可用数量包含未展示明细的卡片，请到官方页面核对。')}</p>}
   {outstanding&&<div className="codex-account-confirm" role="group" aria-label={uiText('核对额度重置结果')}><h4>「{outstanding.cardTitle}{uiText('」结果待核对')}</h4><p>{uiText('此前的重置请求尚未收到明确结果。即使卡片已不在列表中，也可沿用原请求核对；不会创建新的重置请求。请先核对后再使用其他卡片。')}</p><button type="button" className="button primary" disabled={pending||!onRetry||!retryResetCreditBody(data,outstanding,flags)} onClick={onRetry}>{pending?uiText('正在核对…'):uiText('核对本次重置')}</button></div>}
   {confirmation&&<div className="codex-account-confirm" role="group" aria-label={uiText('额度重置卡使用确认')}><h4>{uiText('确认使用「')}{confirmation.credit.title||uiText('Codex 额度重置卡')}」</h4><p>{uiText('将为当前账户 ')}{data?.account?.email??uiText('（邮箱未提供）')}{uiText(' 消耗 1 张卡并重置 Codex 使用额度。提交后无法撤销。')}</p>
    {!confirmed&&<p role="alert">{uiText('账户或卡片状态已变化，请刷新并重新选择。')}</p>}
    <div className="button-row"><button type="button" className="button primary" disabled={pending||!confirmed} onClick={onConfirm}>{pending?uiText('正在提交…'):uiText('确认使用并重置')}</button><button type="button" className="button" disabled={pending} onClick={onCancel}>{uiText('取消')}</button></div>
   </div>}
  </section>
  <footer className="codex-account-footer"><a href={usageUrl} target="_blank" rel="noopener noreferrer">{uiText('官方用量与充值 ')}<Icon name="external" size={13}/></a><button type="button" className="button" disabled={!online||loading||pending} onClick={onRefresh}><Icon name="refresh" size={13}/>{uiText('刷新')}</button></footer>
  {data&&<small className="codex-account-observed">{uiText('读取于 ')}{dateTime(data.observedAt)}{uiText(' · 重置时间为本地时间')}</small>}
 </>;
}

export function CodexAccountSettings({active,online,accountPath='/api/apps/codex/account'}:{active:boolean;online:boolean;accountPath?:string}){
  const {document,window,overlayRoot}=useToolWindowEnvironment();
 const local=typeof document!=='undefined'&&overlayRoot!==document.body;
 const [open,setOpen]=useState(false),[data,setData]=useState<CodexAccountView|null>(null),[loading,setLoading]=useState(false),[stale,setStale]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[pending,setPending]=useState(false),[confirmation,setConfirmation]=useState<ResetCreditConfirmation|null>(null),[outstanding,setOutstanding]=useState<PendingResetCreditAttempt|null>(null);
 const entry=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLDialogElement>(null),generation=useRef(0),dataRef=useRef(data),lock=useRef(false),refreshRef=useRef<()=>void>(()=>{}),identity=useRef<string|null>(null),titleId=useId();
 dataRef.current=data;
 const close=useCallback(()=>{generation.current++;setOpen(false);setConfirmation(null);setStale(true);setLoading(false);setPending(false);},[]);
 useEffect(()=>{if(!active&&open)close();},[active,open,close]);
 useEffect(()=>{
  if(!open||local)return;
  const element=dialog.current;if(!element)return;
  element.showModal();
  return()=>{element.close();entry.current?.focus();};
 },[open,local]);
 useEffect(()=>{
  if(!open||!active||!online){if(!online){setStale(true);setConfirmation(null);}return;}
  const current=++generation.current;
  const scheduler=createSyncScheduler({intervalMs:30000,active:()=>!document.hidden,run:async signal=>{
   if(lock.current)return;
   setLoading(true);
   try{
    const next=await apiGet<CodexAccountView>(accountPath,signal);
    if(signal.aborted||generation.current!==current)return;
    if(identity.current!==next.accountKey){setConfirmation(null);setNotice('');}
    setOutstanding(next.accountKey?readPendingResetCreditAttempt(next.accountKey):null);
    identity.current=next.accountKey;dataRef.current=next;setData(next);setStale(false);setError('');
   }catch(cause){if(!signal.aborted&&generation.current===current){setStale(true);setError(errorText(cause));setConfirmation(null);}}
   finally{if(!signal.aborted&&generation.current===current)setLoading(false);}
  }});
  const refresh=()=>scheduler.trigger(true);refreshRef.current=refresh;
  const foreground=()=>{if(!document.hidden)refresh();};
  const unsubscribe=subscribeSyncEvents('session','*',()=>scheduler.trigger());
  window.addEventListener('focus',foreground);document.addEventListener('visibilitychange',foreground);refresh();
  return()=>{generation.current++;scheduler.stop();refreshRef.current=()=>{};unsubscribe();window.removeEventListener('focus',foreground);document.removeEventListener('visibilitychange',foreground);};
 },[open,active,online,document,window,accountPath]);
 const choose=(credit:CodexResetCredit)=>{
  if(!lock.current&&!outstanding&&data?.accountKey&&!readPendingResetCreditAttempt(data.accountKey)&&usableResetCredit(data,credit,{online,loading,stale,now:Date.now()})){setConfirmation({accountKey:data.accountKey,credit});setNotice('');}
 };
 const submit=async(body:{requestId:string;accountKey:string;creditId:string;confirmed:true},attempt:PendingResetCreditAttempt)=>{
  if(lock.current||accountPath!=='/api/apps/codex/account')return;
  lock.current=true;setPending(true);setError('');setNotice('');const current=generation.current;
  try{
   const result=await apiPost<CodexConsumeResetResult>('/api/apps/codex/account/reset-credits/consume',body,20000);
   if(result.status==='completed'){forgetResetCreditAttempt(attempt);forgetPendingResetCreditAttempt(attempt);}
   if(!resetCreditResponseCurrent(dataRef.current,body.accountKey,current,generation.current))return;
   if(result.status==='unknown'){setNotice(`${result.message} 结果待核对，请点击「核对本次重置」。`);}
   else{setOutstanding(null);setNotice(result.message);setConfirmation(null);setStale(true);}
  }catch(cause){
   const notSubmitted=clearUnsubmittedResetCreditAttempt(attempt,cause);
   if(resetCreditResponseCurrent(dataRef.current,body.accountKey,current,generation.current)){
    if(notSubmitted){setOutstanding(null);setConfirmation(null);setNotice('');setError(errorText(cause));setStale(true);}
    else setNotice(`${errorText(cause)} 结果待核对，请点击「核对本次重置」。`);
   }
  }
  finally{lock.current=false;if(generation.current===current)setPending(false);if(dataRef.current?.accountKey===body.accountKey)refreshRef.current();}
 };
 const consume=async()=>{
  if(lock.current||!confirmation||outstanding||readPendingResetCreditAttempt(confirmation.accountKey))return;
  const flags={online,loading,stale,now:Date.now()};
  if(!confirmedResetCreditBody(dataRef.current,confirmation,'validate',flags)){setConfirmation(null);setError('账户或卡片状态已变化，请刷新并重新选择。');return;}
  const attempt=resetCreditAttempt(confirmation.accountKey,confirmation.credit.id);
  const body=confirmedResetCreditBody(dataRef.current,confirmation,attempt.requestId,flags);if(!body)return;
  const submitted=rememberPendingResetCreditAttempt({...attempt,accountKey:body.accountKey,creditId:body.creditId,cardTitle:confirmation.credit.title||'Codex 额度重置卡'});
  setOutstanding(submitted);setConfirmation(null);await submit(body,submitted);
 };
 const retry=async()=>{
  if(lock.current||!outstanding)return;
  const body=retryResetCreditBody(dataRef.current,outstanding,{online,loading,stale,now:Date.now()});
  if(body)await submit(body,outstanding);
 };
 const accountContent=<div className="codex-account-dialog-inner"><header><div><h2 id={titleId}>{uiText('Codex 账户与额度')}</h2><p>{uiText('账户、使用额度与重置卡')}</p></div><button type="button" className="codex-account-close" aria-label={uiText('关闭账户设置')} onClick={close}><Icon name="close" size={18}/></button></header><div className="codex-account-dialog-content"><CodexAccountPanel data={data} online={online} loading={loading} stale={stale} error={error} notice={notice} pending={pending} confirmation={confirmation} outstanding={outstanding} now={Date.now()} onChoose={choose} onCancel={()=>setConfirmation(null)} onConfirm={()=>void consume()} onRetry={()=>void retry()} onRefresh={()=>refreshRef.current()}/></div></div>;
 return <><button ref={entry} type="button" className="codex-account-entry" aria-label={uiText('Codex 账户与额度设置')} aria-haspopup="dialog" aria-expanded={open} onClick={()=>{setStale(true);setOpen(true);}}><Icon name="settings" size={15}/><span>{uiText('账户与额度')}</span></button>
  {open&&typeof document!=='undefined'&&createPortal(local?<div role="dialog" aria-modal="false" data-tool-window-local-dialog className="codex-account-dialog" aria-labelledby={titleId} onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();close();}}}>{accountContent}</div>:<dialog ref={dialog} className="codex-account-dialog" aria-labelledby={titleId} onCancel={event=>{event.preventDefault();close();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>{accountContent}</dialog>,local?overlayRoot:document.body)}
 </>;
}
