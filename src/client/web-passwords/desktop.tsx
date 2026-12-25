import {uiText,applyViewLanguage,type InterfaceLanguage} from '../language';
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {WebsitePasswords,type PasswordPage} from './WebsitePasswords';
import type {PasswordBinding} from '../../shared/web-passwords';
type Choice={username:string;alias?:string};
type SuggestionState='loading'|'ready'|'retry'|'unlock';
type Call=<T>(action:string,value?:unknown)=>Promise<T>;
function AccountSuggestions({origin,choices,call,state}:{origin:string;choices:Choice[];call:Call;state?:SuggestionState}){
  const [waiting,wait]=useState(false);
  const close=()=>void call('close').catch(()=>{});
  function choose(index:number){
    if(waiting)return;
    wait(true);
    void call('choose',index).catch(close);
  }
  return <dialog open aria-label={uiText('已保存的账号')} className="website-password-dialog login-suggestions"
      onKeyDown={e=>{if(e.key==='Escape')close();}}>
    <header>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 14a6 6 0 1 0-3-3l-7 7v3h4v-3h3v-2z"/><circle cx="16" cy="8" r="1" fill="currentColor" stroke="none"/>
      </svg>
      <bdi dir="ltr" title={origin}>{new URL(origin).host}</bdi>
      <button type="button" aria-label={uiText('关闭账号建议')} onClick={close}>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="m3 3 10 10M13 3 3 13"/>
        </svg>
      </button>
    </header>
    <div className="suggestion-list" aria-busy={waiting||state==='loading'}>
      {state&&state!=='ready'&&<div className="suggestion-status" role="status">
        <span>{state==='loading'?uiText('正在查找已保存的账号…'):state==='retry'?uiText('暂时无法读取账号'):uiText('需要核对网页密码')}</span>
        {state!=='loading'&&<button type="button" onClick={e=>{
          if(e.isTrusted)void call(state).catch(close);
        }}>{state==='retry'?uiText('重试'):uiText('打开网页密码')}</button>}
      </div>}
      {choices.map(({username,alias},index)=><button key={index} className="suggestion" aria-label={uiText('填入 ')+username}
          disabled={waiting} type="button" onClick={e=>{if(e.isTrusted)choose(index);}}>
        <span className="login-avatar" aria-hidden="true">{Array.from(alias||username)[0]?.toUpperCase()}</span>
        <span className="login-label"><bdi>{alias||username}</bdi><bdi>{alias?username:'••••••••'}</bdi></span>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 3 5 5-5 5"/>
        </svg>
      </button>)}
    </div>
  </dialog>;
}
interface DesktopPasswords {
  context():Promise<{language?:InterfaceLanguage;handle:string;origin:string;binding:PasswordBinding;submitted:boolean;asking:boolean;muted:boolean;suggestions?:Choice[];suggestionState?:SuggestionState}>;
  request<T>(handle:string,action:string,value?:unknown):Promise<T>;
  onHighlight(handler:(index:number)=>void):void;
  onDisplay(handler:(handle:string|null)=>void):void;
}
const api=(window as Window&{cloustraWebPassword?:DesktopPasswords}).cloustraWebPassword!;
const root=createRoot(document.getElementById('root')!);
let generation=0,observer:MutationObserver|undefined;
async function display(expected?:string|null){
  const ticket=++generation;
  observer?.disconnect();
  root.render(null);
  if(expected===null)return;
  const {handle,origin,binding,submitted,asking,muted,suggestions,suggestionState,language}=await api.context();
  if(generation!==ticket)return;
  await applyViewLanguage(language);
  if(generation!==ticket||expected&&expected!==handle)return;
  const call=<T,>(action:string,value?:unknown)=>api.request<T>(handle,action,value);
  const page:PasswordPage={
    origin,submitted,saved:()=>void call('finish').catch(()=>{}),hide:()=>void call('hide').catch(()=>{}),
    device:{persistent:true,load:status=>call('device-load',{status}),save:(status,token)=>call('device-save',{status,token}),clear:()=>call('device-clear')},
    prompt:{blocked:async()=>muted,block:value=>call('mute',value),enabled:async()=>asking,set:value=>call('preference',value)},
    connect:async()=>({binding,send:op=>call('send',op)}),
    read:()=>call('read'),fill:login=>call('fill',login),
  };
  if(suggestions)root.render(<AccountSuggestions key={ticket} choices={suggestions} state={suggestionState} origin={origin} call={call}/>);
  else root.render(<WebsitePasswords key={ticket} page={page} close={()=>void call('close').catch(()=>{})}/>);
  // Hidden Electron windows can throttle animation frames and ResizeObserver.
  // A DOM mutation also fires for the very first render while still hidden.
  let height=0;
  observer=new MutationObserver(()=>{
    const dialog=document.querySelector('dialog');
    if(!dialog||generation!==ticket)return;
    const list=dialog.querySelector<HTMLElement>('.suggestion-list');
    const next=list?Math.ceil(dialog.getBoundingClientRect().height)+16+Math.max(0,list.scrollHeight-list.clientHeight):dialog.scrollHeight+26;
    if(next!==height){height=next;void call('size',height).catch(()=>{});}
  });
  observer.observe(document.getElementById('root')!,{childList:true,subtree:true,attributes:true,characterData:true});
}
api.onHighlight(index=>{
  const buttons=document.querySelectorAll<HTMLButtonElement>('.suggestion-list .suggestion');
  buttons.forEach((button,i)=>button.classList.toggle('selected',index===i));
  buttons[index]?.scrollIntoView({block:'nearest'});
});
api.onDisplay(handle=>void display(handle).catch(()=>{}));
void display().catch(()=>{});
