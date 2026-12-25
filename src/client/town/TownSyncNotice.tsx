import {uiText} from '../language';
import {useEffect,useState} from 'react';
import {apiGet} from '../api';
import {createSyncScheduler} from '../session-sync';
export function TownSyncNotice({ready,open}:{ready:boolean;open:()=>void}){
 const [count,setCount]=useState(0);
 useEffect(()=>{
  if(!ready)return;
  const sync=createSyncScheduler({active:()=>!document.hidden,intervalMs:null,run:async signal=>{
   try{const data=await apiGet<{conflicts:unknown[]}>('/api/files/sync',signal);if(!signal.aborted)setCount(data.conflicts.length);}catch{if(!signal.aborted)setCount(0);}
  }});
  sync.trigger(true);const wake=()=>sync.trigger(true);document.addEventListener('visibilitychange',wake);
  return ()=>{sync.stop();document.removeEventListener('visibilitychange',wake);};
 },[ready]);
 return ready&&count>0?<button type="button" className="town-secondary" onClick={open}>{uiText('文件同步有冲突 · 查看（')}{count}）</button>:null;
}
