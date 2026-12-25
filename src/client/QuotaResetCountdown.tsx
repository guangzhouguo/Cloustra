import {useEffect,useEffectEvent,useState} from 'react';
import {uiText} from './language';
import {useToolWindowEnvironment} from './tool-window-environment';

const minuteMs=60_000;

function countdown(deadline:number,now:number):string {
  if(!Number.isFinite(deadline))return uiText('重置时间未提供');
  const minutes=Math.ceil((deadline-now)/minuteMs);
  if(minutes<=0)return uiText('已到重置时间');
  const days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60),rest=minutes%60;
  const parts=[days&&uiText('{0} 天',days),hours&&uiText('{0} 小时',hours),rest&&uiText('{0} 分钟',rest)].filter(Boolean);
  return uiText('距重置 {0}',parts.join(' '));
}

export function QuotaResetCountdown({resetsAt,onReset}:{resetsAt:string|null;onReset?:()=>void}) {
  const {document:owner}=useToolWindowEnvironment();
  const deadline=Date.parse(resetsAt??'');
  const [now,setNow]=useState(Date.now);
  const refresh=useEffectEvent(()=>onReset?.());
  useEffect(()=>{
    if(!owner||!Number.isFinite(deadline))return;
    let previous=Date.now();
    let timer:ReturnType<typeof setTimeout>;
    function update(){
      clearTimeout(timer);
      if(owner.hidden)return;
      const current=Date.now();
      setNow(current);
      if(previous<deadline&&current>=deadline)refresh();
      previous=current;
      const remaining=deadline-current;
      // Wake when the displayed minute changes, including the reset itself.
      if(remaining>0)timer=setTimeout(update,remaining%minuteMs||minuteMs);
    }
    update();
    owner.addEventListener('visibilitychange',update);
    owner.defaultView?.addEventListener('pageshow',update);
    return ()=>{
      clearTimeout(timer);
      owner.removeEventListener('visibilitychange',update);
      owner.defaultView?.removeEventListener('pageshow',update);
    };
  },[deadline,owner]);
  return <span className="quota-reset-countdown">{countdown(deadline,now)}</span>;
}
