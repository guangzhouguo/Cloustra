import {uiText,interfaceLanguage} from './language';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {errorText,getAccessMode} from './api';
import {assertCredentialKeeper,controlCatalog,controlRequest,credentialMutate,readCredentialTerminal,unlockCredentialTerminal} from './credential-control-api';
import {credentialRequest,KeeperClaimRequired} from './credential-vault-api';
import {keyringConnection} from './web-passwords/connection';
import {PersonalKeyringPanel} from './web-passwords/PersonalKeyring';
import type {CredentialCatalog,CredentialSummary,CredentialUse} from '../shared/credential-vault';
import type {ControlCatalog} from '../shared/credential-control';
import type {ButlerSettings} from '../shared/types';
import {useMobileAccess} from './MobileAccess';
import './credential-vault.css';

const VaultModel=lazy(()=>import('./VaultModel').then(m=>({default:m.VaultModel})));

type Owner=Awaited<ReturnType<typeof keyringConnection>>;

export function CredentialVault({onSaved,settings,modelOnly,onClose}:{
 settings?:ButlerSettings;onSaved?:()=>Promise<unknown>;modelOnly?:boolean;onClose?:()=>void;
}={}){
 const [revision,setRevision]=useState(0);
 const access=useMobileAccess();
 if(modelOnly){
  if(!onClose||access.scope==='collaboration-rooms'||getAccessMode()==='remote')return null;
  const editor=<VaultModel settings={settings} close={onClose} saved={()=>{void onSaved?.().catch(()=>{})}}/>;
  if(typeof window!=='undefined'&&window.cloustraKeyringOverlay)return editor;
  return <Suspense fallback={<p role="status">{uiText('正在读取模型设置…')}</p>}>{editor}</Suspense>;
 }
 return <div className="credential-vault">
  <PersonalKeyringPanel onChanged={async()=>setRevision(n=>n+1)} tools={owner=>owner.devices?.remote?<BrainUsage owner={owner}/>:
    'deviceSsh' in owner&&owner.deviceSsh?<><BrainUsage owner={owner} localSsh/><BrainUsage owner={owner}/></>:<Usage key={revision}/>}/>
 </div>;
}

const displayTarget=(r:CredentialSummary)=>r.kind==='ssh'?r.account+'@'+r.host+':'+r.port:
 r.provider==='github'?'GitHub · '+r.resource:'DeepSeek · 模型列表';

