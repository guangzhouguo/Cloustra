import {captureAccessCheck} from './api';
import {computerStorageKey} from './computer-scope';
import {officeSessionId} from './town/office-session';

type Entry={check:()=>void;value:unknown};
type Owner=Window&{__cloustraWorkspaceReadsV1?:Map<string,Entry>};
const key=(name:string)=>computerStorageKey('workspace-read-v1:'+name);
/** Only an Office document owned by this same-origin, same-host workspace can borrow it. */
export function parentWorkspaceValue<T>(name:string):T|undefined{
 if(typeof window==='undefined'||window===window.parent||!window.frameElement?.closest('.office-session-window'))return;
 try{
  if(!officeSessionId(location.search)||window.parent.location.origin!==location.origin)return;
  const entry=(window.parent as Owner).__cloustraWorkspaceReadsV1?.get(key(name));entry?.check();return entry?.value as T|undefined;
 }catch{return;}
}
export function ownWorkspaceValue<T>(name:string,create:()=>T):T{
 const owner=window as Owner,entries=owner.__cloustraWorkspaceReadsV1??=new Map(),id=key(name),entry=entries.get(id);
 if(entry){try{entry.check();return entry.value as T;}catch{entries.delete(id);}}
 const value=create();entries.set(id,{check:captureAccessCheck(),value});return value;
}

/** Native iframe removal does not unmount its React tree; release parent-owned callbacks explicitly. */
export function subscribeWorkspaceOwner(subscribe:(listener:()=>void)=>()=>void,listener:()=>void){
 let stop:undefined|(()=>void)=subscribe(listener);
 const hide=()=>{stop?.();stop=undefined;};
 const show=()=>{if(!stop){stop=subscribe(listener);listener();}};
 window.addEventListener('pagehide',hide);window.addEventListener('pageshow',show);
 return()=>{hide();window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',show);};
}
