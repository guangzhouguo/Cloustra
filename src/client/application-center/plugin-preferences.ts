import {useSyncExternalStore} from 'react';
import {useInstalledOnlyOffice,useOnlyOfficeConfigured} from './installed-packages';
import {computerStorageKey} from '../computer-scope';

const key=()=>computerStorageKey('application-center:disabled:v1');
const pinKey=()=>computerStorageKey('application-center:favorites:v1');
function readPins(scope:string){
  return read(scope)||read(computerStorageKey('mac-butler.market-pins'));
}
const changeEvent='cloustra-application-plugins-changed';
const memory=new Map<string,string>();

function read(scope=key()){
  const fallback=memory.get(scope);
  if(fallback!==undefined)return fallback;
  try{return localStorage.getItem(scope)??'';}catch{return '';}
}
function save(scope:string,value:string){
  try{localStorage.setItem(scope,value);memory.delete(scope);}
  catch{memory.set(scope,value);}
  window.dispatchEvent(new Event(changeEvent));
}
function parse(value:string):Set<string>{
  try{
    const list:unknown=JSON.parse(value);
    return new Set(Array.isArray(list)?list.filter((id):id is string=>typeof id==='string'):[]);
  }catch{return new Set();}
}
export function disabledApplications(){return parse(read());}
export async function setApplicationEnabled(id:string,enabled:boolean){
  const scope=key();
  const commit=()=>{
    if(scope!==key())throw Error('主机或账号已切换，请重新选择应用。');
    const disabled=disabledApplications();
    if(disabled.has(id)===!enabled)return;
    if(enabled)disabled.delete(id);else disabled.add(id);
    save(scope,JSON.stringify([...disabled]));
  };
  if(navigator.locks)await navigator.locks.request(scope,commit);
  else commit();
}
function subscribe(refresh:()=>void){
  window.addEventListener(changeEvent,refresh);
  window.addEventListener('storage',refresh);
  return ()=>{
    window.removeEventListener(changeEvent,refresh);
    window.removeEventListener('storage',refresh);
  };
}
function pinnedIds(value:string):Set<string>{
  if(value){
    try{
      const ids:unknown=JSON.parse(value);
      if(Array.isArray(ids)&&ids.length<=50&&ids.every(id=>typeof id==='string'))return new Set(ids);
    }catch{/* Start with the default pins if a stored preference is unreadable. */}
  }
  return new Set(['word','excel','pdf']);
}

export function useApplicationPins(){
  const scope=pinKey();
  const value=useSyncExternalStore(subscribe,()=>readPins(scope),()=> '');
  async function setPinned(id:string,pinned:boolean){
    const commit=()=>{
      if(scope!==pinKey())return;
      const ids=pinnedIds(readPins(scope));
      if(ids.has(id)===pinned)return;
      if(pinned)ids.add(id);else ids.delete(id);
      save(scope,JSON.stringify([...ids]));
    };
    if(navigator.locks)await navigator.locks.request(scope,commit);
    else commit();
  }
  return {ids:pinnedIds(value),setPinned};
}
export type ApplicationPins=ReturnType<typeof useApplicationPins>;

export function useApplicationInventory(){
  const configured=useOnlyOfficeConfigured();
  const office=useInstalledOnlyOffice();
  const disabled=parse(useSyncExternalStore(subscribe,read,()=> ''));
  if(!configured)disabled.add('onlyoffice');
  return {disabled,office:configured?office:null,officeConfigured:configured};
}
export function useDisabledApplications(){
  return useApplicationInventory().disabled;
}
