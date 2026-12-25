import {uiText} from './language';
import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import type {ChatGptLoginAction,ChatGptLoginFrame} from '../shared/chatgpt-browser';
import {apiPost,errorText} from './api';
import {verificationCoordinates} from './BrowserVerification';
import './chatgpt-browser.css';
const prefix='/api/browser/chatgpt/window/';
interface State {frame:ChatGptLoginFrame|null;busy:boolean;stale:boolean;error:string}
/** One modal owns one image and one serialized request. Input is never retried. */
export function createChatGptLoginSession(windowId:string,generation:string){
 let state:State={frame:null,busy:false,stale:true,error:''},closed=false,visible=true,epoch=0,flightId=0;
 let timer:ReturnType<typeof setTimeout>|undefined,flight:Promise<void>|undefined,controller:AbortController|undefined;
 const listeners=new Set<()=>void>(),update=(next:State)=>{state=next;listeners.forEach(f=>f());};
 const check=()=>!closed&&visible,stop=()=>{clearTimeout(timer);timer=undefined;};
 const schedule=()=>{stop();if(check()&&!flight&&!state.busy)timer=setTimeout(()=>{void refresh(true);},1200);};
 async function accept(value:ChatGptLoginFrame|undefined,ticket:number){
  if(!value)return;
  if(value.windowId!==windowId||value.generation!==generation||typeof value.id!=='string'||typeof value.origin!=='string'||!Number.isInteger(value.width)||value.width<1||value.width>4096||!Number.isInteger(value.height)||value.height<1||value.height>4096||typeof value.image!=='string'||value.image.length>8*1024*1024||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value.image))throw Error('登录画面无效，请重新打开窗口。');
  if(state.frame?.id!==value.id||state.frame.image!==value.image){const decoded=new Image();decoded.src=value.image;await decoded.decode();}
  if(check()&&ticket===epoch)update({...state,frame:state.frame?.id===value.id?state.frame:value,stale:false,error:''});
 }
 function execute(work:(signal:AbortSignal)=>Promise<ChatGptLoginFrame|undefined>){
  const ticket=epoch,id=++flightId;controller=new AbortController();const signal=controller.signal;
  const run:Promise<void>=(async()=>{try{await accept(await work(signal),ticket);}catch(error){if(check()&&ticket===epoch)update({...state,stale:true,error:errorText(error)+' 请核对画面，操作不会自动重发。'});}finally{if(flightId===id){flight=undefined;controller=undefined;}if(!closed&&ticket===epoch){update({...state,busy:false});schedule();}}})();
  flight=run;return run;
 }
 async function refresh(passive=false){
  if(!check()||flight||state.busy)return;
  if(!passive)update({...state,busy:true});
  return execute(signal=>apiPost<ChatGptLoginFrame|undefined>(prefix+'frame',{windowId,...(state.frame&&!state.stale?{previousFrameId:state.frame.id}:{})},5000,signal));
 }
 return {
  getSnapshot:()=>state,subscribe:(f:()=>void)=>{listeners.add(f);return()=>{listeners.delete(f);};},refresh,
  async input(action:ChatGptLoginAction){
   if(!check()||state.busy||state.stale||!state.frame)return;
   const target=state.frame,ticket=epoch;stop();update({...state,busy:true});if(flight)await flight;
   if(!check()||ticket!==epoch)return;
   if(state.frame?.id!==target.id){update({...state,busy:false,error:'网页已变化，请在新画面上操作。'});schedule();return;}
   return execute(signal=>apiPost<ChatGptLoginFrame>(prefix+'input',{requestId:crypto.randomUUID(),windowId,generation,frameId:target.id,action},20000,signal));
  },
  setVisible(next:boolean){if(next===visible)return;visible=next;epoch++;stop();controller?.abort();flight=undefined;update({...state,busy:false,stale:true});if(next)void refresh();},
  close(){if(closed)return;closed=true;epoch++;stop();controller?.abort();flight=undefined;state={frame:null,busy:false,stale:true,error:''};listeners.clear();void apiPost(prefix+'close',{windowId,requestId:crypto.randomUUID()},5000).catch(()=>{});},
 };
}
export function ChatGptBrowserLogin({windowId,generation,active,onClose}:{windowId:string;generation:string;active:boolean;onClose:()=>void}){
 const session=useMemo(()=>createChatGptLoginSession(windowId,generation),[windowId,generation]),state=useSyncExternalStore(session.subscribe,session.getSnapshot),[text,setText]=useState('');
 const activeRef=useRef(active);activeRef.current=active;
 useEffect(()=>{const visibility=()=>session.setVisible(activeRef.current&&!document.hidden);visibility();void session.refresh();document.addEventListener('visibilitychange',visibility);return()=>{document.removeEventListener('visibilitychange',visibility);session.close();};},[session]);
 useEffect(()=>{session.setVisible(active&&!document.hidden);},[active,session]);
 const disabled=state.busy||state.stale||!state.frame||!active;
 const submit=()=>{if(disabled||!text)return;const value=text;setText('');void session.input({kind:'text',text:value});};
 return <div className="chatgpt-login-backdrop"><section className="chatgpt-login" role="dialog" aria-modal="true" aria-label={uiText('ChatGPT 登录')}>
  <header><strong>{uiText('ChatGPT 登录')}</strong><button type="button" className="button" onClick={onClose}>{uiText('关闭登录窗口')}</button></header>
  <p>{uiText('真实网页 · ')}<strong>{state.frame?.origin??uiText('正在读取来源…')}</strong></p><p>{uiText('账号、密码和验证码由你直接输入网页。关闭窗口后主机保留登录。')}</p>
  <div className="chatgpt-login-image">{state.frame?<img alt={uiText('ChatGPT 实时网页')} src={state.frame.image} width={state.frame.width} height={state.frame.height} onClick={event=>{if(disabled)return;const target=verificationCoordinates(state.frame!,event.currentTarget.getBoundingClientRect(),event.clientX,event.clientY);if(target)void session.input({kind:'click',...target});}}/>:<p>{uiText('正在读取网页画面…')}</p>}</div>
  {state.error&&<p role="status">{uiText(state.error)}</p>}
  <div className="chatgpt-login-controls"><button type="button" className="button" disabled={state.busy} onClick={()=>void session.refresh()}>{uiText('刷新画面')}</button><button type="button" className="button" disabled={disabled} onClick={()=>void session.input({kind:'scroll',deltaY:-500})}>{uiText('向上滚动')}</button><button type="button" className="button" disabled={disabled} onClick={()=>void session.input({kind:'scroll',deltaY:500})}>{uiText('向下滚动')}</button></div>
  <form onSubmit={event=>{event.preventDefault();submit();}}><label>{uiText('网页输入内容')}<input type="password" autoComplete="off" maxLength={2000} value={text} onChange={event=>setText(event.target.value)}/></label><button className="button" disabled={disabled||!text}>{uiText('输入到网页')}</button></form>
  <div className="chatgpt-login-controls">{(['Tab','Shift+Tab','Enter','Space','Backspace','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape'] as const).map(key=><button className="button" type="button" key={key} disabled={disabled} onClick={()=>void session.input({kind:'key',key})}>{key}</button>)}</div>
 </section></div>;
}
