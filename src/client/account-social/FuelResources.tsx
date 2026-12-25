import {uiText} from '../language';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {FuelGroup} from '../../shared/fuel';
import type {FuelResource,FuelResourceGrant,FuelResourceMine,FuelResourceView} from '../../shared/fuel-resources';
import type {FuelUsageSummary} from '../../shared/group-inference';
import type {OwnerInferencePolicy} from '../../shared/brain-inference';
import {SocialError,socialFetch,socialPath} from './client';
import {Icon,type IconName} from '../icons';

type State={
 resources:FuelResourceView[];
 poolUnreadable?:true;
 usage?:{used:FuelUsageSummary;contributed:FuelUsageSummary};
 source:{sharedHostRouting?:boolean;targets?:Array<{providerAccountId:string;brainId:string;ready:boolean}>;application?:'applied'|'offline'|'periodic'|'syncing';transition?:{phase:'shared-calls'|'offline'|'device';count?:number};inherited?:boolean;deviceId?:string|null;brainId?:string|null;policy:OwnerInferencePolicy|null;ready?:boolean;selectable?:boolean;reason?:string};
};
type Props={viewingDeviceId?:string;accountId:string;brainId:string|null;deviceId:string;group?:FuelGroup;groups:FuelGroup[];mine:FuelResourceMine|null;csrf:string;version:number;onChange:()=>void};
const message=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请刷新核对。';
function Usage({name,value}:{name:string;value:FuelUsageSummary}){return <p>{uiText(name)}{uiText('：')}{value.requests}{uiText(' 次请求 · 输入 ')}{value.inputTokens}{uiText(' / 输出 ')}{value.outputTokens}{uiText(' tokens · 其中缓存输入 ')}{value.cachedInputTokens}{value.unknown>0&&uiText(' · {0} 次用量待核对', value.unknown)}</p>;}

type ContributionState=FuelResourceGrant['state'];
function ChatContributions({group,accountId,brainId,onHead,views,busy,change,access,targets,selectedProvider,useProvider}:{
 group:FuelGroup;accountId:string;brainId:string|null;onHead:boolean;views:FuelResourceView[];busy:boolean;
 change:(state:ContributionState,views:FuelResourceView[])=>void;
 access:(resource:FuelResource,on:boolean)=>void;
 targets?:State['source']['targets'];selectedProvider?:string;useProvider?:(accountId:string)=>void;
}){
 const accounts=new Map<string,FuelResourceView[]>();
 for(const view of views){
  const owner=view.resource.ownerAccountId;
  const existing=accounts.get(owner);
  if(existing)existing.push(view);else accounts.set(owner,[view]);
 }
 const own=accounts.get(accountId)??[];
 const fromHead=own.filter(v=>v.resource.hostId===brainId&&v.grant.state!=='revoked');
 const joinOrResume=fromHead.length===0?'加入供给顺序':
  fromHead.some(v=>v.requiresReauthorization)?'重新加入供给顺序':
  fromHead.some(v=>v.grant.state==='paused')?'开启我的供给':null;
 const subscriptions=fromHead.filter(v=>v.resource.kind==='owner-subscription');
 // A prior login on the same head can also leave a historical resource.
 const availableSubscriptions=subscriptions.filter(v=>v.status==='available');
 const currentSubscriptions=availableSubscriptions.length?availableSubscriptions:subscriptions;
 const subscription=currentSubscriptions.length===1?currentSubscriptions[0].resource:undefined;
 const controls=!group.sharedByFriend&&(onHead?<div className="pool-controls">
  {joinOrResume&&<button disabled={busy||!brainId} onClick={()=>change('enabled',own)}>{uiText(joinOrResume)}</button>}
  {own.some(v=>v.grant.state==='enabled')&&<button disabled={busy} onClick={()=>change('paused',own)}>{uiText('暂停我的供给')}</button>}
  {own.some(v=>v.grant.state!=='revoked')&&<button disabled={busy} onClick={()=>change('revoked',own)}>{uiText('撤回我的供给')}</button>}
  {subscription&&<label className="fuel-member-access">
   <input type="checkbox" checked={subscription.memberAccess===true} disabled={busy} onChange={e=>access(subscription,e.target.checked)}/>{uiText('允许其他成员使用这份订阅额度')}</label>}
  {currentSubscriptions.length>1&&<small>{uiText('当前主机的订阅来源暂时无法区分。')}</small>}
 </div>:<small>{brainId?uiText('请在本账号指定的主机上管理贡献。'):uiText('贡献前请先在账号设置中指定主机。')}</small>);
 return <section className="fuel-chat-contributions"><h4>{uiText('贡献账号')}</h4>
  {accounts.size>0?<ol role="list" aria-label={uiText('贡献账号')}>{Array.from(accounts,([id,resources])=>{
   const member=group.members.find(m=>m.id===id);
   const target=targets?.find(t=>t.providerAccountId===id);
   const status=target?(target.ready?'已开启':'主机待更新'):resources.some(v=>v.status==='available')?'可用':
    resources.every(v=>v.status==='revoked')?'已撤回':
    resources.every(v=>v.status==='revoked'||v.status==='paused')?'已暂停':'暂不可用';
   return <li key={id}><strong>{member?.name??uiText('已退出成员')}{id===accountId&&uiText('（我）')}</strong>
    <span className="fuel-account-status" data-available={status==='可用'}>{uiText(status)}</span>
    {target&&<button disabled={busy||!target.ready||selectedProvider===id} onClick={()=>useProvider?.(id)}>{selectedProvider===id?uiText('正在使用'):uiText('使用此成员额度')}</button>}
    {id===accountId&&controls}
   </li>;
  })}</ol>:<p>{uiText('暂无成员贡献额度。')}</p>}
  {!own.length&&controls}
 </section>;
}

