import {uiText} from '../language';
import {useCallback,useEffect,useRef,useState,type ReactNode} from 'react';
import {collaborationBridge,collaborationDevices,pairedCollaborationDevices,pairedCollaborationFrameURL,openCollaboration,assertCollaborationCapability,type BrowserCollaborationDirectory} from './collaboration-client';
import type {CollaborationDestination} from '../../shared/collaboration';
import {apiGet,errorText} from '../api';
import {ACCOUNT_CHANGE} from '../account-devices';
import {useAccountDevices} from '../AccountDevices';
import {computerBasePath} from '../computer-scope';
import {Icon} from '../icons';
import {CollaborationSurface} from './CollaborationSurface';
type BuildingProps = {onReconnect?:()=>void;name:string;active:boolean;ready:boolean;onTown:()=>void;children:(ready:boolean)=>ReactNode};

export function CollaborationBuilding(props:BuildingProps){
 const account = useAccountDevices();
 return <DeviceBuilding {...props} paired={!account&&!collaborationBridge()}/>;
}

function CollaborationHeading({name, device, onTown, onDevices, onRefresh, refreshDisabled, onReopen, reopenDisabled}:{
 name:string; device?:string; onTown:()=>void; onDevices?:()=>void; onRefresh?:()=>void; refreshDisabled?:boolean; onReopen?:()=>void; reopenDisabled?:boolean;
}){
 const backLabel=onDevices?'设备列表':'返回小镇';
 return <header className="town-section-heading collaboration-heading">
  <div className="collaboration-title"><h1>{device?<><span>{name} · </span>{device}</>:name}</h1>
   {onRefresh&&<p>{device?uiText('正在操作这台设备的原房间、会话和文件。'):uiText('选择在线设备，在当前页面打开它的原房间与会话。')}</p>}
  </div>
  <div className="town-room-actions">
   <button className="town-secondary collaboration-back" aria-label={backLabel} title={backLabel} onClick={onDevices??onTown}><Icon name="chevron"/><span>{backLabel}</span></button>
   {onDevices&&<button className="town-secondary" onClick={onTown}>{uiText('返回小镇')}</button>}
   {onRefresh&&<button className="town-secondary collaboration-refresh" aria-label={uiText('刷新设备')} title={uiText('刷新设备')} disabled={refreshDisabled} onClick={onRefresh}><Icon name="refresh"/><span>{uiText('刷新设备')}</span></button>}
   {onReopen&&<button className="town-secondary" disabled={reopenDisabled} onClick={onReopen}>{uiText('重新打开')}</button>}
  </div>
 </header>;
}

function ConnectedHostBuilding({name,active,ready,onTown,children,currentHostId}:BuildingProps&{currentHostId?:string}){
 const [requestedHost,setRequestedHost] = useState(() => new URLSearchParams(location.search).get('collaboration'));
 const currentHost = currentHostId??computerBasePath().split('/')[2];
 const needsSelection = Boolean(requestedHost && requestedHost !== currentHost);
 const selectCurrentHost = () => {
  const url = new URL(location.href);
  url.searchParams.delete('collaboration');
  history.replaceState(history.state,'',url);
  setRequestedHost(null);
 };
 return <section className="town-building-content collaboration-building" aria-label={uiText('协作楼内容')}>
  <CollaborationHeading name={name} device="当前主机" onTown={()=>{selectCurrentHost();onTown();}}/>
  {needsSelection ? <><p className="town-notice" role="status">{uiText('当前控制室无法确认链接指定的设备。')}</p><button className="town-primary" onClick={selectCurrentHost}>{uiText('打开当前主机的房间')}</button></> : children(active && ready)}
 </section>;
}

