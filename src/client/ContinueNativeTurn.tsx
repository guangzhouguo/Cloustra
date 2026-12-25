import {useRef,useState} from 'react';
import {apiPost,errorText} from './api';
import {Icon} from './icons';
import {uiText} from './language';
import type {DeliveryStatus} from '../shared/codex-sync';

type Receipt={threadId:string;expectedTurnId:string;requestId:string;status:DeliveryStatus;error:string|null};

// This control never reads or consumes the composer. The host deduplicates across
// browsers and restarts using the original thread and interrupted turn IDs.
export function ContinueNativeTurn({threadId,turnId,disabled,onRefresh}:{
  threadId:string;turnId:string;disabled:boolean;onRefresh?:()=>void;
}){
  const busy=useRef(false);
  const [state,setState]=useState<'ready'|'sending'|'accepted'>('ready');
  const [error,setError]=useState('');
  const resume=async()=>{
    if(disabled||busy.current||state!=='ready')return;
    busy.current=true;setError('');setState('sending');
    try{
      const receipt=await apiPost<Receipt>('/api/apps/codex/sessions/'+encodeURIComponent(threadId)+'/continue',
        {expectedTurnId:turnId},30000);
      if(receipt.threadId!==threadId||receipt.expectedTurnId!==turnId||!receipt.requestId||
         !['submitting','queued','accepted','running','completed','interrupted','failed','cancelled'].includes(receipt.status))
        throw Error('尚未确认继续结果，请核对原会话。');
      if(receipt.status==='failed'||receipt.status==='cancelled')throw Error(receipt.error||'未能继续任务，请重试。');
      setState('accepted');
    }catch(cause){setState('ready');setError(errorText(cause));}
    finally{busy.current=false;onRefresh?.();}
  };
  const label=uiText(state==='sending'?'正在继续…':state==='accepted'?'已提交继续请求':'继续');
  return <>
    <button type="button" className="native-turn-stop native-turn-control native-turn-resume session-compose-send"
      onClick={()=>void resume()} disabled={disabled||state!=='ready'} aria-label={label}
      aria-busy={state!=='ready'} title={label}>
      <Icon name={state==='ready'?'play':state==='accepted'?'check':'refresh'} size={20}/>
    </button>
    {error&&<span className="native-stop-feedback" role="alert">{uiText(error)}</span>}
  </>;
}
