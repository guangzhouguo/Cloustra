import {uiText} from './language';
import {useSyncExternalStore} from 'react';
import {directBrowserScope} from './message-route';
import {getRemoteTransfers,subscribeRemoteTransfers} from './remote-transport';
import './session-upload-indicator.css';

/** A session keeps its own upload progress even when another session is selected. */
export function SessionUploadIndicator({threadId,header=false}:{threadId:string;header?:boolean}){
 const scope=directBrowserScope();
 const rows=useSyncExternalStore(subscribeRemoteTransfers,getRemoteTransfers,getRemoteTransfers)
  .filter(row=>row.scope===scope&&row.kind==='upload'&&row.threadId===threadId);
 if(!rows.length)return null;
 const total=rows.reduce((n,row)=>n+row.total,0),loaded=rows.reduce((n,row)=>n+Math.min(row.loaded,row.total),0);
 const progress=rows.every(row=>row.phase==='processing')?'确认中':rows.some(row=>row.phase==='recovering')?'恢复中':total>0?`${Math.min(99,Math.floor(loaded/total*100))}%`: '上传中';
 const label=uiText('上传 {0} 项 · {1}',rows.length,uiText(progress));
 return <span className={`session-upload-indicator${header?' session-upload-header':''}`} role="status" aria-live="off" aria-label={label} title={label}>
  <span aria-hidden="true">↑</span><small>{rows.length>1?`${rows.length} · `:''}{uiText(progress)}</small>
 </span>;
}
