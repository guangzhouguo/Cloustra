import {useEffect,useId,useState,type ReactNode} from 'react';
import {appIsForeground} from './app-surface-visibility';
import {apiGet,apiPost,getAccessSignal,isLocalContentAccess,isLoopbackPage} from './api';
import {useMobileAccess} from './MobileAccess';
import {isAgentWritable} from '../shared/agent-connection';
import {useAgentReadiness,useHostRechecking} from './host-readiness';
import type {ManagedSessionDriver} from './session-drivers';
import {uiText} from './language';
import {Icon} from './icons';

export function useAgentConnection(driver?:ManagedSessionDriver,active=true){
 const {source,connection,verified,busy:connecting,enabled,load}=useAgentReadiness(driver,active);
 // A resume connection can continue the original chat without sharing a
 // desktop window. Native creation is a separate, explicit capability.
 const ready=enabled&&isAgentWritable(connection);
 const resume=ready&&connection?.desktop==='resume';
 const canCreate=ready&&(!resume||connection?.canCreate===true);
 const history=enabled&&connection?.desktop==='history';
 const hint=connection?.antigravityFolderMismatch?uiText('项目文件夹和当前连接的文件夹不同。请在主机的 Antigravity → Automations → Cloustra 中核对工作区。'):
   history&&connection?.hasHistory===false&&driver?uiText('没有可关联的 {0} 会话。',driver.name):
   history?uiText('可查看已有会话。'):resume&&driver?uiText('继续原会话。请勿同时在 {0} 中发送消息。',driver.name):undefined;
 const firstMessage=resume&&canCreate&&driver?uiText('发送第一条消息后，会话会保存到 {0}。',driver.name):undefined;
 const busy=enabled&&!!source&&!connection;
 return {connection,verified,ready,resume,canCreate,history,hint,firstMessage,busy,connecting,enabled,load};
}
function BrowserChoice({checked,disabled,onChange}:{checked:boolean;disabled?:boolean;onChange:(value:boolean)=>void}){
 return <label className="button-row">
  <input type="checkbox" checked={checked} disabled={disabled} onChange={event=>onChange(event.currentTarget.checked)}/>
  {uiText('同时接入云舱浏览器')}
 </label>;
}
function browserSettings(){
 return uiText('已有项目请在 Antigravity 的 Cloustra 项目 → Permission Settings → MCP tools → Open 中审核 cloustra_browser 工具。');
}
type Registration={registered:boolean;opened?:boolean;roomFolder?:boolean;existingFolder?:boolean;browserReview?:'requested'|'existing-project'|'configured'};
type RegistrationState={signal:AbortSignal;projectId?:string;result:'creating'|'error'|Registration};
export function AntigravityRegistration({onReturn,disabled,projectId,showGlossary}:{onReturn:()=>void;disabled?:boolean;projectId?:string;showGlossary?:boolean}){
 const {mode}=useMobileAccess();
 const local=mode==='local'&&isLocalContentAccess()&&isLoopbackPage();
 const signal=getAccessSignal();
 const [choice,select]=useState<{signal:AbortSignal;projectId?:string}>();
 const browser=choice?.signal===signal&&choice.projectId===projectId;
 const [attempt,setAttempt]=useState<RegistrationState>();
 const state=attempt?.signal===signal&&attempt.projectId===projectId?attempt.result:undefined;
 const registered=typeof state==='object'?state:undefined;
 // Returning from a native app may focus the window without changing document
 // visibility. Reuse the shared status read. Only a user click starts setup.
 useEffect(()=>{
  if(!registered||disabled||!local)return;
  const check=()=>{if(!signal.aborted&&appIsForeground())onReturn();};
  window.addEventListener('focus',check);
  return ()=>window.removeEventListener('focus',check);
 },[registered,disabled,local,signal,onReturn]);
 async function create(){
  if(disabled||state==='creating'||signal.aborted||!local||!isLocalContentAccess()||!isLoopbackPage())return;
  setAttempt({signal,projectId,result:'creating'});
  try{
   if(registered&&browser){
    // Opening the app again must not resubmit the authorization request.
    const opened=await apiPost<{ok:boolean}>('/api/host/antigravity-open',{},10000,signal).catch(()=>undefined);
    if(!signal.aborted)setAttempt({signal,projectId,result:{...registered,opened:opened?.ok===true}});
    return;
   }
   const result=await apiPost<Registration>('/api/host/antigravity-sidecar',{
    ...(projectId?{projectId}:{}),...(browser?{request:'connect-with-browser-review'}:{})
   },10000,signal);
   if(signal.aborted)return;
   if(result?.registered!==true)throw Error();
   setAttempt({signal,projectId,result});
  }catch{
   if(!signal.aborted)setAttempt({signal,projectId,result:'error'});
   return;
  }
  // Registration alone does not prove the desktop accepted the connection.
  if(appIsForeground())onReturn();
 }
 return <>
  {!local?<p>{uiText('请在主机上连接 Antigravity。')}</p>:registered?<p role="status">
   {registered.opened!==true&&<>{uiText('请手动打开 Antigravity。')}{' '}</>}
   {uiText(registered.roomFolder?'请在 Antigravity 的 Automations 中启用 Cloustra，确认房间文件夹的访问权限。返回云舱后会自动检测。':
    registered.existingFolder?'请在 Antigravity 的 Automations 中启用 Cloustra，并核对原有文件夹权限。返回云舱后会自动检测。':
    '在 Antigravity 的 Automations 中启用 Cloustra，选择项目文件夹并确认权限。返回云舱后会自动检测。')}
   {browser&&<>{' '}{registered.browserReview==='requested'?uiText('请在启用时审核四项云舱工具权限。'):
    registered.browserReview==='existing-project'?browserSettings():uiText('未能确认浏览器配置。请更新主机上的云舱，再检查 MCP 设置。')}</>}
  </p>:<p>{uiText(projectId?'首次连接会优先使用房间文件夹，需在 Antigravity 中确认权限。':
   '连接时，云舱会自动配置并打开 Antigravity，保留已有设置。')}</p>}
  {local&&!registered&&!showGlossary&&<>
   <BrowserChoice checked={browser} disabled={disabled||state==='creating'} onChange={checked=>select(checked?{signal,projectId}:undefined)}/>
   {browser&&<p>{uiText('浏览器和词表工具适用于本机当前用户的所有 Antigravity 会话。仅在首次建立连接时申请查询词表、列出浏览器、打开和操作网页四项权限，由你在 Antigravity 中审核。已有项目权限不变。')}</p>}
  </>}
  <div className="button-row">
   {local&&<button className="button" type="button" disabled={disabled||state==='creating'} onClick={()=>void create()}>
    {uiText(state==='creating'?'正在连接…':registered?'打开 Antigravity':browser?'连接并接入浏览器':showGlossary?'仅连接会话':'连接')}
   </button>}
   {(!local||registered||state==='error')&&<button type="button" className="button" disabled={disabled} onClick={()=>onReturn()}>{uiText('重新检测')}</button>}
  </div>
  {local&&state==='error'&&<p role="alert">{uiText('无法确认连接设置。请检查云舱版本、目录权限和已有配置。')}</p>}
  {showGlossary&&!browser&&<AntigravityGlossary disabled={!!disabled||state==='creating'}/>}
 </>;
}
function AntigravityGlossary({disabled}:{disabled:boolean}){
 const {mode}=useMobileAccess();
 const signal=getAccessSignal();
 const [attempt,setAttempt]=useState<{signal:AbortSignal;state:'saving'|'saved'|'existing'|'error'}>();
 const state=attempt?.signal===signal?attempt.state:undefined;
 if(mode!=='local'||!isLocalContentAccess()||!isLoopbackPage())return null;
 async function add(){
  if(disabled||state==='saving'||signal.aborted||!isLocalContentAccess()||!isLoopbackPage())return;
  setAttempt({signal,state:'saving'});
  try{
   const result=await apiPost<{configured:boolean;changed:boolean}>('/api/host/antigravity-guide',
    {request:'add-global-read-only-guide'},10000,signal);
   if(result?.configured!==true||typeof result.changed!=='boolean')throw Error();
   if(!signal.aborted)setAttempt({signal,state:result.changed?'saved':'existing'});
  }catch{
   if(!signal.aborted)setAttempt({signal,state:'error'});
  }
 }
 return <>
  <p>{uiText('这项全局 MCP 设置适用于本机当前用户的所有 Antigravity 会话。仅添加云舱产品词表查询工具 cloustra_help，无法操作浏览器或使用凭据。')}</p>
  {state==='saved'||state==='existing'?<p role="status">
    {uiText(state==='saved'?'已添加只读词表配置。':'已有相同的只读词表配置。')}{' '}
    {uiText('请在 Antigravity 中重新加载 MCP，确认工具列表中出现 cloustra_help。')}
  </p>:<div className="button-row">
   <button className="button" type="button" disabled={disabled||state==='saving'} onClick={()=>void add()}>
    {uiText(state==='saving'?'正在配置…':'添加只读词表')}
   </button>
  </div>}
  {state==='error'&&<p role="alert">{uiText('无法确认产品词表设置。请检查云舱版本、目录权限和已有的 MCP 配置。')}</p>}
 </>;
}

