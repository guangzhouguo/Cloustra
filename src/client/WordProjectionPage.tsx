import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {apiFile,apiGet,apiPost,ApiResponseError,errorText,getAccessSignal,getToken} from './api';
import {computerAssetUrl,computerStorageKey} from './computer-scope';
import {useService} from './hooks';
import {wordProjectionRequest} from '../shared/remote/word-projection';
const channel='butler-word-projection-v1',base='/api/experiments/word-projection';
export function WordProjectionPage(){
 const service=useService(),frame=useRef<HTMLIFrameElement>(null),session=useRef(crypto.randomUUID()),[revoked,setRevoked]=useState(false);
 const ready=!!service.data&&!revoked,scope=computerStorageKey('word-projection-v1:');
 const init=()=>frame.current?.contentWindow?.postMessage({channel,type:'init',session:session.current,storageScope:scope},location.origin);
 useEffect(()=>{
  if(!ready)return;
  const controller=new AbortController();let access=getAccessSignal(),inFlight=0;
  const revoke=()=>{controller.abort();setRevoked(true);try{for(const key of Object.keys(localStorage))if(key.startsWith(scope))localStorage.removeItem(key);}catch{}};
  const accessChanged=()=>{if(!getToken()){revoke();return;}access=getAccessSignal();access.addEventListener('abort',accessChanged,{once:true});};
  access.addEventListener('abort',accessChanged,{once:true});
  const receive=async(event:MessageEvent)=>{
   const v=event.data;if(event.source!==frame.current?.contentWindow||event.origin!==location.origin||v?.channel!==channel||controller.signal.aborted||!getToken())return;
   if(v.type==='ready'){init();return;}
   if(v.session!==session.current||v.type!=='request'||typeof v.id!=='string'||v.id.length>100||inFlight>=12)return;
   inFlight++;
   const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
   const reply=(status:number,body:unknown)=>{if(!controller.signal.aborted&&getToken())frame.current?.contentWindow?.postMessage({channel,type:'response',session:session.current,id:v.id,status,body},location.origin);};
   try{
    if(v.operation==='snapshot'){
     if(v.since!==undefined&&!/^[a-f0-9]{64}$/.test(v.since))throw Error('文档版本无效。');
     const body=await apiGet<{unchanged?:boolean}>(base+(v.since?'?since='+v.since:''),signal);reply(body.unchanged?204:200,body);
    }else if(v.operation==='apply'){reply(200,await apiPost(base+'/operations',wordProjectionRequest.parse(v.body),undefined,signal));}
    else if(v.operation==='download'){
     const blob=await apiFile(base+'/source',signal),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download='Word投影测试.docx';document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);reply(200,{downloaded:true});
    }else throw Error('未提供此文档操作。');
   }catch(error){
    const status=error instanceof ApiResponseError?error.status:503;
    let projection:unknown;if(status===409)try{projection=await apiGet(base,signal);}catch{}
    reply(status,{error:errorText(error),...(projection?{projection}:{})});
   }finally{inFlight--;}
  };
  window.addEventListener('message',receive);init();
  return()=>{controller.abort();access.removeEventListener('abort',accessChanged);window.removeEventListener('message',receive);};
 },[ready,scope]);
 const back=new URL(location.href);back.searchParams.delete('wordProjection');
 return <main style={{height:'100dvh',display:'flex',flexDirection:'column',minHeight:0}}>
  <nav aria-label={uiText('Word 实验导航')} style={{display:'flex',alignItems:'center',justifyContent:'space-between',padding:'8px 16px',gap:12,borderBottom:'1px solid var(--border,#dce3d9)'}}><a href={back.pathname+back.search}>{uiText('← 返回云舱')}</a><span>{uiText('Word 投影实验 · 测试文件')}</span></nav>
  {service.error&&<p role="alert">{uiText(service.error)}<button onClick={()=>service.reconnect()}>{uiText('重试连接')}</button></p>}
  {revoked?<p role="alert">{uiText('连接已失效，请返回云舱重新配对。')}</p>:ready?<iframe ref={frame} onLoad={init} title={uiText('Word 投影实验')} src={computerAssetUrl('/tools/word-projection/1/index.html')} referrerPolicy="no-referrer" style={{border:0,width:'100%',flex:1,minHeight:0,background:'#f3f5f0'}}/>:<p role="status">{uiText('正在连接你的主机…')}</p>}
 </main>;
}
