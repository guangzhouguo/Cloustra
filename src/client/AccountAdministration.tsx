import {uiText,interfaceLanguage} from './language';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {apiGet,apiPost,errorText} from './api';
import type {AccountProfile} from '../shared/accounts';
import './account-administration.css';
interface ManagedAccount extends AccountProfile {
 createdAt:number|null;activatedAt:number|null;computerCount:number;onlineComputerCount:number;activeSessions:number;
 computers:Array<{id:string;name:string;platform:string;online:boolean}>;
}

/** Only mounted behind the local maintenance permission; the server enforces it again. */
export function AccountAdministration({onClose}:{onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),[accounts,setAccounts]=useState<ManagedAccount[]>([]),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[codes,setCodes]=useState<Record<string,string>>({});
 const refresh=async()=>{setLoading(true);setError('');setCodes({});try{const value=await apiGet<{accounts:ManagedAccount[]}>('/api/computers/admin/accounts');setAccounts(value.accounts);}catch(cause){setError(errorText(cause));}finally{setLoading(false);}};
 useEffect(()=>{dialog.current?.showModal();void refresh();return()=>dialog.current?.close();},[]);
 const remove=async(account:ManagedAccount)=>{if(busy||!window.confirm(uiText('移除 {0} 的未激活登记？对方之后可重新注册。',(account.email||account.username))))return;setBusy(true);setError('');try{await apiPost('/api/computers/admin/accounts/remove-pending',{accountId:account.id});await refresh();}catch(cause){setError(errorText(cause));}finally{setBusy(false);}};
 const reveal=async(id:string)=>{if(busy)return;setBusy(true);setError('');try{const value=await apiPost<{accountId:string;code:string}>('/api/computers/admin/accounts/invitation',{accountId:id});if(value.accountId!==id)throw Error('邀请码与所选帐号不匹配。');setCodes(current=>({...current,[id]:value.code}));}catch(cause){setError(errorText(cause));}finally{setBusy(false);}};
 return createPortal(<dialog ref={dialog} className="account-administration" aria-label={uiText('帐号与邀请码')} onCancel={event=>{event.preventDefault();onClose();}}>
  <header><div><small>{uiText('云舱 · 维护者')}</small><h2>{uiText('帐号与邀请码')}</h2></div><button className="button" onClick={onClose}>{uiText('关闭')}</button></header>
  <p>{uiText('邮箱验证码由云舱直接发给注册人。使用邀请码的帐号仍需维护者将专属邀请码交给本人。')}</p>
  <p className="settings-explanation">{uiText('未激活登记保留 7 天，到期可重新注册；维护者也可移除无效登记。忘记密码须用恢复码。这里仅显示接入状态，不读取用户的会话和文件。')}</p>
  <div className="account-admin-toolbar"><strong>{uiText('注册帐号 · ')}{loading?'…':accounts.length}</strong><button className="button" disabled={loading||busy} onClick={()=>void refresh()}>{uiText('刷新帐号')}</button></div>
  {error&&<p role="alert" className="mobile-access-error">{uiText(error)}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
  {loading?<p>{uiText('正在读取帐号…')}</p>:!error&&!accounts.length?<p>{uiText('还没有注册帐号。')}</p>:accounts.map(account=><article key={account.id} className="account-admin-card">
   <div className="account-admin-title"><strong>{account.email||account.username}</strong><span>{account.activation==='pending'?uiText('待激活'):uiText('已激活')}</span></div>
   {!account.email&&<p>{uiText('原用户名帐号 · 尚未绑定邮箱，原有连接继续有效')}</p>}
   <p>{uiText('已接入电脑 ')}{account.computerCount}{uiText(' · 在线电脑 ')}{account.onlineComputerCount}{uiText(' · 有效登录 ')}{account.activeSessions}</p>
   <small>{uiText('注册时间：')}{account.createdAt===null?uiText('旧帐号未记录'):new Date(account.createdAt).toLocaleString(interfaceLanguage())}{uiText(' · 有效登录包含手机、平板和浏览器，不等同于在线设备。')}</small>
   {!!account.computers.length&&<ul>{account.computers.map(computer=><li key={computer.id}>{computer.name} · {computer.platform==='darwin'?'Mac':computer.platform} · {computer.online?uiText('在线'):uiText('离线')}</li>)}</ul>}
   {account.activation==='pending'&&<button className="button" disabled={busy} onClick={()=>void remove(account)}>{uiText('移除未激活登记')}</button>}
   {account.emailVerified?<p>{uiText('邮箱已验证')}</p>:account.emailActivation?<p>{uiText('等待本人验证邮箱')}</p>:codes[account.id]?<div className="account-admin-code"><code>{codes[account.id]}</code><button className="button" onClick={()=>void navigator.clipboard.writeText(codes[account.id]).then(()=>setNotice('邀请码已复制，请只交给此帐号本人。')).catch(()=>setError('复制失败，请手动复制邀请码。'))}>{uiText('复制邀请码')}</button><button className="button" onClick={()=>setCodes(current=>{const next={...current};delete next[account.id];return next;})}>{uiText('隐藏')}</button></div>:<button className="button" disabled={busy} onClick={()=>void reveal(account.id)}>{uiText('查看邀请码')}</button>}
  </article>)}
 </dialog>,document.body);
}