function DeviceBuilding({name,active,ready,onReconnect,onTown,children,paired=false}:BuildingProps&{paired?:boolean}){
 const [directory,setDirectory]=useState<BrowserCollaborationDirectory|null>(null),[error,setError]=useState(''),[surfaceError,setSurfaceError]=useState(''),[accountRequired,setAccountRequired]=useState(false),[pending,setPending]=useState(''),[refresh,setRefresh]=useState(0),[verified,setVerified]=useState(false),[entered,setEntered]=useState(false),[fallback,setFallback]=useState(false),[directoryReady,setDirectoryReady]=useState(false);
 const [target,setTarget]=useState(()=>new URLSearchParams(location.search).get('collaboration')),[destination,setDestination]=useState<CollaborationDestination|null>(null);
 const lease=useRef<string|null>(null),mounted=useRef(true),owner=useRef<string|null>(null),reloadAfterLogin=useRef(false);
 const close=useCallback(()=>{const id=lease.current;lease.current=null;if(id)void collaborationBridge()?.close?.(id).catch(()=>{});setDestination(null);setSurfaceError('');},[]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;const id=lease.current;lease.current=null;if(id)void collaborationBridge()?.close?.(id).catch(()=>{});};},[]);
 useEffect(()=>{const again=()=>{if(!document.hidden)setRefresh(n=>n+1);};const storage=(event:StorageEvent)=>{if(event.key===ACCOUNT_CHANGE)again();};window.addEventListener('focus',again);window.addEventListener('online',again);window.addEventListener('storage',storage);return()=>{window.removeEventListener('focus',again);window.removeEventListener('online',again);window.removeEventListener('storage',storage);};},[]);
 useEffect(()=>{if(!active||!ready){setVerified(false);return;}let disposed=false,timer:ReturnType<typeof setTimeout>;const read=async()=>{try{
  const d=paired?await pairedCollaborationDevices():await collaborationDevices();if(disposed)return;
  if(!d){if(target&&directory){close();setEntered(false);throw Error('设备授权已改变，请重新选择。');}setFallback(true);setError('');return;}
  if(reloadAfterLogin.current&&!collaborationBridge()){const url=new URL(location.href);url.searchParams.set('town','1');url.searchParams.set('collaboration','');location.replace(url.href);return;}
  if(owner.current&&owner.current!==d.accountId){close();setTarget(null);setEntered(false);}owner.current=d.accountId;setDirectory(d);setAccountRequired(false);setDirectoryReady(true);
  const device=target?d.devices.find(x=>x.id===target):undefined;
  if(target&&(!device||(device as BrowserCollaborationDirectory['devices'][number]).access==='pairing-required')){close();if(!paired)setTarget(null);setEntered(false);setFallback(false);throw Error('设备授权已改变，请重新选择。');}
  // Discover new devices on the next entrance, without unmounting a current room.
  if(paired&&(fallback||d.devices.every(x=>x.id===d.currentHostId))){setFallback(true);setError('');return;}setFallback(false);
  if(target&&device?.connectionState==='unknown'){setVerified(!!destination);setError(destination?'账号服务连接待确认，已打开的会话保留。':'账号服务连接待确认，正在重连。');return;}
  if(target&&!device?.online)throw Error('目标设备暂时离线，连接恢复后继续。');
  if(paired&&target&&destination?.kind==='web'&&destination.url!==pairedCollaborationFrameURL(d,target,location.origin)){close();setEntered(false);throw Error('设备入口已改变，请重新打开。');}
  if(target&&!destination&&d.currentHostId!==target){setTarget(null);}
  if(target&&!destination&&d.currentHostId===target){assertCollaborationCapability(await apiGet('/api/codex-server'));if(disposed)return;setEntered(true);}
  setVerified(!!device?.online);setError('');
 }catch(e){if(!disposed){setVerified(false);setDirectoryReady(false);setError(errorText(e));const denied=[401,403].includes((e as {status?:number}).status??0)||(e as {code?:string}).code==='COLLABORATION_DIRECTORY_INVALID';const login=!paired&&((e as {code?:string}).code==='ACCOUNT_REQUIRED'||(e as {status?:number}).status===401);setAccountRequired(login);if(login||paired&&denied){reloadAfterLogin.current=login;close();setDirectory(null);setTarget(null);setEntered(false);setFallback(false);}}}finally{if(!disposed)timer=setTimeout(()=>void read(),10000);}};void read();return()=>{disposed=true;clearTimeout(timer);};},[active,ready,target,refresh,close,destination,paired,fallback]);
 const device=directory?.devices.find(d=>d.id===target);
 const back=()=>{close();setPending('');setTarget(null);setEntered(false);setVerified(false);setError('');const url=new URL(location.href);url.searchParams.delete('collaboration');history.replaceState(null,'',url);};
 const open=async(id:string)=>{close();const request=crypto.randomUUID();lease.current=request;setPending(id);setError('');try{const result=await openCollaboration(id,request,paired);if(!mounted.current||lease.current!==request)return;setDestination(result);setTarget(id);setEntered(false);setVerified(true);}catch(e){if(mounted.current&&lease.current===request){close();setError(errorText(e));setDirectoryReady(false);}}finally{if(mounted.current&&(lease.current===request||lease.current===null))setPending('');}};
 if(paired&&fallback)return <ConnectedHostBuilding name={name} active={active} ready={ready} onTown={onTown} currentHostId={directory?.currentHostId}>{children}</ConnectedHostBuilding>;
 return <section className="town-building-content collaboration-building" aria-label={uiText('协作楼内容')}>
  <CollaborationHeading name={name} device={device?.name} onDevices={target?back:undefined} onTown={()=>{back();onTown();}}
   onRefresh={()=>{if(!ready)onReconnect?.();setRefresh(n=>n+1);}} refreshDisabled={!!pending||!ready&&!onReconnect}
   onReopen={target&&(error||surfaceError)?()=>void open(target):undefined} reopenDisabled={!!pending}/>

 {surfaceError&&<p className="town-notice" role="status">{uiText(surfaceError)}</p>}{error&&<p className="town-notice" role="status">{uiText(error)}</p>}{accountRequired&&<div className="town-room-actions"><a className="town-primary" href="/account/" target="_blank" rel="noopener noreferrer">{uiText('登录云舱帐号')}</a><button className="town-secondary" onClick={()=>setRefresh(n=>n+1)}>{uiText('已登录，重新读取设备')}</button></div>}{!ready&&<p role="status">{uiText('连接已断开，内容和草稿保留，恢复后继续。')}</p>}
 {!target&&<div className="collaboration-devices">{directory?.devices.map(d=><button key={d.id} className="collaboration-device" disabled={!ready||!d.online||!!pending||d.access==='pairing-required'||paired&&!directoryReady} onClick={()=>void open(d.id)}><strong>{d.name}{d.id===directory.localHostId?uiText(' · 本机'):''}</strong><span>{d.id===directory.brainId?uiText('主机 · '):''}{d.connectionState==='unknown'?uiText('连接待确认'):d.online?uiText('在线'):uiText('离线')}{d.platform?' · '+d.platform:''}</span><small>{pending===d.id?uiText('正在检查连接…'):d.access==='pairing-required'?uiText('需完成控制室配对'):d.connectionState==='unknown'?uiText('正在重新确认连接…'):d.online?uiText('进入房间 →'):uiText('设备上线后可进入')}</small></button>)}</div>}
 {destination&&<CollaborationSurface key={destination.kind==='native'?destination.lease:destination.url} destination={destination} active={active&&ready&&verified} onError={setSurfaceError}/>}
 {!destination&&target&&entered&&children(active&&ready&&verified)}{target&&!entered&&!destination&&!error&&<p role="status">{uiText('正在确认目标设备和协作能力…')}</p>}
 </section>;
}