/** The parent keys this form by account, pool and device. */
export function FuelGroupResources({accountId,brainId,viewingDeviceId,deviceId,group,groups,mine,csrf,version,onChange}:Props){
 const [data,setData]=useState<State|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const alive=useRef(true),generation=useRef(0),locked=useRef(false);
 const base=socialPath+'/fuel',pool=group?base+'/pools/'+group.poolId:null;
 const load=useCallback(async()=>{
  const n=++generation.current;
  try{
   const query=deviceId?'?device='+encodeURIComponent(deviceId):'';
   if(!pool&&!deviceId)return;
   let v:State;
   let poolError='';
   if(pool){
    try{v=await socialFetch<State>(pool+query);}
    catch(cause){
     if(!deviceId)throw cause;
     poolError=message(cause);
     v={resources:[],poolUnreadable:true,source:await socialFetch<State['source']>(socialPath+'/inference-policy'+query)};
    }
   }else v={resources:[],source:await socialFetch<State['source']>(socialPath+'/inference-policy'+query)};
   if(alive.current&&n===generation.current){setData(v);setError(poolError);}
  }catch(e){if(alive.current&&n===generation.current){
   setData(last=>last?{...last,poolUnreadable:true}:last);setError(message(e));
  }}
 },[pool,deviceId]);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;++generation.current;};},[]);
 useEffect(()=>{if(!locked.current)void load();},[load,version]);
 const deviceState=!!deviceId&&deviceId===data?.source.deviceId;
 const policy=deviceState?data?.source.policy:null;
 const selectedPool=policy?.sharedHost?.poolId??policy?.poolId;
 const current=(policy?.mode==='group-pool'||!!policy?.sharedHost)&&selectedPool===group?.poolId;
 const waiting=policy?.state==='draining',target=waiting&&policy?.pending?.mode==='group-pool'&&policy.pending.poolId===group?.poolId;
 const head=mine?.hosts.find(h=>h.id===brainId);
 const registered=data?.resources.find(v=>v.resource.kind==='owner-subscription'&&v.resource.ownerAccountId===accountId&&v.resource.hostId===brainId);
 const ownerResource=mine?.resources.find(r=>r.kind==='owner-subscription'&&r.hostId===brainId);
 const awaitingSupply=!!registered&&registered.grant.state==='enabled'&&(!data?.source.ready||registered.status!=='available');
 const watchingChat=group?.chatPool&&(current||!!data?.resources.length);
 const refreshAfter=waiting||deviceState&&data?.source.application==='syncing'?3000:watchingChat||deviceState&&awaitingSupply?10000:0;
 useEffect(()=>{
  if(!refreshAfter)return;
  let stopped=false,timer:ReturnType<typeof setTimeout>;
  const refresh=async()=>{if(!locked.current&&document.visibilityState==='visible')await load();if(!stopped)timer=setTimeout(()=>void refresh(),refreshAfter);};
  timer=setTimeout(()=>void refresh(),refreshAfter);
  return()=>{stopped=true;clearTimeout(timer);};
 },[load,refreshAfter]);
 const act=async(fn:()=>Promise<unknown>,sourceChange=false)=>{
  if(locked.current)return;locked.current=true;++generation.current;setBusy(true);setError('');
  try{await fn();if(alive.current){if(sourceChange)void load();else{await load();if(alive.current)onChange();}}}
  catch(e){if(alive.current)setError(message(e));}
  finally{locked.current=false;if(alive.current)setBusy(false);}
 };
 const select=async(mode:'group-pool'|'personal'|'owner-brain',providerAccountId?:string)=>{
  if(!deviceState||!policy||!data||mode==='group-pool'&&!group)throw Error('请先选择使用额度的设备。');
  const provider=providerAccountId??(current?policy.sharedHost?.providerAccountId:undefined)??data.source.targets?.find(t=>t.ready)?.providerAccountId;
  const selection=mode==='group-pool'?{mode,poolId:group!.poolId,...data.source.sharedHostRouting?{providerAccountId:provider}:data.source.brainId?{brainId:data.source.brainId}:{}}:{mode};
  const result=await socialFetch<OwnerInferencePolicy>(socialPath+'/inference-policy',{csrf,body:{...selection,deviceId,revision:policy.revision}});
  if(alive.current){++generation.current;setData(old=>old?{...old,source:{...old.source,policy:result,inherited:false,application:result.state==='active'?'syncing':undefined,ready:false}}:old);}
 };
 const setMemberAccess=async(resource:FuelResource,on:boolean)=>{
  await socialFetch(base+'/resources/'+resource.id+'/manage',{csrf,body:{revision:resource.revision,label:resource.label,concurrency:resource.concurrency,memberAccess:on}});
 };
 const changeContribution=async(state:ContributionState,views:FuelResourceView[])=>{
  const grants=views.map(v=>({resourceId:v.resource.id,revision:v.grant.revision}));
  try{await socialFetch(pool+'/contribution',{csrf,body:{state,grants}});}
  catch(e){if(e instanceof SocialError&&e.status===409&&alive.current)await load();throw e;}
 };
 const sameSelection=current&&(!!policy?.sharedHost||(policy?.brainId??null)===(data?.source.brainId??null));
 const poolName=(id:string|undefined)=>groups.find(g=>g.poolId===id)?.name??uiText('已退出的额度池');
 const explicitLocal=policy?.mode==='personal'&&data?.source.inherited===false;
 const usingHost=policy?.mode==='owner-brain'&&!policy.sharedHost&&policy.brainId===brainId;
 const sourceName=(mode:string|undefined,id:string|undefined)=>mode==='personal'?uiText('本机额度'):mode==='owner-brain'&&!id?uiText('主机额度'):uiText('群聊额度池')+' · '+poolName(id);
 const application=data?.source.application;
 const selectionSaved=policy?.state==='active'&&data?.source.inherited===false&&!!application&&application!=='applied';
 const supplyWaiting=current&&group?.chatPool&&!data?.resources.some(r=>r.grant.state==='enabled');
 const savedStatus=selectionSaved&&policy?uiText('已选择{0}。',sourceName(policy.mode,selectedPool))+
  (application==='offline'?uiText('设备恢复连接后应用。'):application==='periodic'?uiText('此版本的设备按周期同步。'):uiText('正在通知设备。'))+
  (supplyWaiting?uiText('等待成员贡献额度。'):''):'';
 const status=!deviceId?uiText('请选择使用额度的设备。'):!data?(error?uiText('无法读取这台设备的额度来源。'):uiText('正在读取额度来源…')):!deviceState?uiText('当前网关尚未提供此设备的额度池状态。'):
  waiting&&policy?.pending?uiText('正在切换到{0}。',sourceName(policy.pending.mode,policy.pending.sharedHost?.poolId??policy.pending.poolId))+(data.source.transition?.phase==='shared-calls'?uiText('等待此设备的 {0} 笔共享调用结束。',data.source.transition.count):data.source.transition?.phase==='offline'?uiText('等待设备重新连接。'):uiText('等待设备同步。')):
  savedStatus?savedStatus:current&&!data.source.ready?uiText('此设备已选择 {0}，供给暂不可用。',poolName(selectedPool))+uiText(data.source.reason??''):
  policy?uiText('当前使用{0}。',sourceName(policy.mode,selectedPool)):uiText('尚未读取到此设备的额度来源。');
 const poolDetail=!group?uiText('尚未加入群聊'):waiting||!data||data.poolUnreadable||data.source.ready?group.name:
  group.name+' · '+(data.source.selectable&&!data.resources.some(v=>v.grant.state==='enabled')?uiText('等待成员贡献额度'):uiText(data.source.reason||'暂不可用'));
 const options:Array<{mode:'personal'|'owner-brain'|'group-pool';title:string;detail:string;icon:IconName;selected:boolean;disabled:boolean}>=[
  {mode:'personal',title:'本机额度',detail:uiText('使用本机 Codex 登录'),icon:'computer',selected:policy?.mode==='personal',disabled:!waiting&&explicitLocal},
  {mode:'owner-brain',title:'云端主机额度',detail:group?.chatPool&&brainId?uiText('使用本账号指定的主机'):head?.name??uiText('尚未设置主机'),icon:'cloud',selected:usingHost,disabled:!brainId||waiting||usingHost},
  {mode:'group-pool',title:'群聊额度池',detail:poolDetail,icon:'chat',selected:sameSelection,disabled:data?.poolUnreadable||waiting||!group||!deviceState||!(data?.source.selectable??data?.source.ready)||sameSelection},
 ];
 return <section className="fuel-resources" aria-label={group?group.name+uiText('共享资源'):uiText('设备推理来源')}>
  <section className="fuel-routing"><header><h3>{uiText('额度来源')}</h3><button className="fuel-refresh" disabled={busy} aria-label={uiText('刷新共享状态')} onClick={()=>void load()}><Icon name="refresh" size={15}/>{uiText('刷新')}</button></header>
  <p className="fuel-caption">{uiText('这台设备的普通会话使用所选来源，协作楼会话使用云端主机。')}</p>
  <div className="fuel-source-choices" role="group" aria-label={uiText('这台设备的额度来源')}>
   {options.map(o=>{
    const switching=!!waiting&&policy?.pending?.mode===o.mode&&(o.mode!=='group-pool'||target);
    return <button key={o.mode} aria-label={o.mode==='owner-brain'?uiText('主机额度'):uiText(o.title)} aria-pressed={o.selected} data-pending={switching}
      disabled={busy||!policy||o.disabled||switching} onClick={()=>void act(()=>select(o.mode),true)}>
      <Icon name={o.icon} size={22}/><strong>{uiText(o.title)}</strong><small>{o.detail}</small>
      {switching?<span className="fuel-mark">{uiText('切换中')}</span>:o.selected?<span className="fuel-mark">{selectionSaved||o.mode==='group-pool'&&!data?.source.ready?uiText('已选择'):uiText('使用中')}</span>:null}
    </button>;
   })}
  </div>

  <p className="fuel-status" role="status" data-pending={!!waiting}><span aria-hidden="true"/>{status}</p>
  {error&&<p role="alert" className="social-error">{uiText(error)}</p>}
  </section>
  {group&&<><div className="fuel-pool-heading"><h3>{group.name}</h3><small>{group.sharedByFriend?uiText('好友共享'):group.members.length+uiText(' 位成员')} · GPT</small></div>{group.sharedByFriend&&data&&!data.resources.length&&<p>{uiText('好友已共享此池，目前还没有可供此账号使用的模型来源。')}</p>}
  {data&&!data.poolUnreadable&&<ChatContributions onHead={!!brainId&&viewingDeviceId===brainId} group={group} accountId={accountId} brainId={brainId} views={data.resources} busy={busy} targets={data.source.targets} selectedProvider={current?policy?.sharedHost?.providerAccountId:undefined} useProvider={id=>void act(()=>select('group-pool',id),true)} change={(state,views)=>void act(()=>changeContribution(state,views))} access={(resource,on)=>void act(()=>setMemberAccess(resource,on))}/>}
  <small>{uiText('任务上下文会发送到供给主机及其模型服务。原 Agent、文件和工具留在使用设备。')}</small>
  {data?.usage&&<details className="fuel-usage"><summary>{uiText('群池用量')}</summary><Usage name="我使用的供给" value={data.usage.used}/><Usage name="我贡献的供给" value={data.usage.contributed}/></details>}</>}
 </section>;
}
