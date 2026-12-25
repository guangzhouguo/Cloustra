import React,{useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createChromeRenderSession} from '../../src/client/chrome-browser/render-session';
import {ChromeFullSurface} from '../../src/client/chrome-browser/ChromeFullSurface';
import {apiPost,setToken} from '../../src/client/api';
import {documentReadCache} from '../../src/client/document-read-cache';
setToken('fixture-token');
function Fixture(){const [online,setOnline]=useState(true),[active,setActive]=useState(true),session=useMemo(()=>createChromeRenderSession({scope:{tabId:'',documentId:'',leaseId:'',viewId:''}}),[]);
 useEffect(()=>{let live=true;void (async()=>{const tab=await apiPost<any>('/api/browser/chrome/tabs/open',{requestId:crypto.randomUUID(),url:new URL(location.href).searchParams.get('site')});const view=await apiPost<any>('/api/browser/chrome/render/mode',{tabId:tab.tabId,documentId:tab.documentId,leaseId:tab.leaseId,requestId:crypto.randomUUID(),mode:'full',width:Math.max(240,innerWidth),height:500});if(live)session.activate({tabId:tab.tabId,...view});})();return()=>{live=false;session.dispose();};},[session]);
 return <div style={{height:'100dvh',display:'flex',flexDirection:'column'}}><div><button onClick={()=>setOnline(!online)}>切换网络</button><button onClick={()=>{setActive(!active);void session.pause();}}>暂停显示</button></div><ChromeFullSurface gestureSupported session={session} active={active} online={online}/></div>;
}
(window as any).cacheWrites=[];for(const method of ['remember','save','read'] as const){const original=(documentReadCache as any)[method];if(original)(documentReadCache as any)[method]=function(path:string,...args:any[]){(window as any).cacheWrites.push(path);return original.call(this,path,...args);};}
createRoot(document.getElementById('root')!).render(<Fixture/>);
