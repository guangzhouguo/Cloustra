import {uiText} from '../language';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {authorizeWebsiteDevice,openDeviceWebsite,openWebsitePasswords,validateLogin,type PasswordTransport,type SavedWebsiteLogin,type WebsiteLogin} from '../../shared/web-password-crypto';
import type {PasswordBinding,WebPasswordStatus} from '../../shared/web-passwords';
import './website-passwords.css';

export interface PasswordPage {
  origin:string;submitted?:boolean;saved?():void;hide?():void;
  prompt?:{enabled():Promise<boolean>;set(value:boolean):Promise<void>;blocked?():Promise<boolean>;block?(value:boolean):Promise<void>};
  device?:{
    persistent:boolean;
    load(status:WebPasswordStatus):Promise<string|undefined>;
    save(status:WebPasswordStatus,token:string):Promise<void>;
    clear():Promise<void>;
  };
  connect():Promise<{binding:PasswordBinding;send:PasswordTransport;sessionId?:string}>;
  read():Promise<WebsiteLogin>;
  fill(login:WebsiteLogin):Promise<void>;
}
type Vault=Awaited<ReturnType<typeof openWebsitePasswords>>;
type Connection=Awaited<ReturnType<PasswordPage['connect']>> & {status:WebPasswordStatus};
export function WebsitePasswords({page,close}:{page:PasswordPage;close:()=>void}){
  if(page.submitted)return <SaveOffer page={page} close={close}/>;
  return <SiteAccounts page={page} close={close}/>;
}
type PanelProps={page:PasswordPage;close:()=>void};
const legacy=(error:unknown)=>(error as {code?:string})?.code==='legacy';
async function trustedSite(page:PasswordPage,c:Connection){
  const token=await page.device?.load(c.status);
  if(!token)return;
  return openDeviceWebsite(c.binding,page.origin,c.status,token,c.send);
}
function TrustDevice({trust,setTrust}:{trust:boolean;setTrust:(value:boolean)=>void}){
  return <label className="website-password-prompt website-trust">
    <input type="checkbox" checked={trust} onChange={e=>setTrust(e.target.checked)}/>
    <span>{uiText('信任这台电脑')}<small>{uiText('首次使用需验证密码库口令。信任后可直接保存网页密码，点选账号即可填入。')}</small></span>
  </label>;
}
function SiteAccounts({page,close}:PanelProps){
  const [connection,setConnection]=useState<Connection>(),[vault,setVault]=useState<Vault>(),[rows,setRows]=useState<SavedWebsiteLogin[]>([]);
  const [phrase,setPhrase]=useState(''),[confirmation,setConfirmation]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [muted,setMuted]=useState(false),[trusted,setTrusted]=useState(false),[trust,setTrust]=useState(true);
  const [asking,setAsking]=useState(false),[query,setQuery]=useState('');
  const [busy,setBusy]=useState(false),[retry,setRetry]=useState(0),[remove,setRemove]=useState<string>(),[manual,setManual]=useState<'add'|SavedWebsiteLogin>();
  const [username,setUsername]=useState(''),[password,setPassword]=useState(''),[alias,setAlias]=useState('');
  const [replace,setReplace]=useState<{login:WebsiteLogin;alias?:string}>();
  const active=useRef(true),locking=useRef(false),panel=useRef<HTMLDialogElement>(null);
  const dismiss=useRef(close);dismiss.current=close;
  const lock=()=>{active.current=false;dismiss.current();};
  useLayoutEffect(()=>{
    const dialog=panel.current;if(dialog&&!dialog.open)dialog.showModal();
    const timer=setTimeout(lock,5*60000);
    return ()=>{clearTimeout(timer);dialog?.close();};
  },[]);
  useEffect(()=>{
    let current=true;active.current=true;
    void (async()=>{try{const c=await page.connect();const status=await c.send({action:'status'}) as WebPasswordStatus;
      if(!current)return;
      const data={...c,status};
      const [enabled,blocked]=await Promise.all([page.prompt?.enabled(),page.prompt?.blocked?.()]);
      if(!current)return;
      setAsking(!!enabled);setMuted(!!blocked);setConnection(data);
      try{
        const opened=await trustedSite(page,data);
        if(!current||!opened)return;
        setTrusted(true);
        const list=await opened.list();
        if(current){setVault(opened);setRows(list);}
      }catch(error){
        if(current)setMessage(legacy(error)?'请用密码库口令核对旧版账号。':'请重新解锁此网站的账号。');
      }
    }catch{if(current)setError('请确认已登录本人的云舱账号，并已连接支持网页密码的主机。');}})();
    return ()=>{current=false;active.current=false;};
  },[page,retry]);
  const run=async(work:()=>Promise<void>)=>{
    if(locking.current||!active.current)return;locking.current=true;setBusy(true);setError('');setMessage('');
    try{await work();}catch(reason){if(active.current)setError(reason instanceof Error?reason.message:'操作未确认，请重新打开核对。');}
    finally{locking.current=false;if(active.current)setBusy(false);}
  };
  async function unlock(){
    if(!connection)return;
    const value=phrase,confirm=confirmation;setPhrase('');setConfirmation('');
    await run(async()=>{
      if(!connection.status.check&&value!==confirm)throw Error('两次输入的密码库口令不同。');
      let status=connection.status;
      if(page.device?.persistent&&trust){
        const grant=await authorizeWebsiteDevice(connection.binding,status,value,connection.send);
        if(!active.current)return;
        await page.device.save(grant.status,grant.token);
        if(!active.current)return;
        status=grant.status;setTrusted(true);
      }
      const opened=await openWebsitePasswords(connection.binding,page.origin,status,value,connection.send);
      const saved=await opened.list();
      if(!active.current)return;
      if(active.current){setVault(opened);setRows(saved);}
    });
  }
  function edit(row?:SavedWebsiteLogin){
    setRemove(undefined);setUsername(row?.username??'');setPassword('');setAlias(row?.alias??'');setManual(row??'add');
  }
  function finishEdit(){
    setManual(undefined);setUsername('');setPassword('');setAlias('');setRemove(undefined);
  }
  async function remember(input:WebsiteLogin,name?:string,confirmed=false){
    if(!vault||!active.current)return;
    const login=validateLogin(input);
    const existing=rows.find(row=>row.username===login.username);
    if(!confirmed&&existing){
      setReplace({login,alias:name});return;
    }
    setReplace(undefined);
    await vault.save(login,rows,name);
    if(!active.current)return;
    finishEdit();setQuery('');
    setMessage(confirmed?'已更新主机中的密码。':'已保存到你的主机。');
    setRows(await vault.list());
  }
  async function saveManual(){
    if(!vault||!manual)return;
    if(manual!=='add'&&!password){
      await vault.rename(manual,alias);
      if(!active.current)return;
      finishEdit();setQuery('');setMessage('已更新账号别名。');setRows(await vault.list());return;
    }
    setPassword('');
    await remember({username,password},manual==='add'&&!alias.trim()?undefined:alias);
  }
  async function fill(row:SavedWebsiteLogin){
    if(!vault)return;
    // Another device may have removed or replaced a login since this picker was unlocked.
    const login=await vault.readCurrent(row);
    if(!active.current)return;
    if(!login){
      setRows(await vault.list());setRemove(undefined);setQuery('');
      throw Error('此账号已在其他设备更新或删除，列表已刷新。请重新选择。');
    }
    await page.fill(login);
    if(active.current)lock();
  }
  const keyword=query.trim().toLowerCase();
  const matches=rows.filter(row=>row.username.toLowerCase().includes(keyword)||row.alias?.toLowerCase().includes(keyword));
  return <dialog ref={panel} className="website-password-dialog" aria-label={uiText('主机网页密码')} onCancel={event=>{event.preventDefault();lock();}}>
    <header><div><h2>{uiText('个人密码串 · 网页密码')}</h2><p dir="ltr">{page.origin}</p></div><button type="button" aria-label={uiText('关闭网页密码')} onClick={lock}>{uiText('关闭')}</button></header>
    {!connection&&!error&&<p role="status">{uiText('正在连接你的主机…')}</p>}
    {!connection&&error&&<button type="button" onClick={()=>{setError('');setRetry(r=>r+1);}}>{uiText('重新连接')}</button>}
    {connection&&page.prompt&&!replace&&!manual&&<section className="website-site-options">
      <label className="website-password-prompt"><input type="checkbox" checked={asking} disabled={busy} onChange={e=>{
        const value=e.target.checked;void run(async()=>{await page.prompt!.set(value);setAsking(value);});
      }}/>{uiText('询问是否保存密码')}</label>
      {page.prompt.block&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await page.prompt!.block!(!muted);setMuted(!muted);})}>
        {muted?uiText('恢复本站保存提示'):uiText('本站不再提示')}
      </button>}
      {page.device&&trusted&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{await page.device!.clear();lock();})}>
        {page.device.persistent?uiText('取消信任这台电脑'):uiText('锁定网页密码')}
      </button>}
    </section>}
    {connection&&!vault&&<form className="website-password-setup" onSubmit={event=>{event.preventDefault();void unlock();}}>
      <PhraseFields create={!connection.status.check} {...{phrase,setPhrase,confirmation,setConfirmation}}/>
      {page.device?.persistent&&!trusted&&<TrustDevice {...{trust,setTrust}}/>}
      <button className="website-save" disabled={busy}>{connection.status.check?uiText('解锁此网站的账号'):uiText('创建密码库')}</button>
    </form>}
    {vault&&replace&&<section className="website-password-change">
      <h3>{uiText('确认更新密码')}</h3>
      <p>{uiText('本站已保存账号 ')}<bdi>{replace.login.username}</bdi>{uiText('。更新后，你的其他设备也将使用新密码。')}</p>
      <button type="button" disabled={busy} onClick={()=>void run(()=>remember(replace.login,replace.alias,true))}>{uiText('确认更新')}</button>
      <button type="button" disabled={busy} onClick={()=>setReplace(undefined)}>{uiText('取消')}</button>
    </section>}
    {vault&&!replace&&<>
      {!manual&&<>
      <h3>{uiText('此网站的账号 · ')}{rows.length}</h3>
      {rows.length>0?<p className="website-password-hint">{uiText('仅填入上方地址的登录表单。请核对账号后亲自提交，验证码由你填写。')}</p>:<p>{uiText('尚未保存账号。')}</p>}
      {rows.length>1&&<input className="website-password-search" type="search" aria-label={uiText('搜索本站账号')} placeholder={uiText('搜索账号或别名')} autoComplete="off" autoCapitalize="none" value={query} onChange={e=>{setRemove(undefined);setQuery(e.target.value);}}/>}
      {rows.length>0&&matches.length===0&&<p>{uiText('没有匹配的账号。')}</p>}
      {matches.map(row=><div className="website-password-row" key={row.id} role="group" aria-label={row.username}>
        {row.alias&&<strong dir="auto">{row.alias}</strong>}
        <span dir="auto">{row.username}</span>
        {remove===row.id?<><button type="button" disabled={busy} onClick={()=>void run(async()=>{await vault.remove(row);if(active.current){setRows(await vault.list());setRemove(undefined);setQuery('');setMessage('已从主机删除。');}})}>{uiText('确认删除')}</button><button type="button" onClick={()=>setRemove(undefined)}>{uiText('取消')}</button></>:<>
          <button type="button" disabled={busy} onClick={()=>void run(()=>fill(row))}>{uiText('填入账号和密码')}</button>
          <button type="button" disabled={busy} onClick={()=>edit(row)}>{uiText('编辑账号')}</button>
          <button type="button" disabled={busy} onClick={()=>setRemove(row.id)}>{uiText('删除')}</button>
        </>}
      </div>)}
      </>}
      {manual?<form onSubmit={e=>{e.preventDefault();void run(saveManual);}}>
        <h3>{manual==='add'?uiText('手动添加账号'):uiText('编辑本站账号')}</h3>
        <label>{uiText('网站账号')}<input autoComplete="off" autoCapitalize="none" required readOnly={manual!=='add'} value={username} onChange={e=>setUsername(e.target.value)}/></label>
        <label>{uiText('账号别名')}<input autoComplete="off" maxLength={48} placeholder={uiText('选填，如工作账号')} value={alias} onChange={e=>setAlias(e.target.value)}/></label>
        <label>{uiText('网站密码')}<input type="password" autoComplete="off" required={manual==='add'} placeholder={manual==='add'?'':uiText('留空保留原密码')} value={password} onChange={e=>setPassword(e.target.value)}/></label>
        <button disabled={busy||manual!=='add'&&!password&&alias.trim()===(manual.alias??'')}>{uiText('保存到主机')}</button>
        <button type="button" disabled={busy} onClick={finishEdit}>{uiText('取消')}</button>
      </form>:<>
        <button type="button" disabled={busy} onClick={()=>edit()}>{uiText('手动添加账号')}</button>
        <button type="button" disabled={busy} onClick={()=>void run(async()=>remember(await page.read()))}>{uiText('记住网页上已填的账号')}</button>
      </>}
    </>}
    {message&&<p role="status">{uiText(message)}</p>}{error&&<p role="alert">{uiText(error)}</p>}
  </dialog>;
}

