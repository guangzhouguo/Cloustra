import {uiText} from './language';
import {APP_SURFACE_CHANGE,appIsForeground} from './app-surface-visibility';
import { computerUrl } from './computer-scope';
import {createContext,useCallback,useContext,useEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import {apiGet,ApiResponseError,ApiTransportError,requirePairing,MAC_REACHABILITY_EVENT,captureAccessCheck,directSelected,getDirectController} from './api';
import {useMobileAccess} from './MobileAccess';
import {rememberCloudMessageOwners,cloudMessageLabel,mergeCloudMessages,type CloudMessage,type CloudState} from './cloud-session';
import './cloud-session.css';

interface Connection {enabled:boolean;state:CloudState|null;offline:boolean;error:string;refresh:()=>Promise<void>;post:(path:string,body:unknown)=>Promise<CloudMessage>}
const CloudContext=createContext<Connection>({enabled:false,state:null,offline:false,error:'',refresh:async()=>{},post:async()=>{throw Error('未启用远程连接');}});
export const useCloudSession=()=>useContext(CloudContext);
export function CloudSessionProvider({children}:{children:ReactNode}){
 const controller=getDirectController();
 const selection=useSyncExternalStore(controller.subscribe,()=>controller.snapshot,()=>controller.snapshot);
 const access=useMobileAccess(),enabled=access.mode==='public'&&!!access.cloudInbox&&selection.preference!=='direct';
 const [state,setState]=useState<CloudState|null>(null),[error,setError]=useState('');
 const [transportOffline,setTransportOffline]=useState(false);
 useEffect(()=>{
   const receive=(event:Event)=>setTransportOffline(!(event as CustomEvent<{reachable:boolean}>).detail.reachable);
   window.addEventListener(MAC_REACHABILITY_EVENT,receive);return()=>window.removeEventListener(MAC_REACHABILITY_EVENT,receive);
 },[]);
 const mounted=useRef(true),request=useRef<Promise<CloudState>|null>(null),pollAbort=useRef<AbortController|null>(null);
 const read=useCallback(()=>{
   if(directSelected())return Promise.reject(Error('直连模式不使用云端消息队列。'));
   if(request.current)return request.current;
   const abort=new AbortController();pollAbort.current=abort;
   const pending=apiGet<CloudState>('/api/cloud/state',abort.signal).then(async next=>{await rememberCloudMessageOwners(next.messages);return next;});request.current=pending;
   void pending.finally(()=>{if(request.current===pending)request.current=null;}).catch(()=>{});return pending;
 },[]);
 const refresh=useCallback(async()=>{try{const next=await read();if(mounted.current&&!directSelected()){setState(previous=>({...next,messages:mergeCloudMessages(previous?.messages??[],next.messages)}));setError('');}}catch(e){if(mounted.current&&appIsForeground())setError((e as Error).message);}},[read]);
 useEffect(()=>{mounted.current=true;if(!enabled){pollAbort.current?.abort();request.current=null;return;}const foreground=()=>{if(appIsForeground()&&navigator.onLine!==false)void refresh();else pollAbort.current?.abort();};foreground();const timer=setInterval(foreground,5000);document.addEventListener('visibilitychange',foreground);window.addEventListener('online',foreground);window.addEventListener(APP_SURFACE_CHANGE,foreground);return()=>{mounted.current=false;pollAbort.current?.abort();request.current=null;clearInterval(timer);document.removeEventListener('visibilitychange',foreground);window.removeEventListener('online',foreground);window.removeEventListener(APP_SURFACE_CHANGE,foreground);};},[enabled,refresh]);
 const post=useCallback(async(path:string,body:unknown)=>{
   const checkAccess=captureAccessCheck();const current=state??await read();checkAccess();if(directSelected())throw Error('直连模式不发送云端队列消息。');let response:Response;
   try{response=await fetch(computerUrl(path),{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Cloud-CSRF':current.csrfToken},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});}
   catch{throw new ApiTransportError('连接暂时中断，请重试同一条消息。');}
   let result;try{result=await response.json();}catch{throw new ApiTransportError('待送达','RESPONSE');}if(!response.ok){if(response.status===401)requirePairing();throw new ApiResponseError(result.error??'消息暂未确认，请重试。',response.status);}
   const message=result as CloudMessage;
   if(mounted.current)setState(previous=>({...previous??current,messages:mergeCloudMessages((previous??current).messages,[message])}));
   void refresh();return message;
 },[state,read,refresh]);
 return <CloudContext.Provider value={{enabled,state,offline:enabled&&(transportOffline||(state? !state.macOnline:access.macOnline===false)),error,refresh,post}}>{children}</CloudContext.Provider>;
}
export function CloudPendingMessages({messages,offline,onCancel,shown}:{messages:CloudMessage[];offline:boolean;onCancel:(id:string)=>void;shown?:ReadonlySet<string>}){
 // Keep the offline cancel action, but never repeat a bubble for an ordinary handoff.
 const visible=messages.filter(m=>m.status!=='cancelled'&&(m.status==='waiting'||!shown?.has(m.requestId)));
 if(!visible.length)return null;
 return <section className="cloud-session-messages" aria-label={uiText('待处理消息')}>{visible.map(message=>{
   const waiting=message.status==='waiting',failed=message.status==='failed';
   const warn=message.status==='needs_review'||waiting&&offline;
   return <div className="cloud-session-pending" key={message.requestId} data-cloud-request={message.requestId}>
     {(!shown?.has(message.requestId)||waiting&&visible.length>1)&&<p className="cloud-session-preview">{message.text}</p>}
     {(waiting||failed||warn)&&<div className="cloud-session-status">
       {failed&&<details className="send-status-detail" open><summary role="status">{uiText('未发送')}</summary><p>{message.detail||uiText('未完成发送，请检查后重试。')}</p></details>}
       {warn&&<span role="status">{cloudMessageLabel(message,offline)}</span>}
       {waiting&&<button type="button" onClick={()=>onCancel(message.requestId)}>{uiText('撤回')}</button>}
     </div>}
   </div>;
 })}</section>;
}
