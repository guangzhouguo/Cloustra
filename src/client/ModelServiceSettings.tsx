import {uiText,interfaceLanguage} from './language';
import {lazy,Suspense,useContext,useEffect,useImperativeHandle,useRef,useState} from 'react';
import type {ButlerSettings} from '../shared/types';
import {brainModelNotice,cleanModelBase,DEFAULT_MODEL_BASE_URL,type ModelAccount,type ModelCatalog,type ModelTargets,modelConnectionChange,modelConnectionProbe} from '../shared/model-service';
import {accountCatalog,accountModels} from './model-management';
import {ACCOUNT_CHANGE} from './account-devices';
import type {ModelKeySelection} from './web-passwords/PersonalKeyring';
import {getAccessSignal,apiGet,apiPost,ApiResponseError,ensureServiceAccess,errorText} from './api';
import {checkModelSession,prepareModelKey,vaultWriteError,type ModelSession} from './model-keyring';
import {ConfigureModel,ModelConfiguration} from './SetupCenter';
import {modelLabel} from './ModelApiFields';
import {StatusModel,type ModelNavigation} from './StatusModel';
import './model-service-settings.css';

export function ModelServiceSettings({settings}:{settings:ButlerSettings}){
 const capability=settings.modelService;
 const configure=useContext(ModelConfiguration);
 // Public account workspaces receive a redacted capability without custody.
 // Only expose the entry. The dialog still verifies the account and keeper.
 if(capability?.version===1&&capability.custody!=='managed'&&(capability.custody||configure))return <>
  <div className="settings-row"><span className="settings-row-label">{uiText('云舱模型')}</span>
   <span className="settings-row-value">{settings.credentialConfigured?settings.model:uiText('尚未配置')}</span></div>
  {capability.custody==='required'&&<p className="settings-explanation">{uiText('保存前会核验账号和主机身份。')}</p>}
  <ConfigureModel/>
 </>;
 return <>
  <div className="settings-row"><span className="settings-row-label">{uiText('默认模型')}</span>
   <span className="settings-row-value">{settings.model||uiText('尚未配置')}</span>
  </div>
  <div className="settings-row"><span className="settings-row-label">{uiText('凭据状态')}</span><span className="settings-row-value">{settings.credentialConfigured?uiText('已配置'):uiText('尚未配置')}</span></div>
  <p className="settings-explanation">{uiText(capability?.custody==='managed'?'当前由主机或群组提供推理，未使用本机 API Key。':'此处只读取配置状态。请更新主机以管理模型连接。')}</p>
 </>;
}