function useCatalog(){
 const [catalog,setCatalog]=useState<CredentialCatalog>();
 const [control,setControl]=useState<ControlCatalog>();
 const [claim,setClaim]=useState('');
 const [notice,setNotice]=useState('');
 const [problem,setProblem]=useState('');
 const [pending,setPending]=useState(false);
 const controller=useRef<AbortController|null>(null);
 const busy=useRef(false);
 const local=getAccessMode()==='local';

 const refresh=async(signal:AbortSignal)=>{
  setProblem('');
  try{
   const value=await credentialRequest<CredentialCatalog>('personal-list',undefined,signal);
   if(value.keeperVerified!==true||!Array.isArray(value.records)||!Array.isArray(value.personalIds)||!Array.isArray(value.usage))
    throw Error('无法确认当前主机的身份，请切换到账号主机并更新云舱。');
   if(signal.aborted)return;
   setCatalog(value);setClaim('');
   try{
    const result=await controlCatalog();
    if(!signal.aborted)setControl(result);
   }catch(cause){
    if(!signal.aborted){setControl(undefined);setProblem(errorText(cause));}
   }
  }catch(cause){
   if(signal.aborted)return;
   setCatalog(undefined);setControl(undefined);
   if(local&&cause instanceof KeeperClaimRequired)setClaim(cause.digest);
   else{setClaim('');setProblem(errorText(cause));}
  }
 };
 useEffect(()=>{
  const request=new AbortController();
  controller.current=request;
  void refresh(request.signal);
  return ()=>request.abort();
 },[local]);

 const run=async(work?:(signal:AbortSignal)=>Promise<string|undefined>)=>{
  const signal=controller.current?.signal;
  if(busy.current||!signal||signal.aborted)return;
  busy.current=true;setPending(true);setProblem('');setNotice('');
  try{
   const message=await work?.(signal);
   if(signal.aborted||(work&&!message))return;
   await refresh(signal);
   if(!signal.aborted&&message)setNotice(message);
  }catch(cause){
   if(catalog&&!signal.aborted)await refresh(signal);
   if(!signal.aborted)setProblem(errorText(cause));
  }finally{
   busy.current=false;if(!signal.aborted)setPending(false);
  }
 };
 const claimVault=()=>run(async signal=>{
  if(!local||!claim)return;
  const account=await keyringConnection().catch(()=>{throw Error('请在主机的云舱桌面工作台登录本人账号后重试。');});
  await assertCredentialKeeper(account.binding,claim);
  if(!account.owner)throw Error('未确认账号，请重新登录。');
  if(signal.aborted||document.hidden)return;
  if(!window.confirm(uiText('将这台主机的凭据库绑定至云舱账号「{0}」？请确认旧凭据属于你。原有终端的信任将失效。',account.owner)))return;
  await account.verify();
  if(signal.aborted||document.hidden)return;
  const result=await credentialRequest<{claimed:boolean}>('claim',{keeperDigest:claim},signal);
  if(result.claimed!==true)throw Error('未确认绑定，请重新核对。');
  return '已绑定到当前主机。';
 });
 return {catalog,control,claim,claimVault,notice,problem,pending,run,local};
}

function ConfirmKeeper({claimVault,pending}:Pick<ReturnType<typeof useCatalog>,'claimVault'|'pending'>){
 return <>
  <p>{uiText('首次使用主机凭据库需要本人确认归属。请先核对当前的云舱账号。')}</p>
  <button type="button" className="button" disabled={pending} onClick={()=>void claimVault()}>{uiText('核对账号并启用')}</button>
 </>;
}

const auditLabels:Record<string,string>={
 'personal-link':'关联个人密码串','personal-unlink':'撤销密码串关联',claim:'绑定主机','approve-device':'批准终端',
 'revoke-device':'撤销终端',enroll:'登记终端',request:'申请使用',execute:'执行操作',decide:'审批',revoke:'撤销授权',
 agent:'修改代用权限','provision-save':'保存主机凭据',remove:'删除主机凭据',pause:'暂停代用',resume:'恢复代用',
 success:'成功',pending:'待审批',denied:'已拒绝',deny:'已拒绝',once:'仅本次',session:'限时授权',started:'已开始',
 failed:'失败',uncertain:'未确认'
};
const pausePrompt=(paused:boolean)=>paused?
 uiText('暂停本机 SSH、服务凭据代用和助手解锁？待审批和已授权的请求都会失效。已开始的操作可能继续。'):
 uiText('恢复主机代用？之前的逐次和限时授权仍然失效。已开启的助手解锁将恢复。');

function UsageRows({usage,recordName}:{usage:CredentialUse[];recordName:(id:string)=>string}){
 return <section className="credential-usage">
   <p>{uiText('记录仅包含时间、凭据、操作和结果。密码、命令与输出不会写入记录。')}</p>
   {!usage.length&&<p>{uiText('暂无本机使用记录。')}</p>}
   {usage.map(use=><div key={use.id}>
    <time>{new Date(use.at).toLocaleString(interfaceLanguage())}</time>
    <span>{use.credentialId==='mac-login'?uiText('当前主机解锁'):recordName(use.credentialId)}</span>
    <span>{use.operation==='sudo-run'?uiText('Linux sudo'):use.operation==='ssh-run'?uiText('SSH 调用'):use.operation==='api-read'?uiText('API 读取'):uiText('主机解锁')} · {use.outcome==='success'?uiText('成功'):uiText('未确认')}</span>
   </div>)}
  </section>;
}

