import {uiText} from '../language';
import type {WebsiteLogin} from '../../shared/web-password-crypto';
import {browserConnection} from './connection';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ACCOUNT_CHANGE} from '../account-devices';
import {apiPost,captureAccessCheck,getAccessSignal} from '../api';
import {websiteOrigin,type WebPasswordStatus} from '../../shared/web-passwords';
import {fillOffer,sealWebsiteFill,type FillScope} from '../../shared/website-fill';
import type {ChromeNode} from '../../shared/chrome-browser';
import type {SurfaceController} from '../chrome-browser/surface-frame';
import {WebsitePasswords,type PasswordPage} from './WebsitePasswords';

export function hasLoginForm(nodes:ChromeNode[]):boolean{
  return nodes.some(n=>n.tag!=='iframe'&&(n.tag==='input'&&n.attrs?.type?.toLowerCase()==='password'&&
    !/(new-password|one-time-code)/i.test(n.attrs?.autocomplete??'')||!!n.children&&hasLoginForm(n.children)));
}
interface SiteProps {
  onNotice:(message:string)=>void;scope:FillScope;controller:()=>SurfaceController|undefined;
  suggest:boolean;settling?:boolean;failed?:boolean;
}
type WebConnection=Awaited<ReturnType<typeof browserConnection>>;
const PREF='cloustra:password-prompt:';
type Preferences={global:string;site:string};
type Attempt={origin:string;documentId:string;connection:WebConnection;preferences:Preferences;
  login:WebsiteLogin;offered:boolean;deadline:number};
const identity=(c:WebConnection)=>JSON.stringify([c.binding.accountId,c.binding.brainId,c.sessionId]);
const proof=(status:WebPasswordStatus)=>JSON.stringify([status.salt,status.check?.iv,status.check?.data]);

// One site-password grant for this foreground workbench. Never persist a grant
// in browser storage or reuse it under a new session, brain or vault.
let grant:{identity:string;proof:string;token:string;lifetime:AbortController}|undefined;
function forget(){
  grant?.lifetime.abort();
  grant=undefined;
}
async function connectOwner(){
  const c=await browserConnection();
  if(grant&&grant.identity!==identity(c))forget();
  return c;
}
async function verify(c:WebConnection){
  try{await c.verify();}
  catch(error){if(grant?.identity===identity(c))forget();throw error;}
}
function remember(c:WebConnection,status:WebPasswordStatus,token:string){
  forget();
  if(!status.check||!token||!c.sessionId||document.hidden||getAccessSignal().aborted)throw Error('本次授权已失效。');
  const lifetime=new AbortController(),options={signal:lifetime.signal};
  grant={identity:identity(c),proof:proof(status),token,lifetime};
  getAccessSignal().addEventListener('abort',forget,options);
  window.addEventListener('pagehide',forget,options);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)forget();},options);
  window.addEventListener('storage',e=>{if(e.key===ACCOUNT_CHANGE||e.key===null)forget();},options);
}
async function preferencesFor(c:WebConnection,origin:string):Promise<Preferences>{
  const key=async(site:string)=>{
    const bytes=new TextEncoder().encode(JSON.stringify([c.binding.accountId,c.binding.brainId,site]));
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    return PREF+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  };
  // Retain existing site exceptions. The empty string is never a valid HTTPS origin.
  const [site,global]=await Promise.all([key(origin),key('')]);
  return {site,global};
}
function permitted(keys:Preferences){
  try{return localStorage.getItem(keys.global)!=='off'&&localStorage.getItem(keys.site)!=='never';}
  catch{return false;}
}
function controls(origin:string,connect:()=>Promise<WebConnection>,check:()=>void){
  const owner=async()=>{
    check();const c=await connect();await verify(c);check();return c;
  };
  const keys=async()=>{const value=await preferencesFor(await owner(),origin);check();return value;};
  const device:NonNullable<PasswordPage['device']>={
    persistent:false,
    async load(status){
      const c=await owner();
      if(grant&&(grant.identity!==identity(c)||grant.proof!==proof(status)))forget();
      return grant?.token;
    },
    async save(status,token){const c=await owner();check();remember(c,status,token);},
    async clear(){check();forget();}
  };
  const prompt:NonNullable<PasswordPage['prompt']>={
    async enabled(){return localStorage.getItem((await keys()).global)!=='off';},
    async set(value){
      const {global}=await keys();
      if(value)localStorage.removeItem(global);else localStorage.setItem(global,'off');
    },
    async blocked(){return localStorage.getItem((await keys()).site)==='never';},
    async block(value){
      const {site}=await keys();
      if(value)localStorage.setItem(site,'never');else localStorage.removeItem(site);
    }
  };
  return {device,prompt,async connect(){
    check();const c=await connect();check();
    return {...c,send:async(op:Parameters<WebConnection['send']>[0])=>{
      check();const result=await c.send(op);check();return result;
    }};
  }};
}

