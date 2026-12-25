import {uiText,useInterfaceLanguage} from './language';
import {useEffect,useId,useRef,useState} from 'react';
import {QuotaResetCountdown} from './QuotaResetCountdown';
import {readQuotaSnapshot,storeQuotaSnapshot,summarizeQuota,type QuotaAccountView} from './codex-quota';
import {createSyncScheduler} from './session-sync';
import {Icon} from './icons';
import {QuotaResetCredits,type ConsumeResetCredit} from './QuotaResetCredits';
import {dateTime,quotaPercent} from './formatting';

export function CodexQuotaCard({active,storageKey,readAccount,consumeCredit,hostName,manualRefresh=true}:{
  active:boolean;storageKey:string;readAccount:(signal:AbortSignal)=>Promise<QuotaAccountView>;consumeCredit:ConsumeResetCredit;hostName?:string;manualRefresh?:boolean;
}) {
  useInterfaceLanguage();
  const heading=useId();
  const [cached,setSnapshot]=useState(()=>readQuotaSnapshot(storageKey));
  // Only a live response can authorize a card. The quota cache contains progress bars only.
  const [current,setCurrent]=useState<QuotaAccountView|null>(null);
  const writing=useRef(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const refresh=useRef<()=>void>(()=>{});

  useEffect(()=>{storeQuotaSnapshot(storageKey,cached);},[storageKey,cached]);
  useEffect(()=>{
    if(!active){setCurrent(null);return;}
    async function query(signal:AbortSignal){
      if(writing.current)return;
      setLoading(true);
      setError('');
      try{
        const view=await readAccount(signal);
        if(signal.aborted)return;
        setCurrent(view.account?.type==='chatgpt'&&!view.usageError?view:null);
        if(view.usageError||!view.account){
          setSnapshot(last=>view.account?.type==='chatgpt'&&view.accountKey&&last?.accountKey===view.accountKey?last:null);
          setError(view.usageError||'Codex 尚未登录。');
        }else{
          setSnapshot(summarizeQuota(view));
        }
      }catch(cause){
        if(signal.aborted)return;
        setCurrent(null);
        if(cause instanceof Error&&'status' in cause&&(cause.status===401||cause.status===403))setSnapshot(null);
        setError('额度查询失败');
      }finally{
        if(!signal.aborted)setLoading(false);
      }
    }
    const visible=()=>!document.hidden;
    const scheduler=createSyncScheduler({active:visible,intervalMs:()=>visible()?15*60_000:null,run:query});
    const resume=()=>{if(visible())scheduler.trigger();};
    const restore=(event:PageTransitionEvent)=>{if(event.persisted)resume();};
    refresh.current=()=>scheduler.trigger(true);
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('focus',resume);
    window.addEventListener('online',resume);
    window.addEventListener('pageshow',restore);
    scheduler.trigger(true);
    return ()=>{
      scheduler.stop();
      refresh.current=()=>{};
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('focus',resume);
      window.removeEventListener('online',resume);
      window.removeEventListener('pageshow',restore);
    };
  },[active,storageKey,readAccount]);

  if(!active)return null;
  // Changing language while choosing a card must not refresh or lose the selection.
  const snapshot=current?summarizeQuota(current):cached;
  const submit:ConsumeResetCredit=async (body,retry)=>{
    writing.current=true;
    try{return await consumeCredit(body,retry);}
    finally{writing.current=false;refresh.current();}
  };
  return <section className="codex-quota" aria-labelledby={heading}>
    <header>
      <h2 id={heading}><Icon name="activity" size={18}/>{uiText('Codex 剩余额度')}</h2>
      {hostName&&<span>{hostName}</span>}
      {manualRefresh&&<button type="button" className="ds-action codex-quota-refresh" aria-busy={loading} disabled={loading} onClick={()=>refresh.current()}>{uiText('刷新额度')}</button>}
      {current&&<QuotaResetCredits key={JSON.stringify([storageKey,current.accountKey])}
        view={current} loading={loading} hostName={hostName} device={hostName!==undefined?storageKey:undefined}
        consume={submit}/>}
    </header>
    <div className="codex-quota-windows">{snapshot?.rows.map((row,index)=>{
      const remaining=Math.min(100,Math.max(0,100-row.usedPercent));
      return <div className="codex-quota-row" key={index}>
        <div className="codex-quota-metric"><QuotaResetCountdown resetsAt={row.resetsAt} onReset={()=>refresh.current()}/><span>{uiText('剩余 ')}<strong>{quotaPercent(remaining)}</strong></span></div>
        <progress max={100} value={remaining} aria-label={uiText(row.label)+uiText('剩余额度')}/>
        {(row.caption||row.resetsAt)&&<small>{row.caption&&uiText(row.caption)}{row.caption&&row.resetsAt&&' · '}{row.resetsAt&&<><time dateTime={row.resetsAt}>{dateTime(row.resetsAt)}</time>{uiText(' 重置')}</>}</small>}
      </div>;
    })}</div>
    {snapshot&&!snapshot.rows.length&&!error&&<p>{uiText('当前账户未提供额度数据。')}</p>}
    <div className="codex-quota-status" role="status">{loading?uiText('正在查询…'):error&&snapshot?.rows.length?uiText('更新失败，显示上次结果'):error&&uiText(error)}</div>
  </section>;
}
