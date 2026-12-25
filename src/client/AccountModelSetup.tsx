import {useEffect,useImperativeHandle,useRef,useState,type RefObject} from 'react';
import {DEFAULT_MODEL_BASE_URL,modelIdSchema,validModelBaseUrl,cleanModelBase,officialModelBase,type ModelCatalog} from '../shared/model-service';
import {modelSetupState,sealModelSetup,sealModelEdit,setupModel,type ModelEdit} from '../shared/model-setup';
import {ModelEndpointFields,SetupModelName,defaultCloustraModel,modelDescription} from './ModelApiFields';
import {accountCatalog,managementProblem} from './model-management';
import {ACCOUNT_CHANGE} from './account-devices';
import {ApiResponseError,apiGet,apiPost,ensureServiceAccess,getAccessSignal} from './api';
import {uiText} from './language';
import {keeperCatalog,verifyModelKeeper} from './ModelServiceSettings';
import type {LeaveGuard} from './StatusModel';
import {checkModelSession,prepareModelKey,vaultWriteError,type ModelSession} from './model-keyring';
import './host-capabilities.css';

type Props={
 session:ModelSession;
 guard:RefObject<LeaveGuard|null>;onSaved:()=>void;onDone:()=>void;
 openRemote:(catalog:ModelCatalog)=>void;
 // Only the actual local vault can edit a local catalog. Never the loopback overlay.
 manage?:(catalog:ModelCatalog,afterSave?:boolean)=>void;
};
const connections='/api/model-service/connections';
class OwnerChanged extends Error {}
async function destination(session:ModelSession,local:boolean,signal:AbortSignal,bind:(owner:string)=>void,retryStorage:boolean,loading:()=>void){
 if(local){
  try{
   if(retryStorage)await ensureServiceAccess(signal);
   const catalog=keeperCatalog(retryStorage?
    await apiPost<ModelCatalog>('/api/model-service/retry',{},20000,signal):
    await apiGet<ModelCatalog>(connections,signal));
   signal.throwIfAborted();
   await checkModelSession(session,catalog.keeperDigest).catch(()=>{throw new OwnerChanged()});
   bind(catalog.keeperDigest);
   const [first]=catalog.connections;
   const blank=!catalog.legacyPending&&catalog.connections.length===1&&!catalog.assignments.length&&
    first.id===catalog.activeId&&!first.configured&&!first.disabled&&!first.monthlyReminder&&
    first.baseUrl===DEFAULT_MODEL_BASE_URL&&first.model===defaultCloustraModel;
   return {catalog,blank,remote:false};
  }catch(error){
   // A non-keeper can only submit a sealed key via its account.
   if(!(error instanceof ApiResponseError&&error.status===403))throw error;
  }
 }
 signal.throwIfAborted();
 const {owner}=session;
 await owner.verify().catch(()=>{throw new OwnerChanged()});
 signal.throwIfAborted();
 bind(JSON.stringify([owner.binding.accountId,owner.binding.brainId]));
 const issued=Date.now();
 const result=modelSetupState.parse(await owner.modelSetup(null,signal));
 if(result.configured&&result.management){
  signal.throwIfAborted();
  loading();
  const catalog=await accountCatalog(session,signal,result.management);
  return {catalog,blank:false,remote:true};
 }
 return {owner,issued,result};
}

