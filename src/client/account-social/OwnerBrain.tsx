import {uiText} from '../language';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {OwnerInferencePolicy,BrainSupplyStatus} from '../../shared/brain-inference';
import {socialFetch,SocialError} from './client';
type State={brainId:string|null;policy:OwnerInferencePolicy;devices:Array<{hostId:string;ready:boolean;inFlight:number;reason:string}>;supply:BrainSupplyStatus|null};
const base='/api/account/owner-inference';
export function OwnerBrain({accountId,csrf,version=0,onChange}:{accountId:string;csrf:string;version?:number;onChange?:()=>void}){
 const [data,setData]=useState<State|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const alive=useRef(true),locked=useRef(false),generation=useRef(0),policyRevision=useRef<number|null>(null);
 const message=(e:unknown)=>e instanceof SocialError&&e.status===404?'主机推理服务尚未发布；现有 Session 继续使用原来源。':e instanceof Error?e.message:'接入状态暂不可用。';
 const load=useCallback(async()=>{const g=++generation.current;try{const v=await socialFetch<State>(base+'/state');if(alive.current&&g===generation.current){setData(v);setError('');const changed=policyRevision.current!==null&&policyRevision.current!==v.policy.revision;policyRevision.current=v.policy.revision;if(changed)onChange?.();}}catch(e){if(alive.current&&g===generation.current)setError(message(e));}},[accountId,onChange]);
 useEffect(()=>{alive.current=true;setData(null);setNotice('');void load();return()=>{alive.current=false;++generation.current;};},[load]);
 useEffect(()=>{void load();},[load,version]);
 useEffect(()=>{if(data?.policy.state!=='draining')return;let stopped=false;let timer:ReturnType<typeof setTimeout>;const refresh=async()=>{if(!locked.current)await load();if(!stopped)timer=setTimeout(()=>void refresh(),2000);};timer=setTimeout(()=>void refresh(),2000);return()=>{stopped=true;clearTimeout(timer);};},[data?.policy.state,load]);
 const act=async(path:string,body:unknown)=>{if(locked.current)return;locked.current=true;++generation.current;setBusy(true);setError('');try{const policy=await socialFetch<OwnerInferencePolicy>(base+path,{body,csrf});if(alive.current){++generation.current;setData(old=>old?{...old,policy}:old);setNotice('来源选择已保存。');await load();if(alive.current)onChange?.();}}catch(e){if(alive.current)setError(message(e));}finally{locked.current=false;if(alive.current)setBusy(false);}};
 const ready=!error&&!!data?.brainId&&data.supply?.available===true&&data.supply.authorized&&!!data.supply.models.length&&!!data.devices.length&&data.devices.every(d=>d.ready)&&data.policy.state==='active';
 return <article className="expert-card" aria-label={uiText('本人设备共用主机')} style={{overflowWrap:'anywhere',minWidth:0}}>
  <h3>{uiText('本人设备共用主机')}</h3>
  <p>{data?.policy.mode==='owner-brain'?uiText('本人设备使用主机推理'):data?.policy.mode==='group-pool'?uiText('当前使用 GPTgroup 共享供给'):uiText('当前保留原推理来源')}</p>
  <p>{uiText('原 Agent、Session 和工具在请求设备运行，任务上下文会发送到主机及其模型服务。仅供本人账号设备使用。')}</p>
  {error&&<p role="status">{uiText(error)}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
  {data?.policy.state==='draining'&&<p role="status">{uiText('全账号正在切换来源。等待原轮次结束及设备确认，准备完成后自动生效。')}</p>}
  {data?.supply&&<p>{data.supply.authorized?uiText('沿用主机 Codex 现有登录')+(data.supply.email?' · '+data.supply.email:''):uiText('主机现有订阅登录未就绪')}{data.supply.models.length?' · '+data.supply.models.map(m=>m.label).join('、'):''}</p>}
  {data?.supply?.reason&&<p role="status">{uiText(data.supply.reason)}</p>}
  {data?.devices.map(d=><div key={d.hostId}><small>{d.hostId} · {d.ready?uiText('已接入'):uiText('等待接入')}{d.inFlight?' · '+d.inFlight+uiText(' 项进行中'):''}</small>{d.reason&&<p>{uiText(d.reason)}</p>}</div>)}
  <div className="pool-controls">
   <button disabled={busy} onClick={()=>void load()}>{uiText('刷新接入状态')}</button>
   <button disabled={busy||!ready||data?.policy.mode==='owner-brain'} onClick={()=>data&&void act('/select',{mode:'owner-brain',brainId:data.brainId,revision:data.policy.revision})}>{uiText('使用我的主机')}</button>
   {data&&(data.policy.mode!=='personal'||data.policy.pending&&data.policy.pending.mode!=='personal')&&<button disabled={busy||data.policy.state==='draining'&&data.policy.pending?.mode==='personal'} onClick={()=>void act('/select',{mode:'personal',revision:data.policy.revision})}>{uiText('恢复原来源')}</button>}
  </div>
  <small>{uiText('使用主机已有订阅登录，无需在此额外授权；全部受管入口和主机登录就绪后可切换；中断或状态不明时不会自动重发或回退个人额度。')}</small>
 </article>;
}
