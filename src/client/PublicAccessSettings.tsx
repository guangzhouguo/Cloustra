import {uiText} from './language';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { validPublicPassword } from '../shared/public-password';
import { apiGet, apiPost, ApiResponseError, errorText } from './api';
import { dateTime } from './formatting';
import { Icon } from './icons';

interface PublicAdmin {
  enabled: boolean;
  origin?: string;
  url?: string;
  passwordEnabled?: boolean;
  devices: { id: string; deviceName: string; expiresAt: string | null }[];
}
interface PublicInvitation { token: string; expiresAt: string; url: string }

function publicOrigin(value?: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/' ? url.origin : null;
  } catch { return null; }
}

export function safePublicInvitationUrl(value: string, origin: string, token: string, basePath=''): string | null {
  const trusted = publicOrigin(origin);
  if (!trusted || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  if(basePath&&!/^\/computers\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(basePath))return null;
  const expected = `${trusted}${basePath}/#invite=${token}`;
  return value === expected ? expected : null;
}

function entryPath(admin:PublicAdmin):string {
  try{const url=new URL(admin.url??admin.origin??'');return /^\/computers\/[a-f0-9-]{36}\/$/i.test(url.pathname)&&url.origin===publicOrigin(admin.origin)?url.pathname.slice(0,-1):'';}catch{return '';}
}

export function PublicAccessPanel({ admin, invitation, pending, now, onInvite, onRevoke, onCopy, onRefresh, passwordSettings }: {
  admin: PublicAdmin; invitation: PublicInvitation | null; pending: string; now: number;
  onInvite: () => void; onRevoke: (id: string) => void; onCopy: (text: string) => void; onRefresh: () => void;
  passwordSettings?: ReactNode;
}) {
  const origin = publicOrigin(admin.origin ?? admin.url);
  const invitationUrl = invitation && origin ? safePublicInvitationUrl(invitation.url, origin, invitation.token,entryPath(admin)) : null;
  const active = invitation && Date.parse(invitation.expiresAt) > now;
  return <>
    <p>{uiText('手机、iPad 和其他电脑均可通过浏览器连接这台电脑。首次连接需要 电脑与云舱在线；连接成功后，此浏览器会记住授权。')}</p>
    {origin && <div className="mobile-share-address"><span>{uiText('固定访问网址')}</span><a href={`${origin}${entryPath(admin)}/`} target="_blank" rel="noreferrer">{origin}{entryPath(admin)}/</a><button className="button" onClick={() => onCopy(`${origin}${entryPath(admin)}/`)}><Icon name="copy" size={13}/>{uiText('复制网址')}</button></div>}
    {passwordSettings}
    <h4>{uiText('一次性邀请')}</h4>
    <div className="button-row"><button className="button primary" disabled={!!pending || !origin} onClick={onInvite}>{pending === 'invite' ? uiText('正在生成…') : uiText('生成一次性邀请链接')}</button><button className="button" disabled={!!pending} onClick={onRefresh}>{uiText('刷新状态')}</button></div>
    {invitation && <div className="mobile-public-invite">
      {active && invitationUrl ? <><span>{uiText('仅限一台设备使用 · 有效至 ')}{dateTime(invitation.expiresAt)}</span><code>{invitationUrl}</code><button className="button" onClick={() => onCopy(invitationUrl)}><Icon name="copy" size={13}/>{uiText('复制邀请链接')}</button><button className="button" onClick={() => onCopy(invitation.token)}>{uiText('复制邀请令牌')}</button></> : <span>{uiText('邀请已过期，请生成新的邀请链接。')}</span>}
    </div>}
    <p className="settings-explanation">{uiText('将邀请链接发到要授权的设备，在浏览器打开后点击「连接此设备」。每个邀请只能使用一次，有效期 5 分钟。')}</p>
    <div className="mobile-device-list"><h4>{uiText('已连接的公网设备')}</h4>{admin.devices?.length ? admin.devices.map(device => <div className="mobile-device" key={device.id}><div><strong>{device.deviceName}</strong><small>{device.expiresAt ? uiText('有效至 {0}', dateTime(device.expiresAt)) : uiText('长期有效 · 退出或移除后失效')}</small></div><button className="button" disabled={!!pending} onClick={() => onRevoke(device.id)}>{uiText('移除')}</button></div>) : <p>{uiText('暂无已连接设备。')}</p>}</div>
  </>;
}

export function PublicPasswordSettings({enabled, editing, pending, password, confirmation, onEdit, onPassword, onConfirmation, onSave, onDisable}: {
  enabled:boolean; editing:boolean; pending:boolean; password:string; confirmation:string;
  onEdit:(value:boolean)=>void; onPassword:(value:string)=>void; onConfirmation:(value:string)=>void; onSave:()=>void; onDisable:()=>void;
}) {
  return <form className="public-password-settings" aria-label={uiText('连接密码设置')} onSubmit={event=>{event.preventDefault();if(!pending&&validPublicPassword(password)&&password===confirmation)onSave();}}>
    <h4>{uiText('连接密码 ')}<span>{enabled?uiText('已设置 · 长期有效'):uiText('未设置')}</span></h4>
    {enabled&&!editing ? <><p>{uiText('现有密码可继续连接新设备。已连接的设备无需重复输入。')}</p><button className="button" type="button" disabled={pending} onClick={()=>onEdit(true)}>{uiText('更换密码')}</button></> : <>
      <p>{enabled?uiText('留空不会修改现有密码。输入新密码并保存后才会更换。'):uiText('自定义连接密码，连接一次后保持登录。')}</p>
      <label htmlFor="public-new-password">{enabled?uiText('新连接密码'):uiText('设置连接密码')}</label>
      <input id="public-new-password" type="password" autoComplete="new-password" placeholder={uiText('自定义密码，不限位数')} value={password} readOnly={pending} onChange={event=>onPassword(event.target.value)}/>
      <label htmlFor="public-confirm-password">{uiText('再次输入密码')}</label>
      <input id="public-confirm-password" type="password" autoComplete="new-password" value={confirmation} readOnly={pending} onChange={event=>onConfirmation(event.target.value)}/>
      {confirmation&&password!==confirmation&&<p role="status">{uiText('两次输入的密码不一致。')}</p>}
      <div className="button-row"><button className="button primary" type="submit" disabled={pending||!validPublicPassword(password)||password!==confirmation}>{pending?uiText('保存中…'):uiText('保存连接密码')}</button>{enabled&&<><button className="button" type="button" disabled={pending} onClick={()=>onEdit(false)}>{uiText('取消')}</button><button className="button" type="button" disabled={pending} onClick={onDisable}>{uiText('停用连接密码')}</button></>}</div>
      <p>{uiText('更换或停用密码仅影响新设备连接。已连接设备可在下方单独移除。')}</p>
    </>}
  </form>;
}

export function PublicAccessSettings() {
  const [admin, setAdmin] = useState<PublicAdmin | null>(null);
  const [invitation, setInvitation] = useState<PublicInvitation | null>(null);
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [editingPassword, setEditingPassword] = useState(false);
  const [now, setNow] = useState(Date.now());
  const mounted = useRef(true);
  const refresh = useCallback(async () => {
    try {
      const result = await apiGet<PublicAdmin>('/api/public/admin');
      if (mounted.current) { setAdmin(result.enabled ? result : null); setError(''); }
    } catch (cause) {
      if (!mounted.current) return;
      if (cause instanceof ApiResponseError && cause.status === 404) { setAdmin(null); setError(''); }
      else setError(errorText(cause));
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const foreground=()=>{if(!document.hidden)void refresh();};
    window.addEventListener('focus',foreground);
    document.addEventListener('visibilitychange',foreground);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { mounted.current = false; clearInterval(timer); window.removeEventListener('focus',foreground);document.removeEventListener('visibilitychange',foreground); };
  }, [refresh]);
  const action = async (kind: 'invite' | 'revoke', id?: string) => {
    if (pending) return;
    setPending(kind); setError(''); setNotice('');
    try {
      if (kind === 'invite') {
        const result = await apiPost<PublicInvitation>('/api/public/admin/invite', {});
        const origin = publicOrigin(admin?.origin ?? admin?.url);
        if (!origin || !safePublicInvitationUrl(result.url, origin, result.token,admin?entryPath(admin):'') || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error('邀请链接暂不可用，请刷新状态后重试。');
        if (mounted.current) { setInvitation(result); setNow(Date.now()); }
      } else {
        await apiPost('/api/public/admin/revoke', { id });
        if (mounted.current) setNotice('已移除此设备的公网访问权限。');
        await refresh();
      }
    } catch (cause) { if (mounted.current) setError(errorText(cause)); }
    finally { if (mounted.current) setPending(''); }
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); if (mounted.current) setNotice('已复制。'); }
    catch { if (mounted.current) setError('无法自动复制，请选中邀请链接复制。'); }
  };
  const savePassword = async (value: string | null) => {
    if (pending) return;
    setPending('password'); setError(''); setNotice('');
    try {
      const result = await apiPost<{ passwordEnabled: boolean }>('/api/public/admin/password', { password: value });
      if (mounted.current) {
        setAdmin(current => current ? { ...current, ...result } : current);
        setPassword(''); setConfirmation(''); setEditingPassword(false);
        setNotice(result.passwordEnabled ? '连接密码已保存。新设备可打开固定网址，输入密码连接一次，之后保持登录。' : '已停用连接密码。一次性邀请和已连接设备仍可使用。');
      }
    } catch (cause) { if (mounted.current) setError(errorText(cause)); }
    finally { if (mounted.current) setPending(''); }
  };
  if (!admin && !error) return null;
  return <section className="content-card mobile-settings" aria-label={uiText('公网连接')}><h3>{uiText('公网连接')}</h3>
    {admin && <PublicAccessPanel admin={admin} invitation={invitation} pending={pending} now={now} onInvite={() => void action('invite')} onRevoke={id => void action('revoke', id)} onCopy={text => void copy(text)} onRefresh={() => void refresh()} passwordSettings={
      <PublicPasswordSettings enabled={!!admin.passwordEnabled} editing={editingPassword} pending={!!pending} password={password} confirmation={confirmation} onEdit={value=>{setEditingPassword(value);setPassword('');setConfirmation('');}} onPassword={setPassword} onConfirmation={setConfirmation} onSave={()=>void savePassword(password)} onDisable={()=>void savePassword(null)}/>
    }/>}
    {error && <p className="mobile-access-error" role="alert">{uiText(error)}</p>}
    {!admin && <button className="button" onClick={() => void refresh()}>{uiText('刷新状态')}</button>}
    {notice && <p className="mobile-access-notice" role="status">{uiText(notice)}</p>}
  </section>;
}
