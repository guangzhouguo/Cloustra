import {uiText} from './language';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {getAccessMode,errorText} from './api';
import {hostScreenRequest,readHostScreen,encryptHostPassword} from './host-screen-api';
import type {HostScreenChallenge,HostScreenStatus,HostScreenAction} from '../shared/host-screen';
import './host-screen.css';
type ScreenControlProps={
 passwordRow?:(saved:boolean|undefined,user:string|null,details:ReactNode)=>ReactNode;
 expanded?:boolean;
 onPasswordChanged?:(saved:boolean)=>void;
};
export function HostScreenControl({passwordRow,expanded=true,onPasswordChanged}:ScreenControlProps={}){
 const [status,setStatus]=useState<HostScreenStatus|null>(null),[password,setPassword]=useState(''),[pending,setPending]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[setupOpen,setSetupOpen]=useState(false);
 const revision=useRef(0),reading=useRef(false),busy=useRef(false),alive=useRef(true),controller=useRef(new AbortController());
 const refresh=useCallback(async()=>{
  if(busy.current||reading.current)return;
  reading.current=true;
  const request=++revision.current;
  try{const value=await readHostScreen(controller.current.signal);if(alive.current&&request===revision.current){setStatus(value);setError('');}}
  catch(cause){if(alive.current&&request===revision.current){setStatus(null);setError(errorText(cause));}}
  finally{reading.current=false;}
 },[]);
 // A collapsed keyring row needs only a presence check. Poll only while
 // showing the controls, and recheck the local user on each expansion.
 useEffect(()=>{
  alive.current=true;controller.current=new AbortController();
  return()=>{alive.current=false;controller.current.abort();};
 },[]);
 useEffect(()=>{
  if(expanded||!revision.current)void refresh();
  if(!expanded)return;
  const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},5000);
  return()=>clearInterval(timer);
 },[expanded,refresh]);
 const execute=async(action:HostScreenAction|'unlock'|'remember'|'quick-unlock',secret=password)=>{
  if(busy.current)return;busy.current=true;revision.current++;setPending(true);setError('');setNotice('');setPassword('');
  try{
   let body:unknown={};
   if(action==='unlock'||action==='remember'){
    const challenge=await hostScreenRequest<HostScreenChallenge>('challenge',action==='remember'?{purpose:'remember'}:{},controller.current.signal);
    body=await encryptHostPassword(challenge,secret);secret='';
   }
   // A failed or interrupted write can still revoke an earlier grant.
   const value=await hostScreenRequest<HostScreenStatus>(action,body,controller.current.signal).catch(error=>{
    if(alive.current&&(action==='remember'||action==='forget'))onPasswordChanged?.(false);
    throw error;
   });
   if(alive.current&&(action==='remember'||action==='forget'))onPasswordChanged?.(action==='remember'&&value.quickUnlockConfigured===true);
   if(alive.current){setStatus(value);if(action==='remember')setSetupOpen(false);setNotice(action==='unlock'||action==='quick-unlock'?'主机已解锁。':action==='remember'?'密码已保存到此 Mac 的钥匙串。':action==='forget'?'已忘记一键解锁密码。':action==='lock'?'主机已锁屏。':action==='wake'?(value.state==='unlocked'?'主机已解锁。':value.canUnlock?'系统密码框已就绪。':'已尝试唤醒，系统密码框仍未就绪。'):'已在 Mac 打开辅助功能设置，完成授权后刷新状态。');}
  }catch(cause){
   if(alive.current){setStatus(null);setError(errorText(cause));}
   // Read-only reconciliation after a lost reply, never repeat the operation.
   try{const observed=await readHostScreen(controller.current.signal);if(alive.current)setStatus(observed);}catch{}
  }
  finally{secret='';busy.current=false;if(alive.current)setPending(false);}
 };
 const mac=!!status&&(!status.platform||status.platform==='darwin');
 if(passwordRow){
  const editable=status&&mac&&getAccessMode()==='local'&&status.state==='unlocked';
  return passwordRow(mac?status?.quickUnlockConfigured:undefined,mac?status?.user??null:null,expanded&&
   <section className="pk-mac-password pk-details" aria-label={uiText('管理解锁密码')}>
   {error&&<span role="alert">{uiText(error)}</span>}
   {pending&&<small role="status">{uiText('正在核对主机操作，请稍候…')}</small>}
   {!pending&&!status&&!error&&<small>{uiText('状态待确认')}</small>}
   {!pending&&status&&!editable&&<small>{uiText('请先在这台 Mac 上解锁。')}</small>}
   {!pending&&editable&&<MacPasswordDetails key={JSON.stringify([status.user,status.quickUnlockConfigured])} status={status}
    onSave={value=>void execute('remember',value)} onRemove={()=>void execute('forget')}/>}
  </section>);
 }
 return <section className="host-screen" aria-label={uiText('主机锁屏控制')}>
  <div className="host-screen-status"><strong>{!status?uiText('状态待确认'):status.state==='locked'?uiText('主机已锁屏'):status.state==='unlocked'?uiText('主机已解锁'):status.state==='no-user'?uiText('主机会话不可用'):uiText('暂不可控制')}</strong><button className="button" disabled={pending} onClick={()=>void refresh()}>{uiText('刷新状态')}</button></div>
  {status?.user&&<p>{uiText('当前主机用户：')}{status.user}</p>}
  {status&&<p>{uiText(status.detail)}</p>}
  {mac&&status?.loginPreparation==='permission-required'&&<p>{uiText('登录界面准备组件尚未授权。请在 Mac 的辅助功能设置中允许「ButlerLoginPreparation」（云舱登录界面准备），以便自动唤出并聚焦密码框；已保存的密码不需要重新设置。')}</p>}
  {status?.canLock&&<button className="button" disabled={pending} onClick={()=>void execute('lock')}>{uiText('锁定主机')}</button>}
  {mac&&status?.state==='locked'&&<button className="button" disabled={pending} onClick={()=>void execute('wake')}>{uiText('唤醒登录界面')}</button>}
  {mac&&status?.state==='locked'&&status.quickUnlockConfigured&&<button className="button primary" disabled={pending||!status.accessibility} onClick={()=>void execute('quick-unlock')}>{uiText('一键唤醒并解锁')}</button>}
  {mac&&status?.state==='locked'&&status.canUnlock&&<form onSubmit={event=>{event.preventDefault();void execute('unlock');}}>
   <label>{uiText('Mac 登录密码')}<input aria-label={uiText('Mac 登录密码')} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={password} disabled={pending} onChange={event=>setPassword(event.target.value)}/></label>
   <button className="button primary" disabled={pending||!password}>{uiText('解锁主机')}</button>
  </form>}
  {getAccessMode()==='local'&&status?.state==='unlocked'&&mac&&<div>
   {status.quickUnlockConfigured&&<p>{uiText('已在此主机钥匙串保存一键解锁密码。')}</p>}
   {!setupOpen&&<button className="button" disabled={pending} onClick={()=>setSetupOpen(true)}>{status.quickUnlockConfigured?uiText('更新一键解锁密码'):uiText('设置一键解锁')}</button>}
   {status.quickUnlockConfigured&&<button className="button" disabled={pending} onClick={()=>void execute('forget')}>{uiText('忘记保存的密码')}</button>}
   {setupOpen&&<form onSubmit={event=>{event.preventDefault();void execute('remember');}}>
    <label>{uiText('保存的 Mac 登录密码')}<input aria-label={uiText('保存的 Mac 登录密码')} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} value={password} disabled={pending} onChange={event=>setPassword(event.target.value)}/></label>
    <button className="button primary" disabled={pending||!password}>{uiText('保存到主机钥匙串')}</button>
    <button className="button" type="button" disabled={pending} onClick={()=>{setPassword('');setSetupOpen(false);}}>{uiText('取消设置')}</button>
   </form>}
  </div>}
  {status&&mac&&!status.accessibility&&status.state!=='unavailable'&&getAccessMode()==='local'&&<button className="button" disabled={pending} onClick={()=>void execute('permissions')}>{uiText('打开主机辅助功能设置')}</button>}
  {mac&&status?.state==='unlocked'&&status.accessibility&&status.loginPreparation==='permission-required'&&getAccessMode()==='local'&&<button className="button" disabled={pending} onClick={()=>void execute('permissions')}>{uiText('授权登录界面准备组件')}</button>}
  {pending&&<p role="status">{uiText('正在核对主机操作，请稍候…')}</p>}
  {notice&&<p role="status">{uiText(notice)}</p>}
  {error&&<p className="host-screen-error" role="alert">{uiText(error)}</p>}
  {(status?.platform==='win32'?<p className="settings-explanation">{uiText('Windows 安全登录界面由系统管理，请在本机使用 Windows Hello 或登录密码解锁。')}</p>:mac&&(status?.state==='locked'||status?.state==='unlocked')&&<p className="settings-explanation">{uiText('使用主机的登录密码验证。可在主机上将密码保存到系统钥匙串，之后在已配对设备一键唤醒并解锁；密码不上传云端或保存到浏览器。单次输入的密码仅用于当次解锁。重启后的 FileVault 首次解锁仍需要在主机完成。')}</p>)}
 </section>;
}

