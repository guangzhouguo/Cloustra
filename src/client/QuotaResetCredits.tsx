import {useEffect,useId,useRef,useState} from 'react';
import type {CodexConsumeResetInput,CodexConsumeResetResult,CodexResetCredit} from '../shared/codex-account';
import type {QuotaAccountView} from './codex-quota';
import {
  clearUnsubmittedResetCreditAttempt,confirmedResetCreditBody,forgetPendingResetCreditAttempt,
  forgetResetCreditAttempt,readPendingResetCreditAttempt,rememberPendingResetCreditAttempt,
  resetCreditAttempt,retryResetCreditBody,usableResetCredit,type PendingResetCreditAttempt,
} from './codex-account-state';
import {dateTime} from './formatting';
import {uiText} from './language';
import './quota-reset-credits.css';

export type ConsumeResetCredit=(body:CodexConsumeResetInput,retry:boolean)=>Promise<CodexConsumeResetResult>;
type Props={
  view:QuotaAccountView;loading:boolean;hostName?:string;device?:string;consume:ConsumeResetCredit;
};
const expiry=(card:CodexResetCredit)=>card.expiresAt?Date.parse(card.expiresAt):Infinity;
const title=(card:CodexResetCredit)=>card.title||uiText('Codex 额度重置卡');
const validUntil=(card:CodexResetCredit)=>card.expiresAt?uiText('{0} 到期',dateTime(card.expiresAt)):uiText('未提供到期时间');

export function QuotaResetCredits({view,loading,hostName,device,consume}:Props){
  const [chosen,setChosen]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [clock,updateTime]=useState(0);
  const lock=useRef(false);
  const panel=useRef<HTMLDivElement>(null);
  const button=useRef<HTMLButtonElement>(null);
  const id=useId();
  const {accountKey,resetCredits}=view;
  const pending=()=>accountKey?readPendingResetCreditAttempt(accountKey,undefined,device):null;
  const outstanding=pending();
  const flags={online:true,loading:false,stale:false,now:Date.now()};
  const cards=(resetCredits?.credits??[]).filter(card=>usableResetCredit(view,card,flags)).sort((a,b)=>expiry(a)-expiry(b));
  const selected=cards.find(card=>card.id===chosen);
  const nextExpiry=cards.length?expiry(cards[0]):Infinity;
  useEffect(()=>{
    if(!Number.isFinite(nextExpiry))return;
    const timer=setTimeout(()=>updateTime(Date.now()),Math.min(2_147_483_647,Math.max(0,nextExpiry-Date.now())));
    return()=>clearTimeout(timer);
  },[nextExpiry,clock]);
  const expanded=!!chosen&&!outstanding;
  useEffect(()=>{
    if(expanded){
      panel.current?.scrollIntoView({block:'nearest'});
      panel.current?.focus({preventScroll:true});
    }
  },[expanded]);
  const cancel=()=>{setChosen(null);button.current?.focus();};
  const forget=(attempt:PendingResetCreditAttempt)=>{
    forgetResetCreditAttempt(attempt);
    forgetPendingResetCreditAttempt(attempt,undefined,device);
  };
  async function submit(retry:boolean){
    if(lock.current||loading||!accountKey)return;
    const current=pending();
    const check={...flags,now:Date.now()};
    let attempt:PendingResetCreditAttempt;
    let body:CodexConsumeResetInput|null;
    if(retry){
      if(!current||current.requestId!==outstanding?.requestId)return;
      attempt=current;
      body=retryResetCreditBody(view,current,check);
    }else{
      if(current||!selected||!usableResetCredit(view,selected,check))return;
      const receipt=resetCreditAttempt(accountKey,selected.id,undefined,undefined,device);
      body=confirmedResetCreditBody(view,{accountKey,credit:selected},receipt.requestId,check);
      if(!body)return;
      attempt=rememberPendingResetCreditAttempt({...receipt,accountKey,creditId:selected.id,cardTitle:title(selected)},undefined,device);
    }
    if(!body)return;
    lock.current=true;setBusy(true);setChosen(null);setNotice('');
    try{
      const result=await consume(body,retry);
      if(result.status==='completed'){
        forget(attempt);
        setNotice(result.message);
      }
    }catch(error){
      if(clearUnsubmittedResetCreditAttempt(attempt,error,undefined,device)){
        setNotice('未提交重置请求，请重新选择充值卡。');
      }
      // A dropped response can follow a successful reset. Only the original receipt may be retried.
    }finally{
      lock.current=false;setBusy(false);
    }
  }
  const count=resetCredits?.availableCount;
  const availability=uiText('{0} 张可用',count);
  return <>
    {busy?<span className="quota-credit-count" role="status">{uiText('正在提交…')}</span>
      :outstanding?<div className="quota-credit-panel" role="group" aria-label={uiText('核对额度重置结果')}>
        <span>{uiText('上次重置结果待核对，请沿用原请求核对。')}</span>
        <button type="button" className="quota-credit-action" disabled={loading} onClick={()=>void submit(true)}>{uiText('核对本次重置')}</button>
      </div>
      :cards.length>0?<button ref={button} type="button" className="quota-credit-action quota-credit-open"
        aria-label={uiText('使用充值卡')+' · '+availability} aria-expanded={expanded} aria-controls={expanded?id:undefined} disabled={loading}
        onClick={()=>{setNotice('');setChosen(chosen?null:cards[0].id);}}>
        {uiText('使用充值卡')}<span>{availability}</span><b>{count}</b>
      </button>
      :count!==undefined&&<span className="quota-credit-count">{count===0?uiText('充值卡 · 0 张可用')
         :!view.canUseResetCredits?uiText('充值卡 · 账户尚未核实')
         :!resetCredits?.credits?.length?uiText('充值卡 · {0} 张，暂无卡片明细',count):uiText('充值卡 · 暂无可用卡片')}</span>}
    {expanded&&<div ref={panel} id={id} className="quota-credit-panel" role="group" tabIndex={-1}
      aria-label={uiText('额度重置卡使用确认')} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();cancel();}}}>
      {selected?<div className="quota-credit-detail">
        {cards.length>1?<select value={selected.id} aria-label={uiText('选择充值卡')} onChange={event=>setChosen(event.target.value)}>
          {cards.map((card,i)=><option key={card.id} value={card.id}>{i+1}. {title(card)} · {validUntil(card)}</option>)}
        </select>:<><strong>{title(selected)}</strong><small>{validUntil(selected)}</small></>}
        <div>{hostName?uiText('将为「{0}」的当前账户消耗 1 张卡并重置 Codex 额度，无法撤销。',hostName)
          :uiText('将为当前账户消耗 1 张卡并重置 Codex 额度，无法撤销。')}</div>
      </div>:<span role="alert">{uiText('账户或卡片状态已变化，请刷新并重新选择。')}</span>}
      <div className="quota-credit-actions">
        <button type="button" className="quota-credit-cancel" onClick={cancel}>{uiText('取消')}</button>
        {selected&&<button type="button" className="quota-credit-action" disabled={loading} onClick={()=>void submit(false)}>{uiText('确认使用并重置')}</button>}
      </div>
    </div>}
    {notice&&!outstanding&&<div className="quota-credit-notice" role="status">{uiText(notice)}</div>}
  </>;
}
