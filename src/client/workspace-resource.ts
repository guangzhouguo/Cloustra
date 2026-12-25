import type {WorkspaceResource} from '../shared/workspace-live';
import {appIsForeground,APP_SURFACE_CHANGE} from './app-surface-visibility';
import {directSelected,getAccessMode,isPairedRoomAccess} from './api';
import {onResourceChange,resourcePushAvailable} from './workspace-live-client';
import {ownWorkspaceValue,parentWorkspaceValue,subscribeWorkspaceOwner} from './workspace-read-runtime';

function createReader<T>(resource:WorkspaceResource,read:(signal:AbortSignal)=>Promise<T>,legacyMs:number|null){
  const listeners=new Set<()=>void>();
  let controller:AbortController|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  let pending:Promise<void>|undefined,dirty=false,stop:(()=>void)|undefined;
  let value:T|undefined,error:unknown;
  function schedule(delay:number|null){
    clearTimeout(timer);
    if(delay!==null&&listeners.size&&appIsForeground())timer=setTimeout(refresh,delay);
  }
  function refresh():Promise<void>{
    clearTimeout(timer);
    if(!listeners.size||!appIsForeground())return Promise.resolve();
    if(pending){dirty=true;return pending;}
    const request=controller=new AbortController();
    pending=read(request.signal).then(next=>{
      if(!request.signal.aborted){value=next;error=undefined;}
    },reason=>{if(!request.signal.aborted)error=reason;}).finally(()=>{
      if(request.signal.aborted)return;
      pending=undefined;
      for(const notify of listeners)notify();
      if(dirty){dirty=false;schedule(60);}
      else if(legacyMs!==null&&(error||!resourcePushAvailable()))schedule(error?15000:legacyMs);
    });
    return pending;
  }
  const wake=()=>schedule(0);
  function listen(notify:()=>void){
    listeners.add(notify);
    if(listeners.size===1){
      stop=onResourceChange(kind=>{
        if(kind===resource||!kind)schedule(!kind&&!resourcePushAvailable()?legacyMs:60);
      });
      window.addEventListener('online',wake);
      window.addEventListener(APP_SURFACE_CHANGE,wake);
      document.addEventListener('visibilitychange',wake);
      void refresh();
    }
    return ()=>{
      listeners.delete(notify);
      if(listeners.size)return;
      stop?.();controller?.abort();clearTimeout(timer);
      pending=undefined;dirty=false;value=undefined;error=undefined;
      window.removeEventListener('online',wake);
      window.removeEventListener(APP_SURFACE_CHANGE,wake);
      document.removeEventListener('visibilitychange',wake);
    };
  }
  return {refresh,listen,current:()=>({value,error})};
}

// Only same-host Office frames can borrow the parent reader; never share a public payload between tabs.
export function workspaceResource<T>(resource:'friends'|'human'|'mail',read:(signal:AbortSignal)=>Promise<T>,legacyMs:number|null){
  const key='resource:'+getAccessMode()+':'+directSelected()+':'+resource;
  type Reader=ReturnType<typeof createReader<T>>;
  const reader=(!directSelected()&&!isPairedRoomAccess()&&parentWorkspaceValue<Reader>(key))||
    ownWorkspaceValue(key,()=>createReader(resource,read,legacyMs));
  return {refresh:reader.refresh,subscribe(receive:(value:T)=>void,fail?:(error:unknown)=>void){
    const notify=()=>{
      const {value,error}=reader.current();
      if(error)fail?.(error);
      else if(value!==undefined)receive(value);
    };
    const stop=subscribeWorkspaceOwner(reader.listen,notify);
    notify();return stop;
  }};
}