const modelApi='/api/model-service';
export function keeperCatalog(catalog:ModelCatalog){
 if(catalog?.custody!=='brain'||!/^[a-f0-9]{64}$/.test(catalog.keeperDigest))throw Error('请先更新账号主机并确认主机身份。');
 return catalog;
}
export async function verifyModelKeeper(generation:string,signal:AbortSignal){
 const proof=await apiPost<{verified:boolean}>(modelApi+'/keeper',{generation},15000,signal);
 if(proof.verified!==true)throw Error(brainModelNotice);
}
const storageLabel:Record<ModelCatalog['storage'],string>={
 external:'兼容来源', 'legacy-file':'旧版本机配置',keychain:'macOS 钥匙串',dpapi:'Windows DPAPI','secret-service':'Linux 系统密钥环',
};
const PersonalModelKeyPicker=lazy(()=>import('./web-passwords/PersonalKeyring').then(m=>({default:m.PersonalModelKeyPicker})));
type ManagerProps={remote?:boolean;modelSession:ModelSession;initialCatalog?:ModelCatalog;accountSetup?:React.ReactNode;status?:ModelNavigation;search?:string;onSaved?:()=>void|Promise<unknown>};
export function ModelServicePanel({remote=false,modelSession,search='',onSaved,status,accountSetup,initialCatalog}:ManagerProps){
 const [requiresHost,setRequiresHost]=useState(false);
 const [catalog,setCatalog]=useState<ModelCatalog|null>(initialCatalog??null);
 const [problem,setProblem]=useState('');
 const [pending,setPending]=useState(false);
 const [reload,setReload]=useState(0);
 useEffect(()=>{
  if(initialCatalog&&!reload)return;
  const controller=new AbortController();
  setProblem('');setCatalog(null);setRequiresHost(false);
  const read=remote?accountCatalog(modelSession,controller.signal):apiGet<ModelCatalog>(modelApi+'/connections',controller.signal);
  void read.then(data=>{
   if(!controller.signal.aborted)setCatalog(keeperCatalog(data));
  }).catch(error=>{
   if(controller.signal.aborted)return;
   setRequiresHost(error instanceof ApiResponseError&&error.status===403);
   setProblem(error instanceof ApiResponseError&&error.status===404?'请更新主机后再管理多个模型连接。':errorText(error));
  });
  return ()=>controller.abort();
 },[reload,initialCatalog,remote,modelSession.owner,modelSession.vault]);
 const retry=async()=>{
  if(remote){setReload(n=>n+1);return}
  setPending(true);
  try{
   await ensureServiceAccess();
   setCatalog(keeperCatalog(await apiPost<ModelCatalog>(modelApi+'/retry',{},20000)));
   setProblem('');
   await onSaved?.();
  }catch(cause){setProblem(errorText(cause));}
  finally{setPending(false);}
 };
 if(requiresHost&&accountSetup)return accountSetup;
 if(!catalog)return problem?<div className="model-connections"><p role="alert">{uiText(problem)}</p>
  <button type="button" className="button" disabled={pending} onClick={()=>void retry()}>{uiText('重新核验主机')}</button>
 </div>:<p role="status">{uiText('正在核验主机与模型连接…')}</p>;
 return <ModelConnections remote={remote} modelSession={modelSession} catalog={catalog} status={status} search={search} refresh={()=>setReload(n=>n+1)}
  saved={async data=>{setCatalog(data);await onSaved?.();}}/>;
}

