import {stableWorkspace} from './workspace-release';
import {uiText} from './language';
import {createContext,useCallback,useContext,useEffect,useRef,useState,type AnchorHTMLAttributes,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {ACCOUNT_CHANGE,announceAccountChange,readAccountDevices,needsAccountCheck,selectedDeviceURL,canRemoveOfflineDevice,removeOfflineDevice,type AccountDeviceState,type RefreshAccountDevices} from './account-devices';
import {createFileCardGesture} from './magic-space-gestures';
import {clearAccess,PAIRING_REQUIRED_EVENT} from './api';
import {setAccountScope} from './computer-scope';
import {readHostDevices,saveDeviceName,type HostDevices} from './phone-devices';
import {Icon} from './icons';
import {AndroidConnectionFrame,BrowserWorkspace} from './AndroidWorkspaceNavigation';
import {webDeviceURL} from './web-workspace';
import workspaceIcon from '../../native/desktop/octopus.png';
import '../../native/desktop/device-space.css';
import './account-devices.css';
const AccountContext=createContext<AccountDeviceState|null>(null);
export const useAccountDevices=()=>useContext(AccountContext);
const DirectoryContext=createContext<{hosts:HostDevices[];refresh:()=>void;refreshAccount:RefreshAccountDevices;rename:(hostId:string,phoneId:string|undefined,name:string|null)=>Promise<void>}|null>(null);

function AccountDirectory({state,children,refreshAccount}:{state:AccountDeviceState;children:ReactNode;refreshAccount:RefreshAccountDevices}){
 const [hosts,setHosts]=useState<HostDevices[]>([]),latest=useRef(hosts),generation=useRef(0),lifetime=useRef<AbortController|null>(null);
 const put=(rows:HostDevices[])=>{latest.current=rows;setHosts(rows);};
 useEffect(()=>{const stop=new AbortController();lifetime.current=stop;return ()=>{stop.abort();lifetime.current=null;};},[]);
 const refresh=useCallback(async()=>{
  const stop=lifetime.current;if(!stop)return;
  const version=++generation.current;
  const next=await readHostDevices(state,latest.current,AbortSignal.any([stop.signal,AbortSignal.timeout(6000)]));
  if(!stop.signal.aborted&&version===generation.current)put(next);
 },[state]);
 useEffect(()=>{void refresh();return ()=>{++generation.current;};},[refresh]);
 async function rename(hostId:string,phoneId:string|undefined,name:string|null){
  const host=latest.current.find(row=>row.hostId===hostId),stop=lifetime.current;
  if(!host||!stop)throw Error('请刷新设备列表。');
  const saved=await saveDeviceName(host,phoneId,name,AbortSignal.any([stop.signal,AbortSignal.timeout(10000)]));
  if(stop.signal.aborted)return;
  ++generation.current;
  put(latest.current.map(row=>row.hostId!==hostId?row:phoneId?
    {...row,phones:row.phones.map(p=>p.id===phoneId?{...p,name:saved!}:p)}:{...row,alias:saved}));
 }
 const named={...state,hosts:state.hosts.map(h=>({...h,name:hosts.find(row=>row.hostId===h.id)?.alias??h.name}))};
 return <DirectoryContext.Provider value={{hosts,refresh,refreshAccount,rename}}><AccountContext.Provider value={named}>{children}</AccountContext.Provider></DirectoryContext.Provider>;
}

/** End this device's cloud session and discard its authenticated workspace state. */
export async function signOutCloudAccount(csrfToken:string):Promise<void>{
 let response:Response;
 try{
  response=await fetch('/api/account/logout',{
   method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000),
   headers:{'Content-Type':'application/json','X-Cloustra-Account':'1','X-Cloustra-Account-CSRF':csrfToken},body:'{}',
  });
 }catch{throw Error('无法连接云舱，请检查网络后重试。');}
 // A previous request may already have signed out even if its response was lost.
 if(!response.ok&&response.status!==401)throw Error('退出当前账号失败，请重试。');
 clearAccess();
 announceAccountChange();
}
/** Validate identity before mounting any view that can read persistent private caches. */
export function AccountWorkspaceGate({children}:{children:ReactNode}){
 const [state,setState]=useState<AccountDeviceState|null>(null),[loading,setLoading]=useState(needsAccountCheck),[error,setError]=useState(''),[expired,setExpired]=useState(false),current=useRef<AccountDeviceState|null>(null);
 const refreshRef=useRef<RefreshAccountDevices>(async()=>null);
 useEffect(()=>{
  if(loading||expired||error&&!state)return window.cloustraWorkspaceBar?.onReconnect?.(()=>void refreshRef.current());
 },[loading,expired,error,state]);
 useEffect(()=>{
  let closed=false,generation=0;const stop=new AbortController();
  const invalidate=()=>{generation++;clearAccess();setState(null);current.current=null;setExpired(true);setLoading(false);setError('帐号登录已失效，请重新登录。');};
  const refresh=async()=>{
   const version=++generation;
   try{const value=await readAccountDevices(AbortSignal.any([stop.signal,AbortSignal.timeout(8000)]));if(closed||version!==generation)return null;
    if(current.current&&(value?.account.id!==current.current.account.id||value?.session.id!==current.current.session.id))clearAccess();
    if(value?.inboxStart&&value.account.activation!=='pending'&&location.protocol==='https:'){
     const source='/social/assets/inbox-start-v2.js';
     void import(/* @vite-ignore */ source).then(module=>{
      if(!closed&&version===generation)return module.startInbox(value);
     }).catch(()=>{}); // A missing helper on an older gateway cannot block the workspace.
    }
    setAccountScope(value?.account.id??null);current.current=value;setState(value);setExpired(false);setError('');setLoading(false);return value;
   }catch(error){if(closed||version!==generation)return null;if((error as {status?:number}).status===401)invalidate();else{setError((error as Error).message);setLoading(false);}return null;}
  };
  const pairingExpired=()=>{if(current.current)invalidate();};
  const foreground=()=>{if(!document.hidden)void refresh();};
  const changed=(event:StorageEvent)=>{if(event.key===ACCOUNT_CHANGE){clearAccess();current.current=null;setState(null);setLoading(true);void refresh();}};
  refreshRef.current=refresh;void refresh();const timer=setInterval(foreground,30000);
  window.addEventListener('focus',foreground);window.addEventListener('online',foreground);window.addEventListener('storage',changed);window.addEventListener(PAIRING_REQUIRED_EVENT,pairingExpired);document.addEventListener('visibilitychange',foreground);
  return()=>{closed=true;stop.abort();clearInterval(timer);window.removeEventListener('focus',foreground);window.removeEventListener('online',foreground);window.removeEventListener('storage',changed);window.removeEventListener(PAIRING_REQUIRED_EVENT,pairingExpired);document.removeEventListener('visibilitychange',foreground);};
 },[]);
 if(loading)return <AndroidConnectionFrame><main className="account-access-state"><p role="status">{uiText('正在确认设备连接…')}</p></main></AndroidConnectionFrame>;
 if(expired||error&&!state)return <AndroidConnectionFrame><main className="account-access-state"><h1>{uiText(stableWorkspace?'云舱':'云舱 Cloustra')}</h1><p role="alert">{uiText(error)}</p><a href="/account/">{uiText('登录云舱帐号')}</a><button onClick={()=>refreshRef.current()}>{uiText('重新连接')}</button></main></AndroidConnectionFrame>;
 return state?<AccountDirectory key={state.account.id+state.session.id} state={state} refreshAccount={()=>refreshRef.current()}>{children}</AccountDirectory>:<AccountContext.Provider value={null}>{children}</AccountContext.Provider>;
}
export function AccountDevices(){
 const state=useAccountDevices(),[open,setOpen]=useState(false);
 if(!state||/Electron\//.test(navigator.userAgent))return null;
 const selected=state.hosts.find(host=>host.id===state.hostId);
 return <>
  <button className="account-avatar" aria-label={uiText('切换设备，当前 ')+(selected?.name??uiText('电脑'))} onClick={()=>setOpen(true)}>
   <img src={workspaceIcon} alt=""/><span>{selected?.name??uiText('我的设备')}</span>
  </button>
  {open&&<AccountDeviceDialog state={state} onClose={()=>setOpen(false)}/>}
 </>;
}

type RemovalTarget={id:string;name:string};
function ConfirmDeviceRemoval({state,target,refresh,onClose}:{state:AccountDeviceState;target:RemovalTarget;refresh:RefreshAccountDevices;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),request=useRef<AbortController|null>(null);
 const [busy,setBusy]=useState(false),[failure,setFailure]=useState('');
 useEffect(()=>{
  const node=dialog.current!;node.showModal();
  return ()=>{request.current?.abort();node.close();};
 },[]);
 const error=failure||(!busy&&!canRemoveOfflineDevice(state,target.id)?'设备状态已变化，请刷新设备列表。':'');
 async function confirm(){
  if(request.current||error)return;
  const stop=new AbortController();request.current=stop;setBusy(true);
  try{await removeOfflineDevice(state,target.id,refresh,stop.signal);if(!stop.signal.aborted)onClose();}
  catch(cause){if(!stop.signal.aborted){setFailure((cause as Error).message);setBusy(false);}}
 }
 const title=uiText('移除离线设备？');
 return <dialog ref={dialog} className="account-remove-dialog" aria-label={title}
  onCancel={event=>{event.preventDefault();event.stopPropagation();if(!busy)onClose();}}>
  <h3>{title}</h3>
  <p><strong><bdi>{target.name}</bdi></strong> · {uiText('主机编号')} <span dir="ltr">…{target.id.slice(-6)}</span></p>
  <p>{uiText('仅移除此设备的登记，保留电脑上的项目、会话和文件。在该电脑重新登录同一帐号可再次登记。')}</p>
  {error&&<p className="account-feedback" role="alert">{uiText(error)}</p>}
  <div className="account-save-actions">
   <button type="button" className="ds-action" disabled={busy} onClick={onClose}>{error?uiText('关闭'):uiText('取消')}</button>
   {error?<button type="button" className="ds-action" onClick={()=>{void refresh();onClose();}}>{uiText('刷新')}</button>:
    <button type="button" className="ds-primary" disabled={busy} onClick={()=>void confirm()}>{busy?uiText('正在移除…'):uiText('移除')}</button>}
  </div>
 </dialog>;
}

export function AccountDeviceDialog({state,onClose,profile=false}:{state:AccountDeviceState;onClose:()=>void;profile?:boolean}){
 const dialog=useRef<HTMLDialogElement>(null);
 const web=useContext(BrowserWorkspace);
 const [error,setError]=useState(''),[pending,setPending]=useState(false);
 useEffect(()=>{
  const element=dialog.current!;
  element.showModal();
  return ()=>element.close();
 },[]);
 const directory=useContext(DirectoryContext),refresh=directory?.refresh;
 const [edit,setEdit]=useState<{hostId:string;phoneId?:string;original:string}|null>(null),[draft,setDraft]=useState('');
 const [saving,setSaving]=useState(false),[notice,setNotice]=useState('');
 const [removal,setRemoval]=useState<RemovalTarget|null>(null),pressed=useRef<RemovalTarget|null>(null);
 const [gesture]=useState(()=>createFileCardGesture(()=>setRemoval(pressed.current)));
 useEffect(()=>gesture.cancel,[gesture]);
 useEffect(()=>{
  if(!refresh)return;
  void refresh();const timer=setInterval(()=>{if(!document.hidden)refresh();},15000);
  return ()=>clearInterval(timer);
 },[refresh]);
 function renameButton(hostId:string,name:string,phoneId?:string){
  const host=directory?.hosts.find(h=>h.hostId===hostId);
  return <button type="button" className="account-rename" disabled={!host?.csrfToken||saving}
   title={host?.csrfToken?uiText('重命名 ')+name:uiText('需要已连接且支持命名的主机')} aria-label={uiText('重命名 ')+name}
   onClick={()=>{setEdit({hostId,phoneId,original:name});setDraft(name);setError('');setNotice('');}}><Icon name="edit" size={17}/></button>;
 }
 async function save(name:string|null){
  if(!edit||!directory||saving)return;
  setSaving(true);setError('');
  try{await directory.rename(edit.hostId,edit.phoneId,name);setEdit(null);setNotice(name===null?'已恢复默认名称':'已保存设备名称');}
  catch(cause){setError((cause as Error).message);}
  finally{setSaving(false);}
 }
 const current=state.hosts.find(host=>host.id===state.hostId);
 const others=state.hosts.filter(host=>host.id!==state.hostId);
 const phones=directory?.hosts.flatMap(host=>host.phones.map(phone=>({...phone,hostId:host.hostId})))??[];
 function deviceRow(row:{id:string;hostId:string;name:string;url:string;kind:'computer'|'phone';detail:string;status:string},selected=false){
  const isHost=row.kind==='computer',isBrain=isHost&&row.id===state.account.brainId;
  const removable=directory&&isHost&&!selected&&row.status==='离线'&&canRemoveOfflineDevice(state,row.id);
  const presence=<span className="ds-presence" data-state={row.status==='在线'?'online':row.status==='离线'?'offline':'waiting'}>{uiText(row.status)}</span>;
  const gestures:AnchorHTMLAttributes<HTMLAnchorElement>=removable?{
   title:uiText('右键单击或长按可移除此设备'),draggable:false,
   onContextMenu:event=>{event.preventDefault();pressed.current=row;gesture.context(event.clientX,event.clientY);},
   onPointerDown:event=>{if(event.button===0){pressed.current=row;gesture.start(event.pointerId,event.clientX,event.clientY);}},
   onPointerMove:event=>gesture.move(event.pointerId,event.clientX,event.clientY),
   onPointerUp:gesture.end,onPointerCancel:gesture.cancel,onPointerLeave:gesture.cancel,
  }:{};
  return <div key={row.url} className={selected?'ds-board account-current':'account-device-item'}>
   {selected&&!profile&&<div className="account-current-caption"><span>{uiText('当前主机')}</span>{presence}</div>}
   <div className="account-device-row">
    <a className="account-device" href={row.url} aria-current={selected?'page':undefined} {...gestures}
     onClick={isHost?event=>{
      if(event.detail&&pressed.current?.id===row.id&&gesture.consumeClick()){event.preventDefault();event.stopPropagation();return;}
      try{localStorage.setItem('cloustra:selected-host:'+state.account.id,row.id);}catch{}
     }:undefined}>
     <span className="account-device-tile" data-kind={row.kind} aria-hidden="true">{isBrain?<img src={workspaceIcon} alt=""/>:<span className="ds-glyph" data-kind={row.kind}/>}</span>
     <span className="account-device-copy"><strong>{row.name}</strong><small><span>{row.detail}{isBrain?uiText(' · 主机'):''}</span>{!selected&&!profile&&presence}{removable&&<span dir="ltr">…{row.id.slice(-6)}</span>}</small></span>
     {profile&&presence}
    </a>
    {renameButton(row.hostId,row.name,isHost?undefined:row.id)}
    {removable&&<button type="button" className="account-device-remove" aria-haspopup="dialog"
     aria-label={uiText('移除离线设备「{0}」（主机编号尾号 {1}）',row.name,row.id.slice(-6))}
     onClick={()=>setRemoval(row)}>{uiText('移除')}</button>}
   </div>
  </div>;
 }
 function deviceURL(id:string,development?:boolean){
  const target=selectedDeviceURL(state,id,development);
  return web?webDeviceURL(target):target;
 }
 async function copyAddress(address:string,element:HTMLElement|null){
  setError('');
  try{await navigator.clipboard.writeText(address);setNotice('网址已复制');}
  catch{
   if(element){const range=document.createRange();range.selectNodeContents(element);const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);}
   setNotice('请长按网址复制');
  }
 }
 function computer(host:AccountDeviceState['hosts'][number],selected=false){
  const detail=host.platform==='linux'?'Linux 电脑':host.platform==='darwin'?'Mac':host.platform==='win32'?'Windows 电脑':'电脑';
  // In web browsers the login page selects the edition for this visit.
  const development=!stableWorkspace&&web&&state.development?!!host.developmentUrl:undefined;
  return deviceRow({id:host.id,hostId:host.id,name:host.name,url:deviceURL(host.id,development),kind:'computer',
   detail:uiText(detail)+(development===false?uiText(' · 仅稳定版'):''),status:host.online===true?'在线':host.online===false?'离线':'状态未知'},selected);
 }
 async function logout(){
  if(pending)return;
  setError('');setPending(true);
  try{
   await signOutCloudAccount(state.csrfToken);
   if(profile)location.replace('/account/');else location.assign('/account/');
  }catch(cause){setError((cause as Error).message);setPending(false);}
 }
 function toggleDevelopment(){
  try{location.assign(deviceURL(state.hostId,!state.development));}
  catch(cause){setError((cause as Error).message);}
 }
 return createPortal(<dialog ref={dialog} className={'device-space account-device-dialog'+(profile?' account-profile-sheet':'')} aria-label={profile?uiText('账号与设备'):uiText('我的云舱设备')}
   onCancel={event=>{event.preventDefault();event.stopPropagation();onClose();}}>
  <header className="account-sheet-heading">
   <div><h2>{edit?uiText('重命名设备'):profile?uiText('账号与设备'):uiText('设备空间')}</h2>
    <small>{edit?edit.original:state.account.email||state.account.username}</small></div>
   <button className="ds-close" type="button" aria-label={uiText('收起设备图')} onClick={onClose}><Icon name="close" size={18}/></button>
  </header>
  <div className="account-sheet-body">
   {edit?<form className="account-name-form" onSubmit={event=>{event.preventDefault();void save(draft.trim());}}>
    <label>{uiText('设备名称')}<input className="ds-field" value={draft} maxLength={80} required disabled={saving} onChange={event=>setDraft(event.target.value)}/></label>
    <div className="account-save-actions"><button className="ds-primary" type="submit" disabled={saving||!draft.trim()}>{uiText('保存名称')}</button>
     <button className="ds-action" type="button" disabled={saving} onClick={()=>{setEdit(null);setError('');}}>{uiText('取消')}</button></div>
    <button className="account-text-action" type="button" disabled={saving} onClick={()=>void save(null)}>{uiText('恢复默认名称')}</button>
   </form>:<>
    {profile&&current&&<h3 className="account-host-label">{uiText('当前主机')}</h3>}
    {current&&computer(current,true)}
    {others.length+phones.length>0&&<section className="account-directory">
     <h3>{current?uiText('其他设备'):uiText('我的设备')}<span>{others.length+phones.length}</span></h3>
     <div className="account-device-list">{others.map(host=>computer(host))}
      {phones.map(phone=>deviceRow({...phone,kind:'phone',detail:uiText('Android 手机'),status:phone.paused?'已暂停':phone.online?'在线':'离线'}))}
     </div>
    </section>}
    {!current&&!others.length&&!phones.length&&<p className="account-empty">{uiText('在要加入的电脑上打开云舱，登录同一账号后即可在这里选择它。')}</p>}
    {!state.account.brainId&&<a className="account-help-link" href="/account/">{uiText('请在电脑 App 中设置主机')}</a>}
    {web&&current&&<details className="account-addresses">
     <summary>{uiText('网址访问')}</summary>
     <div><strong>{current.name}</strong>
      {([['开发版',stableWorkspace?undefined:current.developmentUrl],[stableWorkspace?'云舱':'稳定版',current.url]] as const).map(([edition,address])=>address&&
       <div key={edition}><span>{uiText(edition)}</span><a href={address}>{address}</a>
        <button className="ds-action" type="button" aria-label={uiText('复制 {0} 的{1}网址',current.name,uiText(edition))}
         onClick={event=>void copyAddress(address,event.currentTarget.previousElementSibling as HTMLElement)}>{uiText('复制')}</button></div>)}</div>
    </details>}
    <div className="account-options">
     {!stableWorkspace&&(current?.developmentUrl||state.development)&&<div className="account-option"><span><Icon name="terminal" size={17}/>{uiText('开发模式')}</span>
      <button type="button" className="ds-action" aria-pressed={state.development===true}
       aria-label={state.development?uiText('开发模式 · 返回普通入口'):uiText('一键开发')} onClick={toggleDevelopment}>{state.development?uiText('返回普通入口'):uiText('一键开发')}</button></div>}
     {profile&&/CloustraPhoneDeviceAndroid\/1\b/.test(navigator.userAgent)&&<a className="account-option" href="/_cloustra/android/phone-device">
      <span><span className="ds-glyph" data-kind="phone" aria-hidden="true"/>{uiText('加入或管理这部手机')}</span><Icon name="chevron" size={15}/></a>}
    </div>
    <footer className="account-sheet-footer"><a href="/account/">{profile?uiText('账号入口'):uiText('帐号入口')}</a>
     <button className="account-text-action" type="button" disabled={pending} onClick={()=>void logout()}>{profile?uiText('切换账号'):uiText('退出帐号')}</button></footer>
    {notice&&<p className="account-feedback" role="status">{uiText(notice)}</p>}
   </>}
   {error&&<p className="account-feedback" role="alert">{uiText(error)}</p>}
  </div>
  {directory&&removal&&<ConfirmDeviceRemoval state={state} target={removal} refresh={directory.refreshAccount} onClose={()=>setRemoval(null)}/>}
 </dialog>,document.body);
}