type ToolSetup={signal:AbortSignal;phase:'unknown'|'missing'|'creating'|'confirming'|'configured'|'error';opened?:boolean};
function useAntigravityTools(active:boolean,ready:boolean,connecting:boolean,recheck:()=>void){
 const signal=getAccessSignal(),refreshing=useHostRechecking();
 const [setup,setSetup]=useState<ToolSetup>();
 const current=active&&setup?.signal===signal?setup:undefined;
 const creating=current?.phase==='creating';
 const busy=connecting||refreshing;
 useEffect(()=>{
  if(!active||busy||creating)return;
  let valid=true;
  void apiGet<{configured:boolean}>('/api/host/antigravity-setup',signal,5000)
   .then(value=>typeof value?.configured==='boolean'?value.configured:undefined,()=>undefined)
   .then(configured=>{
    if(!valid||signal.aborted)return;
    setSetup(previous=>{
     const prior=previous?.signal===signal?previous:undefined;
     if(configured)return {signal,phase:'configured',opened:ready?undefined:prior?.opened};
     if(prior?.phase==='confirming'||prior?.phase==='error')return {signal,phase:'error'};
     return {signal,phase:configured===false?'missing':'unknown'};
    });
   });
  return ()=>{valid=false;};
 },[active,signal,ready,busy,creating]);
 const configured=current?.phase==='configured';
 useEffect(()=>{
  if(!configured||ready)return;
  const check=()=>{if(!signal.aborted&&appIsForeground())recheck();};
  window.addEventListener('focus',check);
  return ()=>window.removeEventListener('focus',check);
 },[signal,configured,ready,recheck]);
 async function connect(){
  if(busy||!current||!['missing','error'].includes(current.phase)||signal.aborted||!isLocalContentAccess()||!isLoopbackPage())return;
  setSetup({signal,phase:'creating'});
  try{
   const result=await apiPost<Registration>('/api/host/antigravity-sidecar',
    {request:ready?'configure-connected':'connect-all'},10000,signal);
   if(signal.aborted)return;
   if(result?.registered!==true||!['requested','configured'].includes(result.browserReview??''))throw Error();
   setSetup({signal,phase:'configured',opened:result.opened===true});
   if(appIsForeground())recheck();
  }catch{
   // An interrupted write may already have succeeded. Only read its status.
   if(!signal.aborted)setSetup({signal,phase:'confirming'});
  }
 }
 return {current,configured,connect,busy:busy||creating||current?.phase==='confirming'};
}
// This control stays outside <details> so opening Manage is optional.
function AntigravityQuickConnect({tools,ready}:{tools:ReturnType<typeof useAntigravityTools>;ready:boolean}){
 const description=useId();
 const {current,configured,busy,connect}=tools;
 if(!current)return null;
 if(current.phase==='unknown')return <p className="feature-agent-setup feature-hint">
  {uiText('无法检测一键连接。请检查主机版本，或在「管理」中单独连接会话。')}
 </p>;
 if(configured)return <p className="feature-agent-setup feature-hint" role="status">
  {ready?uiText('云舱浏览器和词表已配置。实际访问遵循 Antigravity 的项目权限。'):<>
   {uiText('云舱浏览器和词表已配置，正在等待 Antigravity 会话连接。')}
   {current.opened!==undefined&&<>
    {' '}{!current.opened&&<>{uiText('请手动打开 Antigravity。')}{' '}</>}
    {uiText('在 Antigravity 的 Automations 中启用 Cloustra，按提示确认授权。返回后云舱会自动检测。')}
   </>}
  </>}
 </p>;
 return <div className="feature-agent-setup">
  <p className="feature-hint" id={description}>{uiText('为本机当前用户的所有 Antigravity 会话添加云舱浏览器和词表。允许云舱新会话查词、列出浏览器、打开和操作网页，仍遵循项目权限。')}</p>
  <button type="button" className="button primary" aria-describedby={description} disabled={busy} onClick={()=>void connect()}>
   {uiText(current.phase==='creating'?'正在连接…':current.phase==='confirming'?'正在检测…':ready?'接入浏览器和词表':'一键连接')}
  </button>
  {current.phase==='error'&&<p role="alert">{uiText(ready?'无法确认云舱浏览器和词表的配置，不影响当前会话。请检查 Antigravity 的 MCP 设置后重新检测。':'无法确认连接设置。请检查云舱版本、目录权限和已有配置。')}</p>}
 </div>;
}
export function AgentStatusRow({driver}:{driver:ManagedSessionDriver}){
 const {ready,hint,history,busy,connecting,enabled,load,verified}=useAgentConnection(driver);
 const antigravity=driver.provider==='antigravity';
 const {mode}=useMobileAccess();
 const local=mode==='local'&&isLocalContentAccess()&&isLoopbackPage();
 const tools=useAntigravityTools(antigravity&&local&&enabled&&verified,ready,connecting,load);
 return <>
  <ConnectionRow id={driver.provider} title={uiText('{0} 连接',driver.name)} ready={ready} history={history} busy={busy} hint={hint}>
   {tools.configured&&!ready&&tools.current?.opened===undefined&&<p>
    {uiText('若长时间未连接，请打开 Antigravity，在 Automations 中确认已启用 Cloustra，并检查是否有待确认的授权。')}
   </p>}
   {antigravity&&!ready&&verified&&enabled&&!tools.configured?<AntigravityRegistration showGlossary onReturn={()=>void load()} disabled={tools.busy}/>:<div className="button-row">
    <button type="button" className="button" disabled={!enabled||busy||connecting} onClick={()=>void load(true)}>
     {uiText(connecting?'正在检测…':ready||history||antigravity?'重新检测':'连接')}
    </button>
   </div>}
   {antigravity&&ready&&!tools.configured&&<AntigravityGlossary disabled={!enabled||!verified||tools.busy}/>}
  </ConnectionRow>
  {antigravity&&<AntigravityQuickConnect ready={ready} tools={tools}/>}
 </>;
}
export function ConnectionRow({id,title,ready,history,busy,hint,children}:{id:string;title:string;ready:boolean;history?:boolean;busy?:boolean;hint?:string;children:ReactNode}){
 return <details className="feature-row" data-setup-step={id}>
  <summary>
   <span className="feature-icon"><Icon name="terminal" size={21}/></span>
   <span className="feature-copy">
    <span className="feature-title">{title}
     <span className="feature-state" data-tone={ready?'success':'attention'}>{uiText(busy?'正在检测…':ready?'已连接':history?'仅查看':'未连接')}</span>
    </span>
    {hint&&<span className="feature-hint">{uiText(hint)}</span>}
   </span>
   <span className="feature-expand">{uiText('管理')}<Icon name="chevron" size={15}/></span>
  </summary>
  <div className="feature-detail">{children}</div>
 </details>;
}
