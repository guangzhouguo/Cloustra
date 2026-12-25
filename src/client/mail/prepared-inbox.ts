import {apiGet,ApiResponseError,captureAccessCheck,directSelected,getAccessMode,getAccessSignal} from '../api';
import {computerStorageKey,isPairedRoomAccess} from '../computer-scope';
import type {MailAccountSummary} from '../../shared/mail';
import type {HostArchive} from './useMailAccounts';
import type {WebmailAccount,WebmailBody} from '../webmail-bridge';

export type MailListing={accounts:MailAccountSummary[];webRooms?:HostArchive[];webArchiveUnavailable?:boolean};
export type MailIndex=Pick<WebmailAccount,'rows'|'total'|'updatedAt'|'folder'>&{
 saved:string[];stored?:number;nextCursor?:string;bodies?:WebmailBody[];
};
type Bundle={room:HostArchive;page?:MailIndex;pending?:Promise<MailIndex>;controller:AbortController};
type Visit={
 access:AbortSignal;scope:string;until:number;rooms:HostArchive[];bundles:Map<string,Bundle>;seed:boolean;selected?:string;
 timer?:ReturnType<typeof setTimeout>;dispose:()=>void;
};
const lifetime=300_000;
type Cleared=(denied:boolean)=>void;
const listeners=new Set<Cleared>();
const readyListeners=new Set<()=>void>();
export function onMailReady(fn:()=>void){
 readyListeners.add(fn);
 return ()=>{readyListeners.delete(fn);};
}
function notifyReady(){for(const fn of readyListeners)fn();}
// Only an authorized, complete first page may be mounted ahead of a visit.
export function preparedVisitKey(){
 const state=current();
 if(!state?.seed)return '';
 const room=state.rooms.find(r=>r.id===state.selected);
 if(!room||!preparedHead(room))return '';
 return JSON.stringify([state.scope,room.id,state.rooms.map(r=>[r.id,preparedHead(r)?.updatedAt,r.syncState])]);
}
export function onMailCleared(listener:Cleared){
 listeners.add(listener);
 return ()=>{listeners.delete(listener);};
}
let visit:Visit|undefined;
const scopeKey=()=>computerStorageKey('mail.visit:'+getAccessMode()+':'+directSelected());
function current(){
 return visit&&!isPairedRoomAccess()&&visit.access===getAccessSignal()&&!visit.access.aborted&&
  visit.scope===scopeKey()&&Date.now()<visit.until?visit:undefined;
}
function matches(a:HostArchive,b:HostArchive){
 return a.id===b.id&&a.provider===b.provider&&a.address===b.address;
}
export function clearMailVisit(denied=false){
 const previous=visit;
 if(!previous)return;
 visit=undefined;
 clearTimeout(previous.timer);
 previous.access.removeEventListener('abort',previous.dispose);
 for(const bundle of previous.bundles.values())bundle.controller.abort();
 previous.bundles.clear();previous.rooms=[];
 notifyReady();
 for(const listener of listeners)listener(denied);
}
export function deniedMailRead(error:unknown,room=true){
 return error instanceof ApiResponseError&&(error.status===401||error.status===403||room&&error.status===404);
}

// Share only this authorized runtime's prepared webpage mailboxes. Never put
// bodies, rows, addresses or browser session material in client storage.
export function preparedRooms(){const state=current();return state?.seed?state.rooms:undefined;}
export function rememberMailRooms(listing:MailListing,preload=false){
 if(isPairedRoomAccess()||getAccessSignal().aborted)return;
 const rooms=listing.webRooms?.filter(r=>r.prepared)??[];
 if(!rooms.length||listing.webArchiveUnavailable){clearMailVisit();return;}
 let state=current();
 if(!state){
  clearMailVisit();
  const access=getAccessSignal();
  state=visit={access,scope:scopeKey(),rooms,bundles:new Map(),until:0,seed:false,dispose:()=>clearMailVisit()};
  access.addEventListener('abort',state.dispose,{once:true});
 }
 clearTimeout(state.timer);
 state.until=Date.now()+lifetime;
 state.timer=setTimeout(state.dispose,lifetime);
 state.rooms=rooms;
 for(const [id,prior] of state.bundles){
  if(!rooms.some(r=>matches(r,prior.room))){
   prior.controller.abort();state.bundles.delete(id);
  }
 }
 let id='';
 try{id=localStorage.getItem(computerStorageKey('mail.selected.v1'))??'';}catch{/* optional */}
 // Never replace a protocol/legacy selection while the directory is loading.
 const selected=rooms.find(r=>r.id===id);
 const room=selected??(!listing.accounts.length&&listing.webRooms?.[0]?.prepared?rooms[0]:undefined);
 state.seed=!!room;state.selected=room?.id;
 notifyReady();
 if(!preload||document.hidden||!room)return;
 // Give the selected account first priority, then warm the other provider.
 // Joining either request is independent of the other mailbox's latency.
 const second=rooms.find(r=>r.provider!==room.provider);
 for(const target of second?[room,second]:[room]){
  void readHead(target).catch(()=>{/* A foreground visit can retry a transient miss. */});
 }
}
export function preparedHead(room:HostArchive){
 const bundle=current()?.bundles.get(room.id);
 // A new timestamp announces a change, not a revocation. Keep the last
 // verified head visible until the next response for this exact account.
 if(bundle&&matches(bundle.room,room))return bundle.page;
}

// At most two warm mailboxes. A click while the town fetch is in flight
// joins that request, even if React has already unmounted the town view.
export async function readHead(room:HostArchive,refresh=false):Promise<MailIndex>{
 const state=current();
 const url='/api/mail/web-rooms/'+encodeURIComponent(room.id)+'?prepared=true';
 if(!state||!state.rooms.some(r=>matches(r,room)))return apiGet<MailIndex>(url,getAccessSignal());
 const old=state.bundles.get(room.id);
 if(old&&matches(old.room,room)){
  if(old.pending){
   if(old.room.updatedAt>=room.updatedAt)return old.pending;
   // A stream of notifications during a slow transfer must not starve
   // the first screen. Follow a completed request with the newest head.
   const page=await old.pending;
   if(current()!==state||!state.rooms.some(r=>matches(r,room)))throw Error();
   if(page.updatedAt>=room.updatedAt)return page;
   const latest=state.rooms.find(r=>matches(r,room));
   if(!latest)throw Error();
   return readHead(latest.updatedAt>=room.updatedAt?latest:room);
  }
  if(!refresh&&old.page&&old.page.updatedAt>=room.updatedAt)return old.page;
 }
 old?.controller.abort();
 const bundle:Bundle={room,controller:new AbortController(),page:old&&matches(old.room,room)?old.page:undefined};
 state.bundles.delete(room.id);
 while(state.bundles.size>=2){
  const [id,evicted]=state.bundles.entries().next().value!;
  evicted.controller.abort();state.bundles.delete(id);
 }
 state.bundles.set(room.id,bundle);
 const guard=captureAccessCheck(bundle.controller.signal);
 const task=apiGet<MailIndex>(url,bundle.controller.signal).then(page=>{
  guard();
  if(current()!==state||state.bundles.get(room.id)!==bundle||page.updatedAt<room.updatedAt)throw Error();
  bundle.page=page;
  notifyReady();
  return page;
 }).catch(error=>{
  if(state.bundles.get(room.id)===bundle&&current()===state&&deniedMailRead(error))clearMailVisit(true);
  throw error;
 }).finally(()=>{bundle.pending=undefined;});
 bundle.pending=task;
 return task;
}