export function BrowserWebsitePasswords(props:SiteProps){
  const {tabId,leaseId,origin}=props.scope;
  if(websiteOrigin(origin)!==origin)return null;
  return <TabPasswords key={[tabId,leaseId,origin].join('|')} {...props}/>;
}
function TabPasswords(props:SiteProps){
  const [attempt,setAttempt]=useState<Attempt>(),[collapsed,collapse]=useState(false);
  const {scope:{documentId},failed,settling}=props;
  const active=useRef<Attempt>(undefined),ready=props.controller();
  const clear=useCallback(()=>{active.current=undefined;setAttempt(undefined);collapse(false);},[]);
  const accept=useCallback((value:Attempt)=>{setAttempt(value);collapse(false);},[]);
  useLayoutEffect(()=>{
    if(!attempt)return;
    const leftPage=attempt.offered&&(attempt.documentId!==documentId||settling||!ready);
    const remaining=attempt.deadline-Date.now();
    if(leftPage||remaining<=0||failed||document.hidden||!permitted(attempt.preferences)){clear();return;}
    active.current=attempt;
    const signal=getAccessSignal();
    const hidden=()=>{if(document.hidden)clear();};
    const account=(e:StorageEvent)=>{
      if(e.key===ACCOUNT_CHANGE||e.key===attempt.preferences.site||e.key===attempt.preferences.global||e.key===null)clear();
    };
    const timer=setTimeout(clear,remaining);
    signal.addEventListener('abort',clear);
    document.addEventListener('visibilitychange',hidden);window.addEventListener('storage',account);window.addEventListener('pagehide',clear);
    return()=>{
      active.current=undefined;
      clearTimeout(timer);signal.removeEventListener('abort',clear);
      document.removeEventListener('visibilitychange',hidden);window.removeEventListener('storage',account);window.removeEventListener('pagehide',clear);
    };
  },[attempt,failed,clear,documentId,settling,ready]);
  useLayoutEffect(()=>{
    if(!attempt||failed||!ready||settling)return;
    let generation=0,timer:ReturnType<typeof setTimeout>|undefined;
    const show=async(ticket:number)=>{
      try{
        await verify(attempt.connection);
        if(ticket!==generation||document.hidden||active.current!==attempt)return;
        if(Date.now()>=attempt.deadline||!permitted(attempt.preferences)){clear();return;}
        setAttempt({...attempt,documentId,offered:true,deadline:Date.now()+60000});
      }catch{if(ticket===generation)clear();}
    };
    // Only consider a settled, same-origin document whose sign-in form has
    // disappeared. A challenge or a new login invalidates a collapsed card too.
    const watch=()=>ready.watchWebsiteLoginResult(documentId,attempt.origin,state=>{
      const ticket=++generation;clearTimeout(timer);
      if(state==='blocked'||state==='form'&&(attempt.offered||attempt.documentId!==documentId)){clear();return;}
      if(state==='clear'&&!attempt.offered)timer=setTimeout(()=>void show(ticket),750);
    });
    let stop=watch();
    // The surface's structure-only observer expires after 16s. Keep watching
    // for a new SPA login during the remainder of the original 60s deadline.
    const renew=attempt.offered?setInterval(()=>{stop?.();stop=watch();},15000):undefined;
    return()=>{generation++;clearInterval(renew);clearTimeout(timer);stop?.();};
  },[attempt,documentId,ready,failed,settling,clear]);
  const page=useMemo<PasswordPage|undefined>(()=>{
    if(!attempt?.offered||collapsed)return;
    const check=()=>{
      if(active.current!==attempt||document.hidden||Date.now()>=attempt.deadline||!permitted(attempt.preferences))throw Error('登录授权已取消。');
    };
    return {
      ...controls(attempt.origin,async()=>attempt.connection,check),
      saved:()=>{clear();props.onNotice('已将这个网站的账号和密码加密保存到主机。');},
      origin:attempt.origin,submitted:true,hide:()=>collapse(true),
      async read(){await verify(attempt.connection);check();return attempt.login;},
      fill:async()=>{throw Error();}
    };
  },[attempt,clear,collapsed]);
  const reopen=async()=>{
    if(!attempt?.offered)return;
    try{
      await verify(attempt.connection);
      if(active.current!==attempt)return;
      if(document.hidden||Date.now()>=attempt.deadline||!permitted(attempt.preferences)){clear();return;}
      collapse(false);
    }catch{if(active.current===attempt)clear();}
  };
  return <><SitePasswords key={documentId} {...props} paused={!!attempt} offer={accept} cancel={clear}
      reopen={collapsed?reopen:undefined}/>
    {page&&<WebsitePasswords page={page} close={clear}/>}</>;
}
type SiteControls=SiteProps&{paused:boolean;offer:(value:Attempt)=>void;cancel:()=>void;reopen?:()=>Promise<void>};
function SitePasswords({scope,controller,suggest,onNotice,offer,paused,failed,settling,cancel,reopen}:SiteControls){
  const [open,setOpen]=useState(false),[filled,setFilled]=useState(false);
  const current=useRef(controller);current.current=controller;
  const notice=useRef(onNotice);notice.current=onNotice;
  const {tabId,leaseId,documentId,origin}=scope;
  const ready=controller(),generation=useRef(0),listening=useRef(false);
  const [revision,refresh]=useState(0);
  const lock=useCallback(()=>{generation.current++;setOpen(false);},[]);
  const signal=getAccessSignal();
  useLayoutEffect(()=>{
    const reset=()=>{lock();refresh(n=>n+1);};
    const storage=(e:StorageEvent)=>{if(e.key===ACCOUNT_CHANGE||e.key===null||e.key.startsWith(PREF))reset();};
    window.addEventListener('storage',storage);
    window.addEventListener('pagehide',reset);
    document.addEventListener('visibilitychange',reset);
    signal.addEventListener('abort',reset);
    return()=>{
      generation.current++;
      window.removeEventListener('storage',storage);
      window.removeEventListener('pagehide',reset);
      document.removeEventListener('visibilitychange',reset);
      signal.removeEventListener('abort',reset);
    };
  },[signal,lock]);
  useLayoutEffect(()=>{if(failed)lock();},[failed,lock]);
  // Dynamic forms can appear after the snapshot. Focus never opens a dialog.
  const [focused,setFocused]=useState(false);
  useEffect(()=>ready?.onLoginFocus(documentId,()=>{
    if(!suggest)setFocused(true);
    if(!listening.current)refresh(n=>n+1);
  }),[ready,documentId,suggest]);
  useLayoutEffect(()=>{if(paused)setFocused(false);},[paused]);
  const eligible=suggest||focused;
  useLayoutEffect(()=>{
    if(!eligible||!ready||open||paused||failed||settling||filled||document.hidden||signal.aborted)return;
    const ticket=generation.current,assertAccess=captureAccessCheck(signal);
    let live=true;
    const valid=()=>live&&generation.current===ticket&&!document.hidden&&ready===current.current();
    void (async()=>{
      const connection=await connectOwner(),preferences=await preferencesFor(connection,origin);
      if(!valid()||!permitted(preferences))return;
      // A replica has no form method or destination. The current host must
      // first confirm an eligible live form for this exact lease and document.
      assertAccess();
      fillOffer.parse(await apiPost('/api/browser/chrome/website-fill',{tabId,leaseId,documentId,origin,action:'prepare'}));
      await verify(connection);assertAccess();
      if(!valid()||!permitted(preferences))return;
      const expire=()=>{if(live)listening.current=false;};
      const submitted=(login:WebsiteLogin)=>{
        expire();
        if(!valid()||signal.aborted||!login?.username||!login.password||!permitted(preferences))return;
        assertAccess();
        offer({origin,documentId,connection,preferences,login,offered:false,deadline:Date.now()+15000});
      };
      listening.current=true;
      await ready.armWebsiteLogin(documentId,origin,submitted,expire);
    })().catch(()=>{if(live)listening.current=false;});
    return()=>{live=false;listening.current=false;ready.cancelWebsiteLogin();};
  },[eligible,ready,open,paused,failed,settling,filled,signal,revision,origin,tabId,leaseId,documentId,offer]);
  const page=useMemo<PasswordPage>(()=>{
    const ticket=generation.current,assertAccess=captureAccessCheck(signal),bound={tabId,leaseId,documentId,origin};
    const check=()=>{
      assertAccess();
      if(document.hidden||generation.current!==ticket)throw Error('登录页已变化，请重新打开网页密码。');
    };
    const prepare=async()=>{
      check();const value=await apiPost('/api/browser/chrome/website-fill',{...bound,action:'prepare'});check();return fillOffer.parse(value);
    };
    let connected:Promise<WebConnection>|undefined;
    const connect=()=>connected??=connectOwner().catch(error=>{connected=undefined;throw error;});
    return {
      ...controls(origin,connect,check),origin,
      async read(){
        await prepare();const surface=current.current();if(!surface)throw Error('登录表单尚未就绪。');
        return surface.readWebsiteLogin(documentId,origin);
      },
      async fill(login){
        const offer=await prepare(),sealed=await sealWebsiteFill(bound,offer,login);check();
        const result=await apiPost<{filled:boolean}>('/api/browser/chrome/website-fill',sealed);check();
        if(!result.filled)throw Error('网页填充未确认。');setFilled(true);notice.current('账号和密码已填入主机上的网页，请点登录继续。');
      },
    };
  },[tabId,leaseId,documentId,origin,open,signal]);
  const show=()=>{cancel();generation.current++;setOpen(true);};
  return <div className="website-password-offer">
    <button type="button" className="button" onClick={show}>{uiText('网页密码')}</button>
    {reopen&&<button type="button" className="button" aria-label={uiText('重新打开保存密码提示')} title={uiText('重新打开保存密码提示')} onClick={()=>void reopen()}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 14a6 6 0 1 0-3-3l-7 7v3h4v-3h3v-2z"/><circle cx="16" cy="8" r="1" fill="currentColor" stroke="none"/>
      </svg>
    </button>}
    {open&&<WebsitePasswords page={page} close={lock}/>}
  </div>;
}
