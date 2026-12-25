import {uiText} from '../language';
import {useCallback,useEffect,useState} from 'react';
import {ChromeBrowser,type ChromeSession} from './ChromeBrowser';
import {getDirectController,ensureServiceAccess} from '../api';
import {useMobileAccess} from '../MobileAccess';
type Command={kind:'open'|'navigate'|'back'|'forward'|'reload'|'read'|'route'|'manage';url?:string;requestId?:string;tabId?:string;value?:string};
type Bridge={windowId?:string;homepage?:boolean;ready():Promise<boolean>;onCommand(callback:(command:Command)=>void):()=>void;report(value:{url:string;title:string;loading:boolean;selected:boolean;tabId?:string;route:'local'|'cloud'|'direct';error:string}):Promise<boolean>;read(value:{requestId:string;text?:string;truncated?:boolean;error?:string}):Promise<boolean>};
declare global {interface Window {cloustraHostBrowser?:Bridge}}
/** All carriers terminate at the selected host's one persistent website profile. */
export function HostBrowserWorkspace({active,online,standalone=false,onOpenNavigation}:{active:boolean;online:boolean;standalone?:boolean;onOpenNavigation?:()=>void}){
 const access=useMobileAccess(),[session,setSession]=useState<ChromeSession>(),[error,setError]=useState(''),[authorized,setAuthorized]=useState(false),[retry,setRetry]=useState(0),bridge=typeof window==='undefined'?undefined:window.cloustraHostBrowser;
 useEffect(()=>{if(!active)return;const abort=new AbortController();setAuthorized(false);void ensureServiceAccess(abort.signal).then(()=>{if(!abort.signal.aborted){setError('');setAuthorized(true);}}).catch(reason=>{if(!abort.signal.aborted)setError(reason instanceof Error?reason.message:'浏览器授权暂未就绪');});return()=>abort.abort();},[active,retry]);
 const connected=useCallback((value:ChromeSession)=>setSession(value),[]);
 useEffect(()=>{
  if(!session||!bridge||!authorized)return;let closed=false,last='',tail=Promise.resolve();const abort=new AbortController(),direct=getDirectController();
  const report=()=>{if(closed)return;const state=session.getSnapshot(),tab=state.tabs.find(item=>item.tabId===state.selected),value={url:tab?.url??'',title:tab?.title??'新标签页',loading:state.busy||!!tab?.loading,selected:!!tab,tabId:tab?.tabId,route:access.mode==='local'?'local' as const:direct.snapshot.preference,error:state.error};const stamp=JSON.stringify(value);if(stamp!==last){last=stamp;void bridge.report(value).catch(()=>{});}};
  const ready=()=>new Promise<void>((resolve,reject)=>{const finish=(error?:Error)=>{clearTimeout(timer);stop();abort.signal.removeEventListener('abort',cancel);error?reject(error):resolve();},cancel=()=>finish(Error('浏览器连接已结束')),check=()=>{const state=session.getSnapshot();if(state.status==='offline'||state.status==='unavailable')finish(Error(state.error||'主机浏览器暂不可用'));else if(!state.busy&&state.status==='ready')finish();},stop=session.subscribe(check),timer=setTimeout(()=>finish(Error('网页尚未就绪，请稍后重试')),15000);abort.signal.addEventListener('abort',cancel,{once:true});if(abort.signal.aborted)cancel();else check();});
  const command=async(value:Command)=>{if(closed)return;setError('');
   if(value.kind==='manage'){session.managePages();return;}
   if(value.kind==='open'&&value.url){await session.open(value.url,undefined,value.requestId,value.tabId);return;}
   if(value.kind==='navigate'&&value.url&&!session.getSnapshot().tabs.some(tab=>tab.tabId===session.getSnapshot().selected)){await session.open(value.url);return;}
   if(value.kind==='route'){if(access.mode!=='local'&&(value.value==='cloud'||value.value==='direct'))direct.setPreference(value.value);report();return;}
   if(value.kind==='read'&&value.requestId){try{await session.settle();await bridge.read({requestId:value.requestId,...session.readText()});}catch(reason){await bridge.read({requestId:value.requestId,error:reason instanceof Error?reason.message:'网页读取暂未完成'});}return;}
   await session.settle();await ready();if(value.kind==='navigate'&&value.url)session.navigate(value.url);else if(value.kind==='back')session.back();else if(value.kind==='forward')session.forward();else if(value.kind==='reload')session.reload();
  };
  const stop=bridge.onCommand(value=>{tail=tail.then(()=>command(value)).catch(reason=>{if(!closed)setError(reason instanceof Error?reason.message:'网页操作暂未完成');});}),unsubscribe=session.subscribe(report),routeStop=direct.subscribe(report);report();void bridge.ready().catch(()=>setError('浏览器连接未就绪，请重新打开标签。'));
  return()=>{closed=true;abort.abort();stop();unsubscribe();routeStop();};
 },[session,bridge,access.mode,authorized]);
 return <div className={"host-browser-workspace"+(standalone?" host-browser-standalone":"")}>{error&&<p role="alert">{uiText(error)}<button onClick={()=>setRetry(value=>value+1)}>{uiText('重新连接')}</button></p>}<ChromeBrowser windowId={bridge?.windowId} interaction homepage onOpenNavigation={onOpenNavigation} embedded={!!bridge} embeddedHomepage={bridge?.homepage===true} active={active&&authorized} online={online} onSession={connected}/></div>;
}
