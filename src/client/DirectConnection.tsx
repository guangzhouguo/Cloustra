import {uiText} from './language';
import {bindDesktopConsoleRoute} from './desktop-console-route';
import {directBrowserScope} from './message-route';
import {consoleDownloadBridge,transferPercent} from './DesktopTransferProgress';
import {useEffect,useSyncExternalStore} from 'react';
import {getDirectController} from './api';
import {useMobileAccess} from './MobileAccess';
import type {DirectSnapshot} from './direct-controller';
import {getRemoteTransfers,subscribeRemoteTransfers} from './remote-transport';
import {observeRemoteReceipts} from './remote-pending-reconciliation';
import './direct-connection.css';
export function useDirectConnection(){const controller=getDirectController();return useSyncExternalStore(controller.subscribe,()=>controller.snapshot,()=>controller.snapshot);}
export function directConnectionScope(snapshot:DirectSnapshot){
 const caps=snapshot.capabilities;
 if(snapshot.state==='suspended')return '直连暂时中断，暂停新操作并等待恢复；已有操作保留原连接，后台只查询已有回执，不会自动重发操作。也可手动选择云端。';
 if(snapshot.state==='reconnecting')return '正在恢复直连，尚未就绪；后台只查询已有回执，不会自动重发操作。也可手动选择云端。';
 if(snapshot.state==='connecting')return '正在建立直连，尚未就绪；也可手动选择云端。';
 if(snapshot.state!=='ready')return '直连尚未就绪，可重试直连或手动选择云端。';
 if(snapshot.version!=='direct-business-v2'||!caps)return '主机尚未确认完整业务直连能力，可重试直连或手动选择云端。';
 const missing=(['json','files','events','access','verification'] as const).filter(key=>!caps[key]);
 const names={json:'业务请求',files:'文件',events:'实时同步',access:'授权确认',verification:'网页验证'};
 if(missing.length)return `主机缺少部分直连能力（${missing.map(key=>names[key]).join('、')}）；相关功能不可用，可更新匹配的主机与界面，或手动选择云端。`;
 return '消息、文件、M、绘画与网页助手使用直连；界面资源与连接协商仍可使用云端。';
}
function ActiveTransfers(){
 const scope=directBrowserScope();
 const bridge=consoleDownloadBridge();
 const rows=useSyncExternalStore(subscribeRemoteTransfers,getRemoteTransfers,getRemoteTransfers).filter(row=>row.scope===scope);
 const downloads=rows.filter(row=>row.kind==='download'&&!bridge);
 const unscoped=rows.filter(row=>row.kind==='upload'&&!row.threadId&&!bridge?.uploads);
 const progress=downloads[0];
 const percent=progress?transferPercent(progress.loaded,progress.total):null;
 return <>
  {!!unscoped.length&&<span role="status" aria-live="off">{uiText('正在上传 ')}{unscoped.length}{uiText(' 项')}</span>}
  {progress&&<span className="connection-download-progress" role="status" aria-live="off" title={downloads.map(row=>row.name).join('\n')}>{downloads.length>1?uiText('下载 {0} 项', downloads.length):percent===null?uiText('正在下载'):uiText('下载 {0}%', percent)}</span>}
 </>;
}
export function DirectConnection({compact=false,ready=true,quiet=false}:{compact?:boolean;ready?:boolean;quiet?:boolean}){
 const access=useMobileAccess(),snapshot=useDirectConnection(),controller=getDirectController();
 useEffect(()=>{if(access.mode==='public'&&access.paired&&window.cloustraConsoleRoute)return bindDesktopConsoleRoute(controller,window.cloustraConsoleRoute);},[access.mode,access.paired,controller]);
 useEffect(()=>{
  if(access.mode!=='public'||!access.paired)return;
  return observeRemoteReceipts(snapshot.preference);
 },[access.mode,access.paired,snapshot.preference]);
 if(access.mode!=='public')return null;
 const labels={idle:'直连未连接',connecting:'正在建立直连…',suspended:'直连暂时中断，等待恢复…',reconnecting:'正在恢复直连…',ready:'直连已就绪',disconnected:'直连已断开',unavailable:'直连不可用'};
 return <section className={`direct-connection${compact?' compact':''}${quiet?' mobile-quiet':''}${snapshot.preference==='cloud'||snapshot.state==='ready'?' is-healthy':''}`} aria-label={uiText('全局连接方式')}>
  <div role="group" aria-label={uiText('选择连接方式')}><button type="button" aria-pressed={snapshot.preference==='cloud'} onClick={()=>controller.setPreference('cloud')}>{uiText('云端')}</button><button type="button" aria-pressed={snapshot.preference==='direct'} disabled={!ready} onClick={()=>controller.setPreference('direct')}>{uiText('直连（实验）')}</button></div>
  <span className="direct-summary" role="status" aria-live="polite" title={snapshot.preference==='direct'?directConnectionScope(snapshot):undefined}>{snapshot.preference==='cloud'?uiText('使用云端'):labels[snapshot.state]}</span>
  {snapshot.preference==='direct'&&snapshot.state!=='ready'&&snapshot.state!=='connecting'&&snapshot.state!=='suspended'&&snapshot.state!=='reconnecting'&&<button type="button" onClick={()=>controller.retry()}>{uiText('重试直连')}</button>}
  {snapshot.preference==='direct'&&snapshot.reason&&<p role="status">{uiText(snapshot.reason)}</p>}
  <ActiveTransfers/>
 </section>;
}
