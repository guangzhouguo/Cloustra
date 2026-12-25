import {uiText} from '../language';
import {Icon} from '../icons';
import {useEffect,useRef,useState} from 'react';
import {apiGet,apiPost} from '../api';
import {computerBasePath,computerStorageKey,isPairedRoomAccess} from '../computer-scope';
import type {SessionPage} from '../../shared/human-browser';
import {connectNativeBrowser,nativeBridge} from './controller';
import {hostTaskPushAvailable,onResourceChange,resourcePushAvailable} from '../workspace-live-client';
import './human-browser.css';

// The native command channel belongs to the host. Switching conversations must
// neither restart its lease nor mount a second, unfiltered list of requests.
export function HumanBrowserConnection({ready}:{ready:boolean}){
 const scope=computerBasePath(),roomOnly=isPairedRoomAccess(),bridge=nativeBridge();
 useEffect(()=>{
  if(roomOnly||!ready||!bridge)return;
  return connectNativeBrowser(bridge,(path,body,signal)=>apiPost(path,body,26000,signal),()=>{},400,{
   available:hostTaskPushAvailable,
   subscribe:wake=>onResourceChange(kind=>{if(!kind||kind==='task-ready')wake();}),
  });
 },[roomOnly,ready,scope,bridge]);
 return null;
}

export function HumanBrowserInbox({ready,sessionId}:{ready:boolean;sessionId:string|undefined}){
 if(!ready||!sessionId||isPairedRoomAccess())return null;
 // A late response or failed action from another session cannot update this view.
 const scope=computerStorageKey('human-browser:'+sessionId);
 return <SessionBrowserInbox key={scope} sessionId={sessionId} scope={scope}/>;
}

// The older host returns *handoff history* at the same URL, including
// handed-back, cancelled, lost and still waiting requests. Only accept
// directory links, never a task or its receipt.
function sessionLinks(items:unknown,sessionId:string){
 const links=new Map<string,SessionPage>();
 if(Array.isArray(items))for(const item of items){
  if(!item||typeof item!=='object'||item.sessionId!==sessionId||typeof item.id!=='string'||!item.id||
   typeof item.label!=='string'||!item.label.trim()||'status' in item||'taskId' in item||'pageId' in item)continue;
  if(item.promptId!==undefined&&typeof item.promptId!=='string')continue;
  links.set(item.id,item);
 }
 return [...links.values()];
}

// Focusing a local tab needs no transfer. Remember opened or dismissed prompt IDs in
// this workbench, so returning to the conversation does not nag the user.
const promptKey=(page:SessionPage)=>page.id+':'+(page.promptId??'');
function openedPrompts(scope:string,manual=false):Set<string>{
 try{
  const storage=manual?localStorage:sessionStorage;
  const value:unknown=JSON.parse(storage.getItem(scope)??'[]');
  if(Array.isArray(value))return new Set(value.filter(id=>typeof id==='string'));
 }catch{/* Storage can be unavailable in embedded views. */}
 return new Set();
}

function SessionBrowserInbox({sessionId,scope}:{sessionId:string;scope:string}){
 const pages=(window as Window&{cloustraPages?:{show:(id:string)=>Promise<unknown>}}).cloustraPages;
 // Opening hides this prompt for this tab. An explicit dismissal also
 // survives closing and reopening the workbench on this device.
 const [opened,setOpened]=useState(()=>new Set([...openedPrompts(scope),...openedPrompts(scope,true)]));
 const handled=useRef(opened);
 const [requests,setRequests]=useState<SessionPage[]>([]);
 const [notice,setNotice]=useState<{key:string;message:string}>();
 const [opening,setOpening]=useState(()=>new Set<string>());
 useEffect(()=>{
  if(!pages)return;
  let alive=true;const abort=new AbortController();
  let reading=false,again=false,timer:ReturnType<typeof setTimeout>;
  const schedule=(ms:number)=>{clearTimeout(timer);timer=setTimeout(load,ms);};
  async function load(){
   if(!alive)return;
   if(reading){again=true;return;}
   reading=true;let failed=false;
   try{
    const result=await apiGet<{requests:unknown}>('/api/browser/human',abort.signal,12000);
    if(alive&&!again)setRequests(sessionLinks(result?.requests,sessionId));
   }catch{failed=true;if(alive)setRequests([]);}
   finally{
    reading=false;
    if(alive)schedule(again?0:failed||!resourcePushAvailable()?2000:30000);
    again=false;
   }
  }
  const detach=onResourceChange(kind=>{
   if(kind&&kind!=='human')return;
   if(reading)again=true;else schedule(40);
  });
  const refresh=()=>{if(!document.hidden)void load();};
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  void load();
  return()=>{window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);alive=false;detach();abort.abort();clearTimeout(timer);};
 },[sessionId,pages]);
 const pending=requests.filter(page=>!opened.has(promptKey(page)));
 if(!pages||!pending.length)return null;
 function dismiss(key:string,manual=false){
  // A late open must not undo a dismissal made while the transfer ran.
  const next=new Set([...handled.current,key].slice(-500));
  if(manual)try{
   const dismissed=openedPrompts(scope,true);
   dismissed.add(key);
   localStorage.setItem(scope,JSON.stringify([...dismissed].slice(-500)));
  }catch{/* Session-only storage is sufficient in private views. */}
  handled.current=next;
  try{sessionStorage.setItem(scope,JSON.stringify([...next]));}catch{/* Keep the in-memory result. */}
  setOpened(next);
  setNotice(current=>current?.key===key?undefined:current);
 }
 async function show(page:SessionPage){
  const key=promptKey(page);
  if(!pages||opening.has(key))return;
  setOpening(current=>new Set(current).add(key));setNotice(undefined);
  try{
   await pages.show(page.id);
   dismiss(key);
  }catch(error){
   if(!handled.current.has(key))setNotice({key,message:error instanceof Error?error.message.replace(/^Error invoking remote method .*?: (?:Error: )?/,''):'网页暂时无法打开。'});
  }finally{
   setOpening(current=>{const next=new Set(current);next.delete(key);return next;});
  }
 }
 return <div className="session-pages codex-interaction-card" role="group" aria-label={uiText('会话网页')} aria-live="polite">
  {pending.map(page=>{
   const key=promptKey(page);
   return <div key={key} className="session-page-prompt">
    <strong title={page.label}>{page.label}</strong>
    <button type="button" className="button" aria-label={uiText('打开网页 · ')+page.label}
     disabled={opening.has(key)} onClick={()=>void show(page)}>
     {opening.has(key)?uiText('正在打开'):uiText('打开网页')}<Icon name="external" size={15}/>
    </button>
    <button type="button" className="session-page-dismiss" title={uiText('关闭提示')}
     aria-label={uiText('关闭提示')+' · '+page.label} onClick={()=>dismiss(key,true)}><Icon name="close" size={18}/></button>
    {notice?.key===key&&<span className="session-pages-error" role="status">{notice.message}</span>}
   </div>;
  })}
 </div>;
}
