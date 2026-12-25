import {uiText} from './language';
import {useRef,useState} from 'react';
import {Icon} from './icons';
import type {StopReceipt} from '../shared/codex-sync';
import {apiGet,apiPost,ApiResponseError,errorText} from './api';

export function StopNativeTurn({threadId,turnId,onRefresh,pause=false}:{pause?:boolean;threadId:string;turnId:string;onRefresh?:()=>void}){
  const attempt=useRef<string|null>(null);
  const busy=useRef(false);
  const [status,setStatus]=useState<'ready'|'sending'|'accepted'|'unknown'>('ready');
  const [error,setError]=useState('');
  const path='/api/apps/codex/sessions/'+encodeURIComponent(threadId)+'/stop';
  async function act(){
    if(busy.current||status==='accepted')return;
    busy.current=true;setError('');
    const requestId=attempt.current??=crypto.randomUUID();
    const recovering=status==='unknown';
    setStatus('sending');
    try{
      const result=recovering
        ?await apiGet<StopReceipt>(path+'/'+requestId,undefined,10000)
        :await apiPost<StopReceipt>(path,{requestId,expectedTurnId:turnId},15000);
      if(result.requestId!==requestId||result.threadId!==threadId||result.turnId!==turnId)throw Error(pause?'暂停回执与当前回合不符。':'停止回执与当前回合不符。');
      if(result.status==='declined'){
        attempt.current=null;setStatus('ready');setError(pause?'主机未接受这次暂停请求。':'主机未接受这次停止请求。');
      }else setStatus(result.status==='accepted'?'accepted':'unknown');
    }catch(cause){
      const missing=recovering&&cause instanceof ApiResponseError&&cause.status===404;
      const rejected=!recovering&&cause instanceof ApiResponseError&&cause.status>=400&&cause.status<500;
      if(rejected)attempt.current=null;
      // A lookup can race a late POST. Only an explicit retry may resubmit it,
      // and it must use the original receipt ID.
      setStatus(rejected||missing?'ready':'unknown');
      setError(missing&&pause?'未查到暂停记录，请再点一次暂停。':errorText(cause));
    }finally{busy.current=false;onRefresh?.();}
  }
  const label=pause?{ready:'暂停当前回合',sending:'正在提交暂停请求…',accepted:'正在暂停…',unknown:'查看暂停结果'}[status]
    :{ready:'停止当前回合',sending:'正在提交停止请求…',accepted:'已提交停止请求',unknown:'查看停止结果'}[status];
  const pending=status==='sending'||status==='accepted';
  return <>
    <button type="button" className={pause?'native-turn-stop native-turn-control session-compose-send':'native-turn-stop session-compose-send'} title={uiText(label)} aria-label={uiText(label)}
      disabled={pending} aria-busy={status==='sending'} onClick={()=>void act()}>
      <Icon name={status==='ready'?pause?'pause':'stop':status==='accepted'?'check':'refresh'} size={20}/>
    </button>
    {(error||status==='unknown')&&<span className="native-stop-feedback" role="alert">{uiText(error||(pause?'暂停结果待确认，请查看暂停结果。':'停止结果待确认，请查看停止结果。'))}</span>}
  </>;
}