export type Edit={monthlyReminder?:number;connectionId:string|null;name:string;model:string;baseUrl:string;apiKey:string};
type Action='verify'|'availability'|'save'|'test'|'assign'|'remove'|'activate'|'targets';
function draftFor(c?:ModelAccount):Edit {
 return {monthlyReminder:c?.monthlyReminder,connectionId:c?.id??null,name:c?.name??'',
  baseUrl:c?.baseUrl??DEFAULT_MODEL_BASE_URL,model:c?.model??'deepseek-flash',apiKey:''};
}
type Props={
 remote?:boolean;
 modelSession:ModelSession;
 status?:ModelNavigation;
 catalog:ModelCatalog;
 search:string;
 refresh:()=>void;
 saved:(data:ModelCatalog)=>Promise<void>;
};
export function ModelConnections({remote=false,modelSession,catalog,search,refresh,saved,status}:Props){
 const [probe,setProbe]=useState<boolean>();
 const [draft,setDraft]=useState<Edit|null>(null);
 const [pick,setPick]=useState(false);
 const [chosen,setChosen]=useState<ModelKeySelection>();
 const [invalidSelection,setInvalidSelection]=useState(false);
 useEffect(()=>{
  if(!chosen)return;
  const signal=getAccessSignal();
  const discard=()=>{chosen.cancel();setChosen(undefined);setInvalidSelection(true);setProbe(undefined);setMessage('所选个人密钥已失效，请重新选择或输入新密钥。');};
  const changed=(e:StorageEvent)=>{if(e.key===ACCOUNT_CHANGE||e.key===null)discard();};
  const hidden=()=>{if(document.hidden)discard();};
  const timer=setTimeout(discard,120000);
  document.addEventListener('visibilitychange',hidden);
  window.addEventListener('storage',changed);
  window.addEventListener('cloustra:keyring-lock',discard);
  window.addEventListener('pagehide',discard);
  signal.addEventListener('abort',discard);
  return()=>{
   chosen.cancel();clearTimeout(timer);
   document.removeEventListener('visibilitychange',hidden);
   window.removeEventListener('storage',changed);
   window.removeEventListener('cloustra:keyring-lock',discard);
   window.removeEventListener('pagehide',discard);
   signal.removeEventListener('abort',discard);
  };
 },[chosen]);
 const [targets,setTargets]=useState<ModelTargets|null>(null);
 const [project,setProject]=useState(''),[session,setSession]=useState(''),[destination,setDestination]=useState('');
 const [assignedModel,setAssignedModel]=useState('');
 const [removing,setRemoving]=useState('');
 const [busy,setBusy]=useState<Action|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('');
 const {generation,connections,activeId,assignments,storage}=catalog;
 const active=connections.find(c=>c.id===activeId)!;
 const editing=draft?connections.find(c=>c.id===draft.connectionId):active;
 const changed=!!editing&&!!draft&&cleanModelBase(draft.baseUrl)!==cleanModelBase(editing.baseUrl);
 const needsKey=(!editing?.configured||changed||invalidSelection)&&!chosen;
 const query=search.trim().toLowerCase();
 const matching=connections.filter(c=>[modelLabel(c.name),c.baseUrl,c.model,'api key 密钥 大模型'].some(v=>v.toLowerCase().includes(query)));
 const assigned=(scope:'project'|'session',id:string)=>assignments.find(a=>a.scope===scope&&a.targetId===id);
 const override=assigned('session',session),projectChoice=assigned('project',project);
 const selected=connections.find(c=>c.id===(override?.connectionId??projectChoice?.connectionId??activeId))!;
 const currentSource=override?'会话指定':projectChoice?'项目默认':'个人默认';
 const resetEditor=()=>{
  setChosen(undefined);setInvalidSelection(false);setPick(false);setProbe(undefined);
  setError('');setMessage('');setRemoving('');setDraft(null);
 };
 const setEdit=(c?:ModelAccount)=>{
  resetEditor();
  setDraft(draftFor(c));
  status?.setPage('editor');
 };
 const pendingTask=useRef<{controller:AbortController;signal:AbortSignal}|null>(null);
 useEffect(()=>()=>pendingTask.current?.controller.abort(),[]);
 useImperativeHandle(status?.page==='manage'?status.guard:null,()=>({
  leave(next){if(!pendingTask.current)next()},
 }));
 const taskSignal=()=>{
  const active=pendingTask.current;
  if(!active)throw Error('操作已取消。');
  active.signal.throwIfAborted();
  return active.signal;
 };
 const task=async(action:Action,work:()=>Promise<void>)=>{
  if(busy||pendingTask.current)return;
  const controller=new AbortController();
  pendingTask.current={controller,signal:AbortSignal.any([controller.signal,getAccessSignal()])};
  setBusy(action);setError('');setMessage('');
  try{if(!remote)await ensureServiceAccess(taskSignal());taskSignal();await work();}
  catch(cause){setError(errorText(cause));}
  finally{pendingTask.current=null;setBusy(null);}
 };
 const verifyKeeper=async()=>{
  try{
   await checkModelSession(modelSession,catalog.keeperDigest);
   if(!remote)await verifyModelKeeper(generation,taskSignal());
  }catch{
   chosen?.cancel();setChosen(undefined);setInvalidSelection(true);setProbe(undefined);setPick(false);setDraft(null);
   throw Error('主机身份或配置已变更，请刷新后重试。未提交密钥。');
  }
 };
 const selectedKey=async(input:Edit)=>{
  await verifyKeeper();
  if(!chosen){
   if(invalidSelection&&!input.apiKey.trim())throw Error('请重新选择或输入密钥。');
   return input.apiKey;
  }
  try{
   const value=await chosen.read(input.baseUrl);
   await verifyKeeper();
   return value;
  }
  catch{chosen.cancel();setChosen(undefined);setInvalidSelection(true);setProbe(undefined);throw Error('账号、密钥或连接已变化，请重新选择。');}
 };
 const accountCall=(command:Parameters<typeof accountModels>[1])=>accountModels(modelSession,command,{
  signal:taskSignal(),generation,digest:catalog.keeperDigest,
 });
 const change=(action:Exclude<Action,'test'|'targets'>,fields:object,success:string)=>task(action,async()=>{
  if(action==='save'&&draft&&connections.some(c=>c.id!==draft.connectionId&&c.name===draft.name.trim()))
   throw Error('这个连接名称已在使用，请换个名称。');
  const input=action==='save'&&draft?{...draft,apiKey:await selectedKey(draft)}:null;
  if(!input)await checkModelSession(modelSession,catalog.keeperDigest);
  const removeId=action==='remove'?(fields as {connectionId:string}).connectionId:null;
  const original=input?.connectionId??(!active.configured?active.id:null);
  const sync=input?.apiKey.trim()?await prepareModelKey(modelSession,original,input):
   removeId?await prepareModelKey(modelSession,removeId,null):null;
  const payload={generation,action,...(input??fields)};
  let result:ModelCatalog;
  if(remote){
   const change=modelConnectionChange.safeParse(payload);
   if(!change.success)throw Error('请检查名称、服务地址、模型 ID 和 API key。');
   const reply=await accountCall({kind:'change',change:change.data});
   if(reply.kind!=='catalog')throw Error('无法读取模型连接。');
   result=keeperCatalog(reply.catalog);
  }else result=keeperCatalog(await apiPost<ModelCatalog>(modelApi+'/connections',payload,30000,taskSignal()));
  let syncError=false;
  if(sync){
   try{
    if(result.keeperDigest!==catalog.keeperDigest)throw Error();
    const updated=result.connections.find(c=>original?c.id===original:!connections.some(old=>old.id===c.id));
    if(!removeId&&!updated?.configured)throw Error();
    await sync(removeId??updated!.id);
   }catch{syncError=true;}
  }
  setChosen(undefined);setInvalidSelection(false);setDraft(null);setRemoving('');setDestination('');setAssignedModel('');setMessage(syncError?'':success);
  if(syncError)setError(removeId?'连接已移除，但未确认密码串中的副本已删除。':vaultWriteError);
  if(status&&action==='save'&&draft){
   const connection=result.connections.find(c=>draft.connectionId?c.id===draft.connectionId:!connections.some(old=>old.id===c.id));
   if(connection&&connection.id!==result.activeId)setDraft(draftFor(connection));
   else status.setPage('summary');
  }else setProbe(undefined);
  await saved(result);
 });
 const test=(input:Edit)=>task('test',async()=>{
  const {connectionId,baseUrl,model}=input,apiKey=await selectedKey(input);
  const payload={generation,connectionId,baseUrl,model,apiKey};
  let result:{ok:boolean;message:string};
  if(remote){
   const probe=modelConnectionProbe.safeParse(payload);
   if(!probe.success)throw Error('请检查名称、服务地址、模型 ID 和 API key。');
   const reply=await accountCall({kind:'test',probe:probe.data});
   if(reply.kind!=='test')throw Error('无法读取模型连接。');
   result=reply.result;
  }else result=await apiPost<{ok:boolean;message:string}>(modelApi+'/test',payload,20000,taskSignal());
  setProbe(result.ok);
  if(result.ok)setMessage(result.message);
  else setError(result.message);
 });
 const assign=(connectionId:string|null,scope:'project'|'session',targetId:string)=>
  change('assign',{scope,targetId,connectionId,...(connectionId&&assignedModel.trim()?{model:assignedModel.trim()}:{})},connectionId?'已更新绑定，后续云舱任务使用新的连接。':'已取消指定，后续任务沿用上一级设置。');
 const toggleTargets=()=>{
  if(targets){setTargets(null);setProject('');setSession('');setDestination('');setAssignedModel('');return;}
  void task('targets',async()=>{
   if(!remote)return setTargets(await apiGet<ModelTargets>(modelApi+'/targets',taskSignal()));
   const reply=await accountCall({kind:'targets'});
   if(reply.kind==='targets')setTargets(reply.targets);
  });
 };
 const feedback=<>{error&&<p className="inline-error" role="alert">{uiText(error)}</p>}{message&&<p role="status">{uiText(message)}</p>}</>;
 const keyPicker=draft&&pick&&<Suspense fallback={<p role="status">{uiText('正在打开个人密码串…')}</p>}>
   <PersonalModelKeyPicker keeperDigest={catalog.keeperDigest} key={draft.baseUrl} address={draft.baseUrl} close={()=>setPick(false)} choose={selection=>{
     setDraft({...draft,apiKey:''});setChosen(selection);setProbe(undefined);setInvalidSelection(false);setMessage('');setError('');
   }}/>
  </Suspense>;
 if(status&&status.page!=='manage'){
  const input=draft??draftFor(active);
  return <StatusModel navigation={status} catalog={catalog} input={input} editing={editing} busy={busy}
   needsKey={needsKey} changed={changed} chosen={chosen?.label} probe={probe} feedback={feedback} keyPicker={keyPicker}
   update={next=>{
    setError('');setMessage('');setProbe(undefined);
    if(next.baseUrl!==input.baseUrl||next.apiKey!==input.apiKey){setChosen(undefined);setInvalidSelection(false)}
    setDraft(next);
   }}
   clearKey={()=>{setChosen(undefined);setProbe(undefined);setError('');setMessage('')}}
   pickKey={()=>{setDraft(input);void task('verify',async()=>{await verifyKeeper();setPick(true)})}}
   test={()=>{setProbe(undefined);void test(input)}}
   save={()=>{if(draft)void change('save',draft,editing?.id===activeId?'已保存，后续云舱任务使用新设置。':'已保存备用连接。')}}
   activate={()=>{if(editing)void change('activate',{connectionId:editing.id},'已切换个人默认连接。')}}
   edit={setEdit} reset={resetEditor}/>;
 }
 return <section className="model-connections" aria-label={uiText('主机模型连接')}>
  <div className="model-account-head">
   <strong>{uiText('大模型 API Key')}</strong>
   <span>{storage==='external'&&!active.configured?uiText('尚未配置'):uiText(storageLabel[storage])}</span>
   {!draft&&<button type="button" className="button primary" disabled={!!busy} onClick={()=>setEdit(active.configured?undefined:active)}>
    {active.configured?uiText('新增连接'):uiText('配置模型')}</button>}
  </div>
  {keyPicker}
  {draft?<form className="model-service-form" autoComplete="off" onSubmit={event=>{
   event.preventDefault();void change('save',draft,'已加密保存到账号主机。');
  }}>
   <label>{uiText('连接名称')}<input value={editing?.name===draft.name?modelLabel(draft.name):draft.name} maxLength={80} placeholder={uiText('例如 工作账号')} required disabled={!!busy}
    onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
   <label>{uiText('Anthropic 兼容 API 地址')}<input type="url" spellCheck={false} required disabled={!!busy} maxLength={2048}
    value={draft.baseUrl} onChange={e=>{setChosen(undefined);setInvalidSelection(false);setDraft({...draft,baseUrl:e.target.value,apiKey:''});setMessage('');}}/></label>
   <label>{uiText('默认模型 ID')}<input spellCheck={false} required maxLength={200} disabled={!!busy} value={draft.model}
    onChange={e=>{setDraft({...draft,model:e.target.value});setMessage('');}}/></label>
   {chosen?<p>{uiText('已选个人密钥 · ')}{chosen.label} <button type="button" className="button" disabled={!!busy} onClick={()=>{setChosen(undefined);setInvalidSelection(false);setDraft({...draft,apiKey:''});}}>{uiText('清除选择')}</button></p>:
   <label>API key<input type="password" autoComplete="new-password"  maxLength={8192} required={needsKey} disabled={!!busy}
    placeholder={needsKey?uiText('请输入此地址对应的密钥'):uiText('留空保留当前密钥')} value={draft.apiKey}
    onChange={e=>{setDraft({...draft,apiKey:e.target.value});setMessage('');}}/></label>
   }
   <button type="button" className="button" disabled={!!busy||!draft.baseUrl.startsWith('https://')} onClick={()=>void task('verify',async()=>{await verifyKeeper();setPick(true);})}>{uiText('从个人密码串选择')}</button>
   <label>{uiText('每月任务提醒（可选）')}<input type="number" min={1} max={1000000} placeholder={uiText('达到多少轮时提醒')} disabled={!!busy}
    value={draft.monthlyReminder??''} onChange={e=>setDraft({...draft,monthlyReminder:e.target.value?Number(e.target.value):undefined})}/></label>
   {changed&&<p role="alert">{uiText('地址已更改，请重新输入密钥。保存后，已绑定的项目和会话将使用新地址。')}</p>}
   <p>{uiText('只支持 Anthropic Messages。测试会向此地址发送简短请求，服务商可能计费。请核对地址后再输入密钥。')}</p>
   <p>{uiText('保存前请结束云舱、UW、网页助手和 Agent 的任务。更改地址或密钥后，旧连接的网页及 Agent 会话需新建。')}</p>
   {feedback}
   <div className="button-row">
    <button type="button" className="button" disabled={!!busy||editing?.disabled||!draft.baseUrl||!draft.model||(needsKey&&!draft.apiKey.trim())}
     onClick={()=>void test(draft)}>{busy==='test'?uiText('测试中…'):uiText('测试连接')}</button>
    <button type="submit" className="button primary" disabled={!!busy||(needsKey&&!draft.apiKey.trim())}>{busy==='save'?uiText('保存中…'):uiText('保存设置')}</button>
    <button type="button" className="button" disabled={!!busy} onClick={()=>{setChosen(undefined);setInvalidSelection(false);setDraft(null);setMessage('');setError('');}}>{uiText('取消')}</button>
   </div>
  </form>:<>
   <p>{uiText('同一账号的设备共用此模型，无需重复填写密钥。')}</p>
   {catalog.legacyPending&&<p>{uiText('旧配置待迁移。原文件和环境变量保持不变，不会自动使用。请在主机核实归属后重新选择或输入密钥。')}</p>}
   {!matching.length&&<p>{uiText('没有匹配的模型连接。')}</p>}
   {matching.map(c=>{
    const bound=assignments.filter(a=>a.connectionId===c.id).length;
    return <article className="model-account" key={c.id}>
     <div className="model-account-head"><strong>{modelLabel(c.name)}</strong>
      <span>{c.id===activeId?uiText('个人默认'):uiText('备用连接')} · {c.disabled?uiText('已停用'):c.configured?uiText('已配置'):uiText('未配置')}{bound?' · '+bound+uiText(' 项绑定'):''}</span>
     </div>
     <div>{c.model}</div>
     <code>{c.baseUrl}</code>
     {c.configured&&<p>{uiText('本月本机任务 ')}{c.turns}{uiText(' 轮')}{c.monthlyReminder?' · '+(c.turns>=c.monthlyReminder?uiText('已达到'):uiText('提醒设为'))+c.monthlyReminder+uiText(' 轮'):''}{c.lastUsedAt?uiText(' · 最近使用 ')+new Date(c.lastUsedAt).toLocaleString(interfaceLanguage()):''}</p>}
     {removing===c.id?<div>
      <p>{uiText('从主机删除「')}{modelLabel(c.name)}{uiText('」后，云舱不会自动改用外部密钥。服务商处的密钥仍然有效。')}</p>
      <div className="button-row">
       <button type="button" className="button danger" disabled={!!busy} onClick={()=>void change('remove',{connectionId:c.id},'主机连接已移除。')}>{uiText('确认删除')}</button>
       <button type="button" className="button" disabled={!!busy} onClick={()=>setRemoving('')}>{uiText('取消')}</button>
      </div>
     </div>:<div className="button-row">
      <button type="button" className="button" disabled={!!busy} onClick={()=>setEdit(c)}>{c.configured?uiText('编辑或换钥'):uiText('设置连接')}</button>
      {c.configured&&!c.disabled&&c.id!==activeId&&<button type="button" className="button" disabled={!!busy}
       onClick={()=>void change('activate',{connectionId:c.id},'已切换个人默认连接。项目和会话单独指定的连接保持不变。')}>{uiText('设为个人默认')}</button>}
      {c.configured&&<button type="button" className="button" disabled={!!busy}
       onClick={()=>void change('availability',{connectionId:c.id,disabled:!c.disabled},c.disabled?'连接已启用。':'连接已停用。相关任务将暂停使用此连接，不会自动改用其他账号。')}>{c.disabled?uiText('启用'):uiText('停用')}</button>}
      {c.configured&&<button type="button" className="button" disabled={!!busy} onClick={()=>setRemoving(c.id)}>{uiText('删除')}</button>}
     </div>}
    </article>;
   })}
   {feedback}
   <div className="button-row">
    {active.configured&&<button type="button" className="button" disabled={!!busy} aria-expanded={!!targets} onClick={toggleTargets}>
     {targets?uiText('收起绑定'):uiText('项目与会话绑定')}{assignments.length?' ('+assignments.length+')':''}</button>}
    <button type="button" className="button" disabled={!!busy} onClick={refresh}>{uiText('刷新')}</button>
   </div>
   <p>{uiText('每月按主机时间统计本机登记的个人模型任务轮次，含未完成的任务。达到提醒值后仍可使用。一次任务可能调用多次模型，实际用量与余额请查看服务商账单。')}</p>
   {targets&&<div className="model-service-form">
    <strong>{uiText('给云舱助手（UW）指定连接')}</strong>
    <p>{uiText('只影响对应会话里的云舱助手。原生 Codex 和主机额度保持原设置。会话指定优先于项目默认，其余使用个人默认。')}</p>
    <label>{uiText('项目')}<select aria-label={uiText('项目')} value={project} disabled={!!busy} onChange={e=>{setProject(e.target.value);setSession('');setDestination('');setAssignedModel('');}}>
     <option value="">{uiText('请选择项目')}</option>
     {targets.projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select></label>
    {project&&<>
     <label>{uiText('会话')}<select aria-label={uiText('会话')} value={session} disabled={!!busy} onChange={e=>{setSession(e.target.value);setDestination('');setAssignedModel('');}}>
      <option value="">{uiText('设置整个项目的默认连接')}</option>
      {targets.sessions.filter(s=>s.projectId===project).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
     </select></label>
     <p>{uiText('当前使用 ')}{modelLabel(selected.name)}{selected.disabled?uiText('（已停用）'):''} · {uiText(currentSource)} · {(override??projectChoice)?.model??selected.model}</p>
     <label>{uiText('使用连接')}<select aria-label={uiText('使用连接')} value={destination} disabled={!!busy} onChange={e=>{setDestination(e.target.value);setAssignedModel('');}}>
      <option value="">{uiText('请选择连接')}</option>
      {connections.filter(c=>c.configured&&!c.disabled).map(c=><option key={c.id} value={c.id}>{modelLabel(c.name)} · {c.model}</option>)}
     </select></label>
     {destination&&<label>{uiText('指定模型 ID（可选）')}<input maxLength={200} value={assignedModel} disabled={!!busy}
      placeholder={uiText('留空沿用 ')+connections.find(c=>c.id===destination)?.model} onChange={e=>setAssignedModel(e.target.value)}/></label>}
     {destination&&<p>{uiText('云舱助手的请求及会话上下文将发送到 ')}{connections.find(c=>c.id===destination)?.baseUrl}</p>}
     <div className="button-row">
      <button className="button primary" type="button" disabled={!!busy||!destination}
       onClick={()=>void assign(destination,session?'session':'project',session||project)}>{session?uiText('指定会话连接'):uiText('指定项目默认')}</button>
     </div>
    </>}
    {assignments.map(a=>{
     const target=(a.scope==='project'?targets.projects:targets.sessions).find(t=>t.id===a.targetId);
     return <div key={a.scope+a.targetId} className="model-account-head">
      <span>{a.scope==='project'?uiText('项目'):uiText('会话')} · {target?.name??uiText('已不可用')} → {modelLabel(connections.find(c=>c.id===a.connectionId)?.name??'')}{a.model?' · '+a.model:''}</span>
      <button type="button" className="button" disabled={!!busy} onClick={()=>void assign(null,a.scope,a.targetId)}>{uiText('取消指定')}</button>
     </div>;
    })}
   </div>}
  </>}
 </section>;
}