// An overlay is rendered locally but represents the selected account. It must
// never send a request to the local viewer's /api/credentials.
function BrainUsage({owner,localSsh=false}:{owner:Owner;localSsh?:boolean}){
 const [rows,setRows]=useState<CredentialUse[]|null>();
 useEffect(()=>{
  let live=true;
  void (async()=>{
   try{
    await owner.verify();
    const reply=localSsh&&'deviceSsh' in owner?await owner.deviceSsh?.request('usage',{}):await owner.agentAccess({action:'usage'});
    await owner.verify();
    if(!reply||typeof reply!=='object'||!('usage' in reply)||!Array.isArray(reply.usage))throw Error();
    if(live)setRows(reply.usage);
   }catch{if(live)setRows(null);}
  })();
  return ()=>{live=false;};
 },[owner,localSsh]);
 return <section className="vault-tool" aria-label={uiText('使用记录')}>
  <h3>{localSsh?uiText('本机 SSH 使用记录'):<>{uiText('主机使用记录')} · {owner.devices?.brain}</>}</h3>
  {rows===undefined?<p role="status">{uiText('正在读取使用记录…')}</p>:rows===null?
    <p role="alert">{localSsh?uiText('无法读取本机 SSH 使用记录。'):uiText('无法读取主机使用记录，请确认主机在线并已更新。')}</p>:
    <UsageRows usage={rows} recordName={()=>uiText('个人密码串')}/>}
 </section>;
}

function Usage(){
 const {catalog,control,claim,claimVault,problem,notice,pending,run,local}=useCatalog();
 const manager=control?.device?.status==='trusted'&&control.device.role==='manager';
 const recordName=(id:string)=>catalog?.records.find(r=>r.id===id)?.name??uiText('未载入或已删除凭据');
 const pause=()=>{
  if(!local||!control?.local||control.paused===undefined)return;
  const paused=!control.paused;
  if(!window.confirm(pausePrompt(paused)))return;
  void run(async()=>{
   const value=await controlRequest<{paused:boolean}>('/pause-local',{paused});
   if(value.paused!==paused)throw Error('未确认主机代用状态，请刷新记录。');
   return paused?'已暂停主机代用。':'已恢复主机代用。';
  });
 };
 return <section className="vault-tool" aria-label={uiText('使用记录')}>
  <div className="vault-heading">
   <h3>{uiText('主机使用记录')}</h3>
   <button type="button" className="button" disabled={pending||(!control&&!problem)} onClick={()=>void run()}>{uiText('刷新记录')}</button>
  </div>
  {claim&&<ConfirmKeeper claimVault={claimVault} pending={pending}/>}
  {local&&control?.local&&control.paused!==undefined&&
   <button type="button" className="button" disabled={pending} onClick={pause}>{control.paused?uiText('恢复主机代用'):uiText('暂停主机代用')}</button>}
  {manager&&control&&catalog&&<LegacyRevocation catalog={catalog} control={control} pending={pending} run={run}/>}
  {notice&&<p role="status">{uiText(notice)}</p>}
  {problem&&<p role="alert">{uiText(problem)}</p>}
  {!claim&&!control&&!problem&&<p role="status">{uiText('正在读取使用记录…')}</p>}
  {catalog&&<UsageRows usage={catalog.usage} recordName={recordName}/>}
  {control&&(control.local||manager)&&<section className="credential-usage">
   <h3>{uiText('跨设备使用记录')}</h3>
   {!control.audit.length&&<p>{uiText('暂无跨设备记录。')}</p>}
   {control.audit.map(a=><div key={a.id}>
    <time>{new Date(a.at).toLocaleString(interfaceLanguage())}</time>
    <span>{control.devices.find(d=>d.id===a.deviceId)?.name??uiText('主机')} · {Object.hasOwn(auditLabels,a.action)?uiText(auditLabels[a.action]):a.action}
     {a.credentialId&&' · '+recordName(a.credentialId)}
     {a.projectId&&uiText(' · 项目 ')+a.projectId.slice(0,8)}{a.sessionId&&uiText(' · 会话 ')+a.sessionId.slice(0,8)}</span>
    <span>{Object.hasOwn(auditLabels,a.outcome)?uiText(auditLabels[a.outcome]):a.outcome}</span>
   </div>)}
  </section>}
 </section>;
}

