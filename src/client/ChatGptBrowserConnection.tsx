import {uiText} from './language';
import {useEffect,useState} from 'react';
import type {ChatGptBrowserView} from '../shared/chatgpt-browser';
import {ordinaryProbePrompt} from '../shared/chatgpt-browser';
import {apiGet,apiPost,errorText,ApiResponseError} from './api';
import {computerBasePath} from './computer-scope';
import {ChatGptBrowserLogin} from './ChatGptBrowserLogin';
import './chatgpt-browser.css';
export function ChatGptBrowserConnection({active,online,appSessionId}:{active:boolean;online:boolean;appSessionId?:string}){
 const [view,setView]=useState<ChatGptBrowserView|null>(null),[error,setError]=useState(''),[unsupported,setUnsupported]=useState(false),[busy,setBusy]=useState(false),[window,setWindow]=useState<{windowId:string;generation:string}|null>(null);
 const scope=computerBasePath();
 const [probeRequest,setProbeRequest]=useState(()=>crypto.randomUUID());
 useEffect(()=>{
  let alive=true;const controller=new AbortController();
  const load=async()=>{if(!active||!online||document.hidden)return;try{const next=await apiGet<ChatGptBrowserView>('/api/browser/chatgpt',controller.signal);if(alive){setView(next);setError('');setUnsupported(false);}}catch(cause){if(alive&&!controller.signal.aborted){setError(errorText(cause));setUnsupported(cause instanceof ApiResponseError&&[404,503].includes(cause.status));}}};
  void load();const timer=setInterval(()=>void load(),5000);return()=>{alive=false;controller.abort();clearInterval(timer);};
 },[active,online,scope]);
 const open=async()=>{if(busy)return;setBusy(true);try{setWindow(await apiPost('/api/browser/chatgpt/window/open',{requestId:crypto.randomUUID()},30000));setError('');}catch(cause){setError(errorText(cause));}finally{setBusy(false);}};
 const verify=async(step:'start'|'continue')=>{
  if(busy||!appSessionId)return;setBusy(true);
  try{const next=await apiPost<ChatGptBrowserView>('/api/browser/chatgpt/verify/'+step,{requestId:step==='start'?probeRequest:crypto.randomUUID(),appSessionId,...(step==='continue'&&view?.probe?{probeId:view.probe.id}:{})},45000);setView(next);setError('');}catch(cause){setError(errorText(cause));}finally{setBusy(false);}
 };
 const probe=view?.probe&&view.probe.appSessionId===appSessionId?view.probe:undefined,disabled=!active||!online||busy||unsupported||!!window;
 const qualified=!!appSessionId&&!!probe&&view?.stage==='verified';
 return <section className="chatgpt-connection" aria-label={uiText('ChatGPT 网站连接')}><div><strong>{uiText('ChatGPT 普通聊天')}</strong><span>{qualified?uiText('原生连接已验证'):view?.stage==='verified'?uiText('网页登录可用，需核对当前会话'):view?.stage==='web-ready'?uiText('网页已登录，原生连接未验证'):uiText('云舱浏览器独立登录')}</span></div><p>{unsupported?uiText('当前主机尚未提供 ChatGPT 登录，请更新主机。'):error||view?.reason||uiText('使用已有 ChatGPT 账号，不需要 API Key。')}</p><button className="button" type="button" disabled={!online||busy||unsupported} onClick={()=>void open()}>{busy?uiText('正在打开…'):uiText('打开 ChatGPT 登录窗口')}</button>
 {appSessionId&&!unsupported?<details open={!!probe}><summary>{uiText('验证普通 Chat 与原生续聊')}</summary><p>{uiText('关闭登录窗口后验证。下面的固定消息会新建一条独立测试聊天；第二步需要你另行确认发送，不引用主会话。')}</p><pre aria-label={uiText('普通 Chat 验证消息')}>{ordinaryProbePrompt(probeRequest,'create')}</pre><button className="button" type="button" disabled={disabled} onClick={()=>void verify('start')}>{uiText('验证普通聊天连接')}</button>{probe&&<><pre aria-label={uiText('原生续聊验证消息')}>{ordinaryProbePrompt(probe.id,'continue')}</pre><button className="button" type="button" disabled={disabled||probe.phase==='starting'} onClick={()=>void verify('continue')}>{uiText('执行原生续聊验证')}</button></>}<button className="button" type="button" disabled={disabled} onClick={()=>setProbeRequest(crypto.randomUUID())}>{uiText('准备新的验证消息')}</button></details>:<p>{uiText('需要验证普通 Chat 时，请从 UW 的当前会话进入此页面。')}</p>}
 {window&&<ChatGptBrowserLogin key={scope+window.windowId} {...window} active={active&&online} onClose={()=>setWindow(null)}/>}</section>;
}
