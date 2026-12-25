import {uiText} from './language';
import {onResourceChange,resourcePushAvailable} from './workspace-live-client';
import {useEffect,useState} from 'react';
import {ServiceWindowSync,validServiceIdentity,type WindowSyncStatus} from './service-window-sync';
import './service-window-status.css';
declare const __BUTLER_BUILD__:{buildId:string}|undefined;
const loadedBuild=typeof __BUTLER_BUILD__==='undefined'?null:__BUTLER_BUILD__.buildId;

export function ServiceWindowStatus({enabled}:{enabled:boolean}){
  const [status,setStatus]=useState<WindowSyncStatus>('current');
  useEffect(()=>{
    if(!enabled||!loadedBuild||import.meta.env.DEV)return;
    let disposed=false,busy=false,controller:AbortController|null=null;
    const sync=new ServiceWindowSync(loadedBuild,()=>window.location.reload(),key=>{
      try{const previous=sessionStorage.getItem('butler.window-reload');sessionStorage.setItem('butler.window-reload',key);return previous===key;}catch{return false;}
    });
    const interact=()=>sync.interact();
    // Any interaction protects this window for its remaining lifetime. We cannot
    // infer whether an editor/attachment in a hidden workspace is saved.
    for(const name of ['pointerdown','keydown','input','change','paste','drop'])document.addEventListener(name,interact,true);
    const protectFrame=()=>{if(document.activeElement?.tagName==='IFRAME')interact();};
    window.addEventListener('blur',protectFrame);
    const check=async()=>{
      if(disposed||busy||document.hidden)return;busy=true;controller=new AbortController();
      const timeout=setTimeout(()=>controller?.abort(),4000);
      try{
        const response=await fetch('/api/health',{cache:'no-store',credentials:'same-origin',signal:controller.signal});
        if(!response.ok)throw Error('service unavailable');
        const value:unknown=await response.json();
        if(!validServiceIdentity(value))throw Error('service identity unavailable');
        if(!disposed)setStatus(sync.observe(value,!document.hidden));
      }catch{if(!disposed)setStatus(sync.fail());}
      finally{clearTimeout(timeout);busy=false;controller=null;}
    };
    const wake=()=>void check();
    // The state socket detects restarts. Keep a slow build check for asset-only updates.
    let timer:ReturnType<typeof setInterval>;
    const reset=()=>{clearInterval(timer);timer=setInterval(wake,resourcePushAvailable()?60000:5000);};
    const stop=onResourceChange(resource=>{if(!resource){reset();if(resourcePushAvailable())wake();}});
    reset();window.addEventListener('focus',wake);window.addEventListener('online',wake);document.addEventListener('visibilitychange',wake);void check();
    return()=>{disposed=true;controller?.abort();stop();clearInterval(timer);for(const name of ['pointerdown','keydown','input','change','paste','drop'])document.removeEventListener(name,interact,true);window.removeEventListener('blur',protectFrame);window.removeEventListener('focus',wake);window.removeEventListener('online',wake);document.removeEventListener('visibilitychange',wake);};
  },[enabled]);
  if(!enabled||status==='current')return null;
  return <aside className="service-window-status" role="status" aria-live="polite"><span>{status==='offline'?uiText('后台暂未响应，正在重试。'):uiText('后台或界面已更新。请先保存编辑内容，重新加载会清空未保存的内容。')}</span>{status==='update'&&<button type="button" onClick={()=>window.location.reload()}>{uiText('保存后重新加载')}</button>}</aside>;
}