function PhraseFields({create,phrase,setPhrase,confirmation,setConfirmation}:{
  create:boolean;phrase:string;confirmation:string;setPhrase:(v:string)=>void;setConfirmation:(v:string)=>void;
}){
  return <>
    <label>{create?uiText('设置密码库口令（至少 12 个字符）'):uiText('密码库口令')}
      <input type="password" autoComplete="off" maxLength={256} required minLength={create?12:1} value={phrase} onChange={e=>setPhrase(e.target.value)}/>
    </label>
    {create&&<label>{uiText('确认密码库口令')}<input type="password" autoComplete="off" maxLength={256} required value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label>}
  </>;
}
type Offer={connection:Connection;username:string;vault?:Vault;existing?:SavedWebsiteLogin};
async function inspect(vault:Vault,login:WebsiteLogin){
  const existing=await vault.match(login.username);
  if(!existing)return {existing,same:false};
  const current=await vault.readCurrent(existing);
  if(!current)throw Error('账号刚刚发生了变化，请重新核对。');
  return {existing,same:current.password===login.password};
}

function SaveOffer({page,close}:PanelProps){
  const panel=useRef<HTMLDialogElement>(null),live=useRef(true),saving=useRef(false);
  const [retry,setRetry]=useState(0),[offer,setOffer]=useState<Offer>();
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[unlock,setUnlock]=useState(false);
  const [phrase,setPhrase]=useState(''),[confirmation,setConfirmation]=useState(''),[trust,setTrust]=useState(true);
  const [preview,setPreview]=useState('');
  function dismiss(){
    if(saving.current)return;
    live.current=false;(page.hide??close)();
  }
  useLayoutEffect(()=>{
    const dialog=panel.current;
    if(!dialog)return;
    if(typeof dialog.showPopover==='function')dialog.showPopover();else dialog.show();
    const key=(event:KeyboardEvent)=>{if(event.key==='Escape')dismiss();};
    document.addEventListener('keydown',key);
    return ()=>document.removeEventListener('keydown',key);
  },[!!offer||!!error]);
  useEffect(()=>{
    if(!preview)return;
    const hide=()=>setPreview(''),timer=setTimeout(hide,10000);
    window.addEventListener('blur',hide);
    return()=>{clearTimeout(timer);window.removeEventListener('blur',hide);};
  },[preview]);
  useEffect(()=>{
    live.current=true;
    let current=true;
    void (async()=>{
      try{
        const c=await page.connect();
        const status=await c.send({action:'status'}) as WebPasswordStatus;
        const connection={...c,status};
        if(!current)return;
        const login=validateLogin(await page.read());
        const vault=await trustedSite(page,connection);
        if(!current)return;
        if(vault){
          try{
            const {existing,same}=await inspect(vault,login);
            if(!current)return;
            if(same){close();return;}
            setOffer({connection,username:login.username,vault,existing});return;
          }catch(reason){if(!legacy(reason))throw reason;}
        }
        if(current)setOffer({connection,username:login.username});
      }catch{if(current)setError('无法核对此次登录，请检查主机连接。');}
    })();
    return()=>{live.current=false;current=false;};
  },[page,retry]);

  async function run(work:()=>Promise<void>){
    if(!live.current||saving.current)return;
    saving.current=true;setBusy(true);setError('');
    try{await work();}
    catch(reason){if(live.current)setError(reason instanceof Error?reason.message:'主机未确认保存，请重新核对。');}
    finally{saving.current=false;if(live.current)setBusy(false);}
  }
  async function submit(){
    if(!offer)return;
    setPreview('');
    let {vault,existing}=offer;
    const {connection:c}=offer;
    if(!vault&&!unlock){setUnlock(true);return;}
    const login=validateLogin(await page.read());
    if(!live.current||login.username!==offer.username)throw Error('本次登录已变化，请重新核对。');
    if(!vault){
      const value=phrase;
      if(!c.status.check&&value!==confirmation)throw Error('两次输入的密码库口令不同。');
      setPhrase('');setConfirmation('');
      let status=c.status;
      const remember=page.device&&(!page.device.persistent||trust);
      if(remember){
        const grant=await authorizeWebsiteDevice(c.binding,status,value,c.send);
        if(!live.current)return;
        await page.device!.save(grant.status,grant.token);
        status=grant.status;
      }
      if(!live.current)return;
      vault=await openWebsitePasswords(c.binding,page.origin,status,value,c.send);
      const match=await inspect(vault,login);
      if(!live.current)return;
      if(match.existing){
        if(match.same){
          if(remember)await vault.upgrade(match.existing);
          close();return;
        }
        // Unlocking never approves replacing a previously unknown login.
        setOffer({...offer,vault,existing:match.existing});setUnlock(false);return;
      }
    }
    if(!live.current)return;
    await vault.save(login,existing?[existing]:[]);
    if(live.current)(page.saved??close)();
  }
  // Hold the window back until a decision is needed. An unchanged password
  // must not cause even a transient "Save?" bubble.
  if(!offer&&!error)return null;
  const update=!!offer?.existing,create=!offer?.connection.status.check;
  return <dialog popover="manual" ref={panel} className="website-password-dialog website-login-offer" aria-label={uiText('主机网页密码')}>
    <header>
      <span className="website-key" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 14a6 6 0 1 0-3-3l-7 7v3h4v-3h3v-2z"/><circle cx="16" cy="8" r="1" fill="currentColor" stroke="none"/>
      </svg></span>
      <div><h2>{unlock?(create?uiText('创建密码库'):uiText('解锁网页密码')):update?uiText('要更新密码吗？'):uiText('要保存密码吗？')}</h2><p dir="ltr">{page.origin}</p></div>
      <button type="button" aria-label={uiText('关闭网页密码')} disabled={busy} onClick={dismiss}><svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg></button>
    </header>
    {offer&&!unlock&&<dl className="website-login-summary">
      <div><dt>{uiText('账号')}</dt><dd><bdi>{offer.username}</bdi></dd></div>
      <div><dt>{uiText('密码')}</dt><dd aria-label={preview?undefined:uiText('密码已隐藏')}><bdi>{preview||'••••••••'}</bdi></dd>
        <button type="button" className="website-eye" aria-label={preview?uiText('隐藏密码'):uiText('查看本次提交的密码')} disabled={busy}
          onClick={()=>{if(preview)setPreview('');else void run(async()=>{const login=await page.read();if(live.current&&login.username===offer.username)setPreview(login.password);});}}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
            <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>{preview&&<path d="M3 3l18 18"/>}
          </svg>
        </button></div>
    </dl>}
    <form onSubmit={e=>{e.preventDefault();void run(submit);}}>
      {offer&&(unlock?<><PhraseFields create={create} {...{phrase,setPhrase,confirmation,setConfirmation}}/>
        {page.device?.persistent?<TrustDevice {...{trust,setTrust}}/>:<p className="website-password-hint">{uiText('仅在当前工作台解锁网页密码，进入后台后自动锁定。')}</p>}</>:
        <p className="website-password-hint">{update?uiText('更新主机中此账号的密码'):uiText('加密保存到你的主机')}</p>)}
      {error&&<p role="alert">{uiText(error)}</p>}
      <div className="website-password-options">
        {offer&&!update&&!unlock&&page.prompt?.block&&<button type="button" className="website-never" disabled={busy}
          onClick={()=>void run(async()=>{await page.prompt!.block!(true);close();})}>{uiText('本站不再提示')}</button>}
        {offer&&(update||unlock)&&<button type="button" disabled={busy} onClick={close}>{uiText('取消')}</button>}
        {offer?<button className="website-save" disabled={busy}>{unlock?(create?uiText('创建并保存'):uiText('解锁并保存')):update?uiText('更新'):uiText('保存')}</button>:
          <button type="button" onClick={()=>{setError('');setRetry(r=>r+1);}}>{uiText('重新连接')}</button>}
      </div>
    </form>
  </dialog>;
}
