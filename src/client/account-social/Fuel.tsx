import {uiText,interfaceLanguage} from '../language';
import {useCallback,useEffect,useRef,useState} from 'react';
import {FuelGroupResources} from './FuelResources';
import type {FuelResourceMine} from '../../shared/fuel-resources';
import {OwnerBrain} from './OwnerBrain';
import type {FuelGroup,FuelRequest,FuelInvite} from '../../shared/fuel';import type {FuelAccount} from '../../shared/fuel-account';import {socialFetch,socialPath} from './client';
const errorText=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请重试。';
export function FuelAccountCard({data,error,loading,scope}:{data:FuelAccount|null;error:string;loading:boolean;scope:'local'|'head'}){return <article className="expert-card" aria-label={uiText('我的 GPT 账号')}><h3>{uiText('我的 GPT 账号')}</h3><small>{scope==='local'?uiText('本机 Codex 官方用量'):uiText('主机 Codex 官方用量')}{uiText(' · 仅自己可见')}</small>{loading&&<p role="status">{uiText('正在读取账户与用量…')}</p>}{error&&<p role="status">{uiText(error)}</p>}{data?.account?<><p>{data.account.email??uiText('已连接账号')} · {data.account.planType??uiText('套餐未提供')}</p>{data.limits.map(l=><div key={l.id}><strong>{l.name}</strong>{l.windows.map((w,i)=><p key={i}>{w.durationMins?uiText('{0} 分钟窗口', w.durationMins):uiText('用量窗口')}{uiText(' · 剩余 ')}{Number.isFinite(w.remainingPercent)?`${w.remainingPercent}%`:uiText('未提供')}{w.resetsAt?' · '+new Date(w.resetsAt).toLocaleString(interfaceLanguage())+uiText(' 重置'):''}</p>)}</div>)}{!data.limits.length&&<p>{uiText('官方额度未提供。')}</p>}{data.usageError&&<p>{uiText(data.usageError)}</p>}</>:!loading&&!error&&<p>{uiText('尚未连接 GPT 账号。')}</p>}<small>{uiText('不把用量窗口折算成可转账余额。')}</small></article>;}
function FriendSharing({group,friends,busy,onShare}:{group:FuelGroup;friends:Array<{id:string;name:string}>;busy:boolean;onShare:(id:string,enabled:boolean)=>void}){
 const [choice,setChoice]=useState('');
 const shared=new Set(group.sharedWith??[]);
 const available=friends.filter(friend=>!shared.has(friend.id));
 return <section aria-label={uiText('好友额度共享')}><h4>{uiText('共享给好友')}</h4>
  {available.length>0?<><label>{uiText('共享给好友')}<select value={available.some(f=>f.id===choice)?choice:''} onChange={e=>setChoice(e.target.value)}><option value="">{uiText('选择好友')}</option>{available.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
  <button disabled={busy||!available.some(f=>f.id===choice)} onClick={()=>onShare(choice,true)}>{uiText('共享给这位好友')}</button></>:!friends.length&&<p>{uiText('先在通讯录添加好友，再选择要共享给谁。')}</p>}
  {friends.filter(f=>shared.has(f.id)).map(f=><div className="pool-controls" key={f.id}><span>{f.name}</span><button disabled={busy} aria-label={uiText('收回对')+f.name+uiText('的共享')} onClick={()=>onShare(f.id,false)}>{uiText('收回共享')}</button></div>)}
  <small>{uiText('好友可在自己的设备上选择你已授权跨账号使用的供给。')}</small>
 </section>;
}
function Requests({group,version,csrf,refresh}:{group:FuelGroup;version:number;csrf:string;refresh:()=>void}){const [rows,setRows]=useState<FuelRequest[]>([]),[error,setError]=useState('');useEffect(()=>{let alive=true;socialFetch<FuelRequest[]>(socialPath+'/fuel/groups/'+group.id+'/requests').then(v=>{if(alive){setRows(v);setError('');}}).catch(e=>{if(alive)setError(errorText(e));});return()=>{alive=false;};},[group.id,version]);return <section aria-label={group.name+uiText('入组申请')}>{error&&<p role="alert">{uiText(error)}</p>}{rows.map(r=><div className="pool-controls" key={r.id}><span>{r.name}{uiText(' 申请加入')}</span><button onClick={()=>void socialFetch(socialPath+'/fuel/requests/'+r.id+'/answer',{body:{accept:true},csrf}).then(refresh).catch(e=>setError(errorText(e)))}>{uiText('批准 ')}{r.name}</button><button onClick={()=>void socialFetch(socialPath+'/fuel/requests/'+r.id+'/answer',{body:{accept:false},csrf}).then(refresh).catch(e=>setError(errorText(e)))}>{uiText('拒绝 ')}{r.name}</button></div>)}</section>;}
type FuelProps={initialThread?:string;accountId:string;friends:Array<{id:string;name:string}>;brainId:string|null;csrf:string;version:number;onBack:()=>void};
export function Fuel(props:FuelProps){return <FuelContent key={props.accountId} {...props}/>;}
function FuelContent({accountId,friends,brainId,csrf,version,onBack,initialThread}:FuelProps){
 const [groups,setGroups]=useState<FuelGroup[]>([]),[account,setAccount]=useState<FuelAccount|null>(null),[accountError,setAccountError]=useState(''),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[name,setName]=useState('GPTgroup'),[code,setCode]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('fuel-invite')??''),[invitations,setInvitations]=useState<Record<string,FuelInvite>>({}),[busy,setBusy]=useState(false),[tick,setTick]=useState(0);const alive=useRef(true),generation=useRef(0),pending=useRef<{id:string;name:string}|null>(null),locked=useRef(false);
 useEffect(()=>{
  const applyInvite=()=>{const code=new URLSearchParams(location.hash.slice(1)).get('fuel-invite');if(code)setCode(code);};
  window.addEventListener('hashchange',applyInvite);
  return ()=>window.removeEventListener('hashchange',applyInvite);
 },[]);
 const [mine,setMine]=useState<FuelResourceMine|null>(null),[mineError,setMineError]=useState('');
 const [showAccount,setShowAccount]=useState(false);
 const [contextDevice]=useState(()=>new URLSearchParams(location.search).get('device')??'');
 const [deviceChoice,setDeviceChoice]=useState(''),[poolChoice,setPoolChoice]=useState(''),[legacyOpen,setLegacyOpen]=useState(false);
 const contextHost=mine?.hosts.find(h=>h.id===contextDevice),device=contextHost??mine?.hosts.find(h=>h.id===deviceChoice);
 const g=poolChoice?groups.find(item=>item.poolId===poolChoice):initialThread?groups.find(item=>item.threadId===initialThread):groups.find(item=>item.chatPool)??groups[0];
 useEffect(()=>{let active=true;
  socialFetch<FuelResourceMine>(socialPath+'/fuel/resources').then(v=>{if(active){setMine(v);setMineError('');}}).catch(e=>{if(active){setMine(null);setMineError(errorText(e));}});
  return()=>{active=false;};
 },[accountId,version,tick]);
 const refreshSources=useCallback(()=>setTick(t=>t+1),[]);
 const load=useCallback(async()=>{const n=++generation.current;try{const v=await socialFetch<FuelGroup[]>(socialPath+'/fuel/groups');if(alive.current&&n===generation.current){setGroups(v);setError('');}}catch(e){if(alive.current&&n===generation.current)setError(errorText(e));}},[accountId]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;++generation.current;};},[]);
 useEffect(()=>{if(!showAccount)return;let active=true;setAccount(null);setAccountError('');setLoading(true);
  socialFetch<FuelAccount>(socialPath+'/fuel/account').then(v=>{if(active)setAccount(v);}).catch(e=>{if(active)setAccountError(errorText(e));}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[accountId,brainId,showAccount]);
 useEffect(()=>{void load();},[version,tick,load]);
 const act=async(fn:()=>Promise<unknown>)=>{if(locked.current)return;locked.current=true;setBusy(true);setError('');try{await fn();if(alive.current){await load();setTick(t=>t+1);}}catch(e){if(alive.current)setError(errorText(e));}finally{locked.current=false;if(alive.current)setBusy(false);}};
 const post=<T,>(path:string,body:unknown)=>socialFetch<T>(socialPath+'/fuel'+path,{body,csrf});
 return <div className="social-experts social-pools fuel-hall"><header className="expert-heading fuel-heading"><h2>{uiText('燃料室 LLM')}</h2><button onClick={onBack}>{uiText('返回消息')}</button>{!!(window as any).cloustraFuel?.close&&<button onClick={()=>void (window as any).cloustraFuel.close()}>{uiText('返回小镇')}</button>}</header>
 {error&&<p role="alert" className="social-error">{uiText(error)}</p>}{notice&&<p role="status" className="social-notice">{uiText(notice)}</p>}
 <section className="expert-grants" aria-label={uiText('额度来源')}>
 <div className="fuel-context"><div className="fuel-field">
 <label htmlFor="fuel-using-device">{uiText('使用额度的设备')}</label><select id="fuel-using-device" value={device?.id??''} disabled={!!contextHost} onChange={e=>setDeviceChoice(e.target.value)}><option value="">{uiText('选择本账号的设备')}</option>{mine?.hosts.map(h=><option key={h.id} value={h.id}>{h.name}</option>)}</select>
 {mineError&&<p role="alert">{uiText(mineError)}</p>}</div>
 {!!groups.length&&<div className="fuel-field"><label htmlFor="fuel-active-pool">{uiText('群聊或共享额度池')}</label><select id="fuel-active-pool" value={g?.poolId??''} onChange={e=>setPoolChoice(e.target.value)}>{!g&&<option value="">{uiText('选择群聊')}</option>}{groups.map(g=><option key={g.id} value={g.poolId}>{g.name}</option>)}</select></div>}</div>
 {g&&<article className="fuel-group" aria-label={g.name} key={g.id}><FuelGroupResources viewingDeviceId={contextHost?.id} key={accountId+':'+brainId+':'+g.poolId+':'+(device?.id??'')} mine={mine} brainId={brainId} deviceId={device?.id??''} accountId={accountId} groups={groups} group={g} csrf={csrf} version={version+tick} onChange={refreshSources}/>
 {!g.chatPool&&g.ownerAccountId===accountId&&<><FriendSharing group={g} friends={friends} busy={busy} onShare={(id,enabled)=>void act(()=>post('/groups/'+g.id+'/friend-share',{accountId:id,enabled}))}/><div className="pool-controls"><button disabled={busy} onClick={()=>void act(async()=>{const v=await post<FuelInvite>('/groups/'+g.id+'/invite',{});setInvitations(old=>({...old,[g.id]:v}));})}>{uiText('生成邀请链接和连接码')}</button><button disabled={busy} onClick={()=>void act(async()=>{await post('/groups/'+g.id+'/revoke-invite',{});setInvitations(old=>{const next={...old};delete next[g.id];return next;});})}>{uiText('撤销邀请')}</button></div>{invitations[g.id]&&<><label>{uiText('邀请连接码')}<input readOnly value={invitations[g.id].code}/></label><label>{uiText('邀请链接')}<input readOnly value={location.origin+'/social/#fuel-invite='+invitations[g.id].code}/></label><small>{uiText('有效 7 天；重新生成后旧邀请失效。加入须创建者批准。')}</small></>}<Requests group={g} version={version+tick} csrf={csrf} refresh={()=>{setTick(t=>t+1);void load();}}/></>}
 </article>}{!g&&<FuelGroupResources viewingDeviceId={contextHost?.id} key={accountId+':'+brainId+':'+(device?.id??'')} accountId={accountId} brainId={brainId} deviceId={device?.id??''} groups={groups} mine={mine} csrf={csrf} version={version+tick} onChange={refreshSources}/>} {!groups.length&&<p className="social-muted">{uiText('加入群聊后，这里会自动显示同名额度池。')}</p>}</section>
 <details className="expert-card" onToggle={e=>setShowAccount(e.currentTarget.open)}><summary>{uiText('查看主机 Codex 用量')}</summary>{showAccount&&<FuelAccountCard data={account} error={accountError} loading={loading} scope="head"/>}</details>
 <details className="expert-card" open={new URLSearchParams(location.hash.slice(1)).has('fuel-invite')||undefined}><summary>{uiText('管理旧额度池与邀请')}</summary>
 <div className="expert-grants"><form className="expert-card" onSubmit={e=>{e.preventDefault();void act(async()=>{if(pending.current?.name!==name.trim())pending.current={id:crypto.randomUUID(),name:name.trim()};await post('/groups',pending.current);pending.current=null;setNotice('GPTgroup 已创建，供给仍需接入验证。');});}}><h3>{uiText('新建 GPTgroup')}</h3><label>{uiText('GPTgroup 名称')}<input value={name} onChange={e=>setName(e.target.value)} maxLength={80} required/></label><button disabled={busy||!name.trim()}>{uiText('创建 GPTgroup')}</button><small>{uiText('使用自己的 Agent，群供给验证通过后才可供任务使用。')}</small></form>
 <form className="expert-card" onSubmit={e=>{e.preventDefault();void act(async()=>{const r=await post<{name:string}>('/join',{code});setNotice('已申请加入 '+r.name+'，等待创建者批准。');});}}><h3>{uiText('连接 GPTgroup')}</h3><label>{uiText('连接码')}<input value={code} onChange={e=>setCode(e.target.value)} maxLength={80} autoComplete="off" required/></label><button disabled={busy||!code.trim()}>{uiText('申请加入 GPTgroup')}</button><small>{uiText('链接和连接码只用于申请，不能读取账号密钥或直接消耗额度。')}</small></form></div>
 </details><details className="expert-card" onToggle={e=>setLegacyOpen(e.currentTarget.open)}><summary>{uiText('旧版全账号主机设置')}</summary>{legacyOpen&&<OwnerBrain key={accountId} accountId={accountId} csrf={csrf} version={version+tick} onChange={refreshSources}/>}</details></div>;
}
