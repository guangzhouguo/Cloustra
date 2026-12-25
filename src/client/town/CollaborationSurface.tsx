import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import {COLLABORATION_READY,COLLABORATION_VISIBILITY,type CollaborationDestination} from '../../shared/collaboration';
import {collaborationBridge} from './collaboration-client';
import {errorText} from '../api';

/** An independent target document keeps API, socket, drafts and tools bound to that host. */
export function CollaborationSurface({destination,active,onError}:{destination:CollaborationDestination;active:boolean;onError:(message:string)=>void}){
 const root=useRef<HTMLDivElement>(null),frame=useRef<HTMLIFrameElement>(null),[loaded,setLoaded]=useState(destination.kind==='native');
 const error=useRef(onError);error.current=onError;
 useEffect(()=>{
  if(destination.kind!=='web')return;
  const origin=new URL(destination.url).origin;
  const receive=(event:MessageEvent)=>{if(event.source!==frame.current?.contentWindow||event.origin!==origin||event.data?.type!==COLLABORATION_READY||event.data.hostId!==destination.hostId)return;clearTimeout(timer);if(event.data.error)error.current(String(event.data.error));else{setLoaded(true);error.current('');}};
  window.addEventListener('message',receive);const timer=setTimeout(()=>error.current('目标设备尚未打开协作页面。请确认目标设备和云端组件已更新，再重试。'),30000);
  return()=>{window.removeEventListener('message',receive);clearTimeout(timer);};
 },[destination]);
 useEffect(()=>{
  if(destination.kind==='web'){frame.current?.contentWindow?.postMessage({type:COLLABORATION_VISIBILITY,hostId:destination.hostId,active},new URL(destination.url).origin);return;}
  const bridge=collaborationBridge();if(!bridge)return;let disposed=false,previous='';
  const update=()=>{const r=root.current?.getBoundingClientRect();const bounds=active&&!document.hidden&&r?{x:r.x,y:r.y,width:r.width,height:r.height}:null;const key=JSON.stringify(bounds);if(key===previous)return;previous=key;void bridge.layout(destination.lease,bounds).catch(e=>{if(!disposed)error.current(errorText(e));});};
  const observer=new ResizeObserver(update);if(root.current)observer.observe(root.current);window.addEventListener('scroll',update,true);window.addEventListener('resize',update);document.addEventListener('visibilitychange',update);update();
  return()=>{disposed=true;observer.disconnect();window.removeEventListener('scroll',update,true);window.removeEventListener('resize',update);document.removeEventListener('visibilitychange',update);void bridge.layout(destination.lease,null).catch(()=>{});};
 },[destination,active,loaded]);
 return <div ref={root} className="collaboration-surface" aria-label={uiText('目标设备原工作区')}>{!loaded&&<p role="status">{uiText('正在连接目标设备的原工作区…')}</p>}{destination.kind==='web'&&<iframe ref={frame} title={uiText('协作设备原房间和会话')} src={destination.url} onLoad={()=>frame.current?.contentWindow?.postMessage({type:COLLABORATION_VISIBILITY,hostId:destination.hostId,active},new URL(destination.url).origin)}/>}</div>;
}