// Only existing trusted devices can sign revocations. There is no enrollment,
// grant or approval path in this interface.
type LegacyAction='personal-unlink'|'revoke-device'|'revoke'|'pause';
function LegacyRevocation({catalog,control,pending,run}:{
 catalog:CredentialCatalog;control:ControlCatalog;pending:boolean;run:ReturnType<typeof useCatalog>['run'];
}){
 const input=useRef<HTMLInputElement>(null);
 const act=(action:LegacyAction,body:unknown,prompt:string)=>{
  if(!input.current?.reportValidity()||!window.confirm(prompt))return;
  const password=input.current.value;
  input.current.value='';
  void run(async signal=>{
   const check=()=>{
    if(signal.aborted||document.hidden||!input.current?.closest('details')?.open||
      readCredentialTerminal()?.deviceId!==control.device?.id)throw Error('请刷新后重新核对旧授权。');
   };
   check();
   const owner=await keyringConnection();
   await assertCredentialKeeper(owner.binding,control.keeperDigest);
   check();
   const key=await unlockCredentialTerminal(password);
   check();
   const result=await credentialMutate<{removed?:boolean;updated?:boolean;paused?:boolean}>(action,body,key,async()=>{
    await owner.verify();check();
   });
   if(action==='pause'){
    if(result.paused!==!control.paused)throw Error('未确认主机代用状态，请刷新记录。');
    return result.paused?'已暂停主机代用。':'已恢复主机代用。';
   }
   if(action==='personal-unlink'?!result.removed:!result.updated)throw Error('未确认撤销结果，请刷新记录。');
   return '已撤销旧授权。';
  });
 };
 return <details className="vault-revoke" onToggle={e=>{if(!e.currentTarget.open&&input.current)input.current.value='';}}>
  <summary>{uiText('撤销旧授权')}</summary>
  <label>{uiText('原终端管理口令')}<input ref={input} required type="password" maxLength={128} autoComplete="off" disabled={pending}/></label>
  {!control.local&&control.paused!==undefined&&<button type="button" className="button" disabled={pending}
   onClick={()=>act('pause',{paused:!control.paused},pausePrompt(!control.paused))}>{control.paused?uiText('恢复主机代用'):uiText('暂停主机代用')}</button>}
  {catalog.records.filter(r=>catalog.personalIds?.includes(r.id)).map(r=>
   <button type="button" className="button" key={r.id} disabled={pending}
    onClick={()=>act('personal-unlink',{id:r.id},uiText('撤销「{0}」的旧授权？保留个人密码串原记录。',r.name))}>{uiText('撤销代用 ')}{r.name} · {displayTarget(r)}</button>)}
  {control.requests.filter(r=>r.status==='pending'||r.status==='approved').map(r=>
   <button type="button" className="button" key={r.id} disabled={pending}
    onClick={()=>act('revoke',{requestId:r.id},uiText('撤销 {0} 对「{1}」的本次请求？',r.deviceName,r.credentialName))}>{uiText('撤销请求 ')}{r.deviceName} · {r.credentialName} · {new Date(r.createdAt).toLocaleString(interfaceLanguage())}</button>)}
  {control.devices.filter(d=>d.status==='trusted').map(d=>
   <button type="button" className="button" key={d.id} disabled={pending}
    onClick={()=>act('revoke-device',{deviceId:d.id},uiText('撤销「{0}」及其签发的旧授权？撤销后无法在这里重新授权。',d.name))}>{uiText('撤销终端 ')}{d.name}{d.id===control.device?.id?uiText('（本机）'):''}</button>)}
 </details>;
}