// The local keychain reports presence only. Mount an empty field only after
// an explicit edit, and discard it on cancel, submit or a change of user.
function MacPasswordDetails({status,onSave,onRemove}:{
 status:HostScreenStatus;onSave:(value:string)=>void;onRemove:()=>void;
}){
 const [mode,setMode]=useState<'summary'|'edit'|'remove'>('summary');
 const [value,setValue]=useState('');
 const saved=status.quickUnlockConfigured;
 const cancel=()=>{setValue('');setMode('summary');};
 if(mode==='edit')return <form autoComplete="off" onSubmit={event=>{
  event.preventDefault();
  if(value){onSave(value);cancel();}
 }}>
  <label>{uiText('Mac 登录密码')}
   <input autoFocus autoComplete="off" type="password" required value={value}
    onChange={event=>setValue(event.target.value)} onKeyDown={event=>{
     if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();event.stopPropagation();cancel();}
    }}/>
  </label>
  <div className="pk-detail-line">
   <small>{uiText('仅用于解锁这台 Mac，不会更改系统密码。')}</small>
   <div className="pk-mac-actions">
    <button type="button" onClick={cancel}>{uiText('取消')}</button>
    <button className="pk-primary" type="submit" disabled={!value}>{uiText('保存')}</button>
   </div>
  </div>
 </form>;
 if(mode==='remove')return <div className="pk-detail-line">
  <small>{uiText('移除后，这台 Mac 将无法一键解锁。系统密码不变。')}</small>
  <div className="pk-mac-actions">
   <button type="button" onClick={cancel}>{uiText('取消')}</button>
   <button type="button" className="pk-danger" onClick={onRemove}>{uiText('确认移除')}</button>
  </div>
 </div>;
 return <div className="pk-detail-line">
  <small>{uiText('仅保存在这台 Mac 上，不会修改系统密码。')}</small>
  <div className="pk-mac-actions">
   <button type="button" onClick={()=>setMode('edit')}>{saved?uiText('更新密码'):uiText('设置密码')}</button>
   {saved&&<button type="button" className="pk-danger" onClick={()=>setMode('remove')}>{uiText('移除')}</button>}
  </div>
 </div>;
}