type Target=Awaited<ReturnType<typeof destination>>;
type State='loading'|'sync-unknown'|'sync-error'|'edit'|'saving'|'saved'|'exists'|'existing'|'changed'|'unknown'|'checking';
export function AccountModelSetup({session,guard,onSaved,onDone,manage,openRemote}:Props){
 const [state,setState]=useState<State>('loading');
 const [reload,setReload]=useState(0);
 const managing=useRef(false);
 const [problem,setProblem]=useState('');
 const [baseUrl,setBaseUrl]=useState(DEFAULT_MODEL_BASE_URL);
 const [model,setModel]=useState(defaultCloustraModel);
 const [edit,setEdit]=useState<ModelEdit>();
 const customized=baseUrl!==(edit?.baseUrl??DEFAULT_MODEL_BASE_URL)||model!==(edit?.model??defaultCloustraModel);
 const submittedEdit=useRef(false);
 const [advanced,setAdvanced]=useState<ModelCatalog>();
 const [discard,setDiscard]=useState<null|(()=>void)>(null);
 const key=useRef<HTMLInputElement>(null),busy=useRef(false);
 const request=useRef<Promise<Target>|null>(null);
 const lifetime=useRef<AbortController|null>(null);
 const pinned=useRef<string|null>(null),retryStorage=useRef(false);
 useImperativeHandle(guard,()=>({leave(next){
  if(busy.current)return;
  if(discard)setDiscard(null);
  else if(key.current?.value||state==='edit'&&customized)setDiscard(()=>next);
  else next();
 }}));
 const local=!!manage;
 const resolve=(signal:AbortSignal)=>{
  const pending=destination(session,local,signal,owner=>{
   // Never carry a draft to another account or keeper after reconnecting.
   if(pinned.current&&pinned.current!==owner)throw new OwnerChanged();
   pinned.current=owner;
  },retryStorage.current,()=>{
   managing.current=true;
  });
  request.current=pending;
  // A failed read can be retried on explicit submit. Never retry a write.
  void pending.catch(error=>{
   if(request.current!==pending)return;
   request.current=null;
   retryStorage.current=local&&error instanceof ApiResponseError&&error.status===503;
  });
  return pending;
 };
 const existing=(target:Target)=>{
  if(target.catalog){
   if(target.remote){openRemote(target.catalog);return true}
   if(target.blank){setAdvanced(target.catalog);return false}
   manage?.(target.catalog);
  }else if(target.result.configured){
   const current=target.result.edit;
   if(current){
    if(edit&&edit.generation===current.generation&&edit.activeId===current.activeId&&edit.baseUrl===current.baseUrl)return false;
    // Never carry a draft typed against the default destination into an
    // existing connection, even if its offer arrives late.
    if(key.current)key.current.value='';
    setEdit(current);setBaseUrl(current.baseUrl);setModel(current.model);
    setState('edit');setDiscard(null);return true;
   }
   setState('exists');
  }
  else return false;
  if(key.current)key.current.value='';
  setDiscard(null);
  return true;
 };
 useEffect(()=>{
  const controller=new AbortController();
  lifetime.current=controller;
  const access=getAccessSignal();
  const invalidate=()=>{
   controller.abort();request.current=null;pinned.current=null;retryStorage.current=false;
   if(key.current)key.current.value='';
  };
  const changed=(event:StorageEvent)=>{if(event.key===ACCOUNT_CHANGE||event.key===null)invalidate()};
  window.addEventListener('storage',changed);
  window.addEventListener('pagehide',invalidate);
  window.addEventListener('cloustra:keyring-lock',invalidate);
  access.addEventListener('abort',invalidate);
  // Do not display a first-use editor until discovery completes. A slow
  // account host may already have connections, even after a long delay.
  managing.current=false;
  void resolve(controller.signal).then(target=>{
   if(!controller.signal.aborted&&!busy.current&&!existing(target))setState('edit');
  }).catch(error=>{
   if(controller.signal.aborted||busy.current)return;
   if(error instanceof OwnerChanged){setState('changed');return}
   if(managing.current||/MODEL_(SETUP_EXISTS|SETUP_LOGIN|MANAGED|BUSY|CHANGED|MANAGE_)/.test(String(error))){
    setProblem(managing.current&&error instanceof Error?error.message:managementProblem(error));
    setState('existing');
   }else setState('edit');
  });
  return()=>{
   invalidate();
   window.removeEventListener('storage',changed);
   window.removeEventListener('pagehide',invalidate);
   window.removeEventListener('cloustra:keyring-lock',invalidate);
   access.removeEventListener('abort',invalidate);
  };
 },[local,reload]);
 const submit=async(checkOnly=false)=>{
  const signal=lifetime.current?.signal;
  if(!signal||signal.aborted||busy.current||discard)return;
  if(!checkOnly){
   if(!validModelBaseUrl(baseUrl.trim())){setProblem('请填写有效的服务地址。仅本机地址可使用 HTTP。');return}
   if(!modelIdSchema.safeParse(model).success){setProblem('请填写有效的模型名称。');return}
   const value=key.current?.value.trim();
   if(!value||/[\s\u0000-\u001f\u007f]/u.test(value)||new TextEncoder().encode(value).length>4096){
    setProblem('请检查 API 密钥格式。');return;
   }
  }
  busy.current=true;setState(checkOnly?'checking':'saving');setProblem('');
  let submitted=false;
  try{
   const target=await (request.current??resolve(signal));
   if(signal.aborted)return;
   if(checkOnly&&submittedEdit.current){
    setState('unknown');
    setProblem('未确认密钥是否更新，请重新打开模型设置核对。系统不会重发密钥。');
    return;
   }
   if(edit&&(!target.result?.configured||edit.generation!==target.result.edit?.generation))throw new OwnerChanged();
   if(checkOnly){
    // A status read can establish that the host is configured, but cannot
    // attest to a vault write after the original reply was lost.
    if(target.catalog?!target.blank:target.result.configured){
     setState('sync-unknown');onSaved();
    }else setState('edit');
    return;
   }
   if(existing(target))return;
   if(target.catalog){
    const {generation,activeId,connections:[first]}=target.catalog;
    await ensureServiceAccess(signal);
    await verifyModelKeeper(generation,signal);
    if(signal.aborted||!key.current)return;
    const payload={generation,action:'save',connectionId:activeId,name:first.name,
     model:model.trim(),baseUrl:cleanModelBase(baseUrl),apiKey:key.current.value.trim()};
    const saveKey=await prepareModelKey(session,activeId,payload);
    await checkModelSession(session,target.catalog.keeperDigest);
    if(signal.aborted||!key.current)return;
    key.current.value='';submitted=true;
    const updated=keeperCatalog(await apiPost<ModelCatalog>(connections,payload,30000,signal));
    if(signal.aborted)return;
    if(!updated.connections.some(c=>c.id===activeId&&c.configured))throw Error();
    try{await saveKey(activeId);}catch{setState('sync-error');onSaved();return}
    if(signal.aborted)return;
    manage?.(updated,true);
   }else{
    const {owner,issued}=target;
    const result=Date.now()-issued>90000?modelSetupState.parse(await owner.modelSetup(null,signal)):target.result;
    if(signal.aborted||!key.current)return;
    const current=result.configured?result.edit:undefined;
    if(result.configured!==!!edit||current?.generation!==edit?.generation||
      current?.activeId!==edit?.activeId||current?.baseUrl!==edit?.baseUrl)throw new OwnerChanged();
    const activeId=result.configured?current!.activeId:result.activeId??'default';
    const apiKey=key.current.value.trim();
    const saveKey=await prepareModelKey(session,activeId,{apiKey,baseUrl});
    const selected=setupModel.safeParse(model);
    if(!result.configured&&(!officialModelBase(baseUrl)||!selected.success))throw new OwnerChanged();
    const sealed=result.configured?
     await sealModelEdit(owner.binding,current!,model.trim(),apiKey,session.vault):
     await sealModelSetup(owner.binding,result.offer,selected.data!,apiKey);
    await owner.verify().catch(()=>{throw new OwnerChanged()});
    if(signal.aborted||!key.current)return;
    key.current.value='';submitted=true;submittedEdit.current=result.configured;
    const reply=modelSetupState.parse(await owner.modelSetup(sealed,signal));
    if(signal.aborted)return;
    if(!reply.configured)throw Error();
    try{await saveKey(activeId);}catch{setState('sync-error');onSaved();return}
    if(signal.aborted)return;
    setState('saved');
   }
  }catch(error){
   if(signal.aborted)return;
   request.current=null;
   if(error instanceof OwnerChanged||!submitted&&error instanceof ApiResponseError&&[403,409].includes(error.status)){
    if(key.current)key.current.value='';
    setState('changed');
   }else if(submitted||checkOnly){
    setState('unknown');
    if(checkOnly)setProblem('暂时无法查询保存结果，请稍后再试。');
   }else if(managing.current||String(error).includes('MODEL_SETUP_EXISTS')){
    setProblem(managing.current&&error instanceof Error?error.message:managementProblem(error));setState('existing');
   }
   else{
    setState('edit');
    const signedOut=String(error).includes('MODEL_SETUP_LOGIN')||error instanceof Error&&'status' in error&&error.status===401;
    if(signedOut&&key.current)key.current.value='';
    setProblem(signedOut?'请重新登录云舱后再保存。密钥未发送。':
     retryStorage.current?'暂时无法读取本机配置。密钥未发送，请解锁系统密钥库后再试。':
     '暂时无法连接账号服务。密钥未发送，请稍后再点「保存并启用」。');
   }
   return;
  }finally{busy.current=false}
  onSaved();
 };
 if(state==='sync-error')return <p role="alert">{uiText(vaultWriteError)}</p>;
 if(state==='changed')return <p role="alert">{uiText('账号或模型配置已变化。请重新打开「云舱模型」确认设置。')}</p>;
 if(state==='loading')return <p role="status">{uiText('正在核验主机与模型连接…')}</p>;
 if(state==='existing')return <div className="feature-form">
  <p role="alert">{uiText(problem)}</p>
  <div className="feature-actions"><button type="button" className="button" onClick={()=>{
   setProblem('');setState('loading');setReload(n=>n+1);
  }}>{uiText('重试')}</button></div>
 </div>;
 if(state==='unknown'||state==='checking')return <div className="feature-form">
  <p role="alert">{uiText(problem||'尚未确认是否保存成功。查询状态不会重发密钥。')}</p>
  <div className="feature-actions"><button type="button" disabled={state==='checking'} className="button" onClick={()=>void submit(true)}>{uiText('查询保存状态')}</button></div>
 </div>;
 if(state==='saved'||state==='exists'||state==='sync-unknown')return <div className="feature-form">
  <p role="status">{uiText(state==='sync-unknown'?'主机已有配置，未确认密码串同步。请重新打开模型设置核对。':
   state==='saved'?'已保存并启用云舱模型，同一账号的设备无需重复配置。尚未测试连接。':'此连接已配置。暂时无法远程编辑，请检查主机版本和连接状态。')}</p>
  <div className="feature-actions"><button type="button" className="button primary" onClick={onDone}>{uiText('完成')}</button></div>
 </div>;
 const locked=state==='saving'||!!discard;
 return <form className="feature-form" autoComplete="off" onSubmit={event=>{event.preventDefault();void submit()}}>
  {edit&&<p className="feature-hint">{uiText('已配置此连接。输入新的 API 密钥可替换原密钥。')}</p>}
  <ModelEndpointFields baseUrl={baseUrl} locked={locked} change={advanced?value=>{
   if(key.current)key.current.value='';
   setBaseUrl(value);setProblem('');
  }:undefined}/>
  <label className="feature-field"><span>API Key</span>
   <input ref={key} required type="password" aria-label="API key" autoComplete="new-password" maxLength={4096}
    disabled={locked} onInput={()=>setProblem('')} placeholder={uiText(officialModelBase(baseUrl)?'粘贴 DeepSeek API Key':'请输入此地址对应的密钥')}/>
  </label>
  <SetupModelName model={model} baseUrl={baseUrl} local={!!advanced||!!edit} locked={locked} change={value=>{setModel(value);setProblem('')}}/>
  {officialModelBase(baseUrl)&&<p className="feature-hint">{modelDescription()}</p>}
  <p className="feature-hint">{uiText('密钥会加密保存到个人密码串，同一账号的设备可共用。')}</p>
  {problem&&<p role="alert">{uiText(problem)}</p>}
  <div className="feature-actions">
   {advanced&&manage&&<button type="button" className="feature-link" disabled={locked} onClick={()=>guard.current?.leave(()=>manage(advanced))}>{uiText('更多设置')}</button>}
   <button type="submit" disabled={locked} className="button primary">{uiText(state==='saving'?'保存中…':'保存并启用')}</button>
  </div>
  {discard&&<div className="feature-prompt" role="alert">
   <p>{uiText('要放弃未保存的更改吗？')}</p>
   <button type="button" className="button primary" onClick={()=>setDiscard(null)}>{uiText('继续编辑')}</button>
   <button type="button" className="button" onClick={discard}>{uiText('放弃更改')}</button>
  </div>}
 </form>;
}
