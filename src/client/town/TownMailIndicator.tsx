import {lazy,createContext,useEffect,useState,useSyncExternalStore,useImperativeHandle,useTransition,type Ref,type ReactNode} from 'react';
import {rememberMailRooms,clearMailVisit,deniedMailRead,onMailReady,preparedVisitKey,type MailListing} from '../mail/prepared-inbox';
import {apiGet,directSelected,getAccessMode,getAccessSignal,getToken,isPairedRoomAccess} from '../api';
import {documentSurfaceVisible,watchDocumentSurface} from '../app-surface-visibility';
import {computerStorageKey} from '../computer-scope';
import {workspaceResource} from '../workspace-resource';

export const TownMailUnread=createContext(false);

// Even a cached dynamic import takes a Suspense turn with React.lazy.
// After a successful warmup, mount the actual component synchronously.
type Office=typeof import('./TownPostOffice').TownPostOffice;
let loadedOffice:Office|undefined;
const loadedListeners=new Set<()=>void>();
const subscribeOffice=(notify:()=>void)=>{
 loadedListeners.add(notify);
 return ()=>{loadedListeners.delete(notify);};
};
const getOffice=()=>loadedOffice;
const loadOffice=()=>import('./TownPostOffice').then(({TownPostOffice})=>{
 loadedOffice=TownPostOffice;
 for(const notify of loadedListeners)notify();
 return {default:TownPostOffice};
});
const LazyOffice=lazy(loadOffice);
export type OfficeEntrance={activate:(enter:()=>void)=>void};
export function TownPostOffice({open,entrance,...props}:Parameters<Office>[0]&{open:boolean;entrance:Ref<OfficeEntrance>}){
 const available=useSyncExternalStore(subscribeOffice,getOffice);
 const warm=useSyncExternalStore(onMailReady,preparedVisitKey);
 // Reveal the already laid-out inbox in the urgent click update. Dismantling
 // the town map and switching the surrounding workspace can follow separately.
 const [revealing,transition]=useTransition();
 useImperativeHandle(entrance,()=>({activate(enter){
  if(!open&&available&&warm&&warm===preparedVisitKey())transition(enter);
  else enter();
 }}),[available,warm,open]);
 // Keep the same mounted list when revealing it. Leaving the post office
 // discards the active reader, dialogs and any live website before prewarming.
 const [visit,setVisit]=useState({open,key:warm,cycle:0});
 let current=visit;
 if(open!==visit.open||!open&&warm!==visit.key){
  current={open,key:open?visit.key:warm,cycle:visit.cycle+Number(!open)};
  setVisit(current);
 }
 if(!open&&(!warm||!available))return null;
 const Office=available??LazyOffice;
 return <Office key={current.cycle} {...props} preview={!open&&!revealing} revealing={revealing&&!open} ready={(open||revealing)&&props.ready}/>;
}

async function readUnread(signal:AbortSignal){
 // Fetch the UI chunk in parallel with the directory, before any click.
 if(!loadedOffice&&!document.hidden)void loadOffice().catch(()=>{});
 const listing=await apiGet<MailListing>('/api/mail/accounts',signal).catch(error=>{
  if(!signal.aborted&&deniedMailRead(error))clearMailVisit(true);
  throw error;
 });
 const {accounts,webRooms}=listing;
 if(signal.aborted||!Array.isArray(accounts))return false;
 rememberMailRooms(listing,true);
 return accounts.some(a=>(a?.inboxSummary?.unread??0)>0)||!!webRooms?.some(room=>
  (room.unread??0)>0&&!accounts.some(a=>a.provider===room.provider&&a.address.toLowerCase()===room.address.toLowerCase()));
}

// The signed-in workspace and the town badge share one live reader. Start
// fetching before the town layout is requested, including on phone entry.
export function usePreparePostOffice(enabled:boolean,badge=false){
 const access=getAccessSignal(),scope=computerStorageKey('mail.badge:'+getAccessMode()+':'+directSelected());
 const allowed=enabled&&!!getToken()&&!isPairedRoomAccess()&&!access.aborted;
 const [mark,setMark]=useState<{scope:string;access:AbortSignal}|null>(null);
 useEffect(()=>{
  if(!allowed){setMark(null);return;}
  let stop:(()=>void)|undefined;
  function update(visible:boolean){
   stop?.();stop=undefined;setMark(null);
   if(visible&&!access.aborted){
    stop=workspaceResource('mail',readUnread,null).subscribe(unread=>setMark(unread&&badge?{scope,access}:null),()=>setMark(null));
   }
  }
  const unwatch=watchDocumentSurface(document,update),clear=()=>update(false);
  access.addEventListener('abort',clear,{once:true});
  update(documentSurfaceVisible(document));
  return ()=>{unwatch();stop?.();access.removeEventListener('abort',clear);};
 },[allowed,scope,access,badge]);
 return allowed&&mark?.scope===scope&&mark.access===access;
}

export function TownMailIndicator({enabled,children}:{enabled:boolean;children:ReactNode}){
 const unread=usePreparePostOffice(enabled,true);
 return <TownMailUnread.Provider value={unread}>{children}</TownMailUnread.Provider>;
}
