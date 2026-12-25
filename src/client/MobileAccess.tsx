import {uiText} from './language';
import {APP_SURFACE_CHANGE,appIsForeground} from './app-surface-visibility';
import { AccessHandshake } from './access-handshake';
import {isMobileViewFragment} from './android-workspace-view';
import {AndroidConnectionFrame} from './AndroidWorkspaceNavigation';
import { ComputerSettings } from './Computers';
import { validPublicPassword } from '../shared/public-password';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { apiGet, apiPair, apiPairInvite, apiPairPassword, apiPost, clearAccess, errorText, getAccessMode, isLoopbackPage, PAIRING_REQUIRED_EVENT, requirePairing, setAccessMode, type AccessMode } from './api';
import { ButlerMark, Icon } from './icons';
import { dateTime } from './formatting';
import { PublicAccessSettings } from './PublicAccessSettings';
import { FileCacheSettings } from './FileCacheSettings';
import './mobile-access.css';

export interface MobileAccess { mode: AccessMode; paired: boolean; enabled: boolean; cloudInbox?: boolean; macOnline?: boolean; scope?: 'collaboration-rooms' }
interface MobileAdmin {
  enabled: boolean;
  fixedCodeEnabled: boolean;
  url?: string;
  devices: { id: string; deviceName: string; expiresAt: string }[];
  network?: { state: string; message: string };
}
const AccessContext = createContext<MobileAccess>({ mode: 'local', paired: true, enabled: false });
export const useMobileAccess = () => useContext(AccessContext);
const connectionRejectedMessage = '连接地址或 Tailscale 账号已变更。请在云舱检查手机连接，用最新地址重新打开并配对。';
const publicPairingExpiredMessage = '此设备的连接已失效。请在云舱生成新的邀请链接，重新连接此设备。';
const publicInvitePattern = /^[A-Za-z0-9_-]{43}$/;
const pairingCodePattern = '[0-9]{6}([0-9]{2})?';

export function isPairingCodeValid(value: string): boolean {
  return (value.length === 6 || value.length === 8) && /^[0-9]+$/.test(value);
}

export function consumePublicInvite(location: Pick<Location, 'hash' | 'pathname' | 'search'>, history: Pick<History, 'state' | 'replaceState'>): string {
  // This module can load before restoreAndroidView, including in the bundled WebView.
  if (!location.hash || isMobileViewFragment(location.hash)) return '';
  const fragment = location.hash;
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  const match = /^#invite=([A-Za-z0-9_-]{43})$/.exec(fragment);
  return match?.[1] ?? '';
}

// Capture before any access request or workspace effect, and retain in memory
// across StrictMode's initial render. Never put an invitation in browser storage.
let pendingPublicInvite = typeof window === 'undefined' ? '' : consumePublicInvite(window.location, window.history);

export function PublicPairingForm({ invite, deviceName, pending, available = true, onInvite, onDeviceName, onPair, mode = 'invite', password = '', onMode, onPassword }: {
  invite: string; deviceName: string; pending: boolean; available?: boolean;
  onInvite: (value: string) => void; onDeviceName: (value: string) => void; onPair: () => void;
  mode?: 'invite' | 'password'; password?: string; onMode?: (mode: 'invite' | 'password') => void; onPassword?: (value: string) => void;
}) {
  return <><p>{uiText('手机、iPad 和电脑均可连接。首次连接时请保持主机在线并运行云舱。')}</p>
    {onMode && <div className="public-pair-methods" role="group" aria-label={uiText('连接方式')}>
      <button className={`button ${mode === 'password' ? 'primary' : ''}`} disabled={pending} aria-pressed={mode === 'password'} onClick={() => onMode('password')}>{uiText('连接密码')}</button>
      <button className={`button ${mode === 'invite' ? 'primary' : ''}`} disabled={pending} aria-pressed={mode === 'invite'} onClick={() => onMode('invite')}>{uiText('一次性邀请')}</button>
    </div>}
    <form aria-busy={pending} onSubmit={event => { event.preventDefault(); if (!pending && available) onPair(); }}>
      {mode === 'password' ? <><label htmlFor="public-pair-password">{uiText('连接密码')}</label>
        <input id="public-pair-password" readOnly={pending} type="password" autoComplete="current-password" autoCapitalize="none" spellCheck={false} placeholder={uiText('输入在云舱设置的连接密码')} value={password} onChange={event => onPassword?.(event.target.value)}/></>
        : <><label htmlFor="public-pair-invite">{uiText('一次性邀请令牌')}</label>
        <input id="public-pair-invite" readOnly={pending} type="password" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={43} placeholder={uiText('粘贴 云舱生成的邀请令牌')} value={invite} onChange={event => onInvite(event.target.value.trim())}/></>}
      <label htmlFor="public-device-name">{uiText('设备名称')}</label>
      <input id="public-device-name" readOnly={pending} maxLength={80} value={deviceName} onChange={event => onDeviceName(event.target.value)} autoComplete="off"/>
      <button className="button primary" type="submit" disabled={pending || !available || (mode === 'password' ? !validPublicPassword(password) : !publicInvitePattern.test(invite))}>{pending ? uiText('正在连接…') : uiText('连接此设备')}</button>
      {pending && <p role="status" aria-live="polite">{uiText('正在连接，成功后自动进入…')}</p>}
      {!available && !pending && <p role="status">{uiText('电脑上线后即可连接，已填写的内容会保留。')}</p>}
    </form>
    <div className="mobile-access-help"><strong>{uiText('连接一次，之后直接打开网址')}</strong><p>{uiText('打开 云舱 → 设置 → 公网连接，设置连接密码或生成一次性邀请。连接成功后，此浏览器会记住授权；退出、被移除或清除网站数据后需重新连接。')}</p><p>{uiText('手机和平板也可以将此网页添加到主屏幕。')}</p></div>
  </>;
}

export function MobileAccessGate({ children, collaborationFrame=false }: { children: ReactNode; collaborationFrame?:boolean }) {
  const [access, setAccess] = useState<MobileAccess | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [invite, setInvite] = useState(() => pendingPublicInvite);
  const [pairMode, setPairMode] = useState<'invite' | 'password'>(() => pendingPublicInvite ? 'invite' : 'password');
  const [password, setPassword] = useState('');
  const [deviceName, setDeviceName] = useState('我的设备');
  const [pending, setPending] = useState(false);
  const [connectionRejected, setConnectionRejected] = useState(false);
  const [handshake] = useState(() => new AccessHandshake({
    read: () => apiGet<MobileAccess>('/api/mobile/access'),
    commit: result => {
      setAccessMode(result.mode,result.scope);
      if (result.mode !== 'local' && !result.paired) clearAccess();
      setAccess(result); setConnectionRejected(false); setError(''); setLoading(false);
    },
    pending: setPending,
    error: cause => {
      if(collaborationFrame && [401,403].includes((cause as {status?:number})?.status??0)){
        clearAccess();setAccess({mode:'public',paired:false,enabled:true});
      }
      setError(errorText(cause));setLoading(false);
    },
  }));
  const refresh = useCallback(() => handshake.refresh(), [handshake]);
  useEffect(()=>{
    if(!access||access.mode!=='local'&&!access.paired)return window.cloustraWorkspaceBar?.onReconnect?.(refresh);
  },[access,refresh]);
  useEffect(() => {
    handshake.activate();
    const expired = (event: Event) => {
      const rejected = (event as CustomEvent<{ reason?: string }>).detail?.reason === 'connection-rejected';
      handshake.invalidate();
      const mode = getAccessMode() === 'public' || pendingPublicInvite ? 'public' : 'remote';
      setAccess({ mode, paired: false, enabled: true });
      setLoading(false);
      setCode('');
      setConnectionRejected(rejected);
      setError(mode === 'public' ? publicPairingExpiredMessage : rejected ? connectionRejectedMessage : '此设备的配对已失效。请输入固定配对码，或在云舱生成一次性配对码。');
    };
    const invited = () => {
      const value = consumePublicInvite(window.location, window.history);
      if (value) { pendingPublicInvite = value; setInvite(value); setPairMode('invite'); }
    };
    const foreground = () => { if (appIsForeground()) void refresh(); };
    window.addEventListener(PAIRING_REQUIRED_EVENT, expired);
    window.addEventListener('online', foreground);window.addEventListener(APP_SURFACE_CHANGE,foreground);
    window.addEventListener('hashchange', invited);
    document.addEventListener('visibilitychange', foreground);
    void refresh();
    const timer = setInterval(foreground, 30000);
    return () => {
      handshake.dispose();
      clearInterval(timer);
      window.removeEventListener(PAIRING_REQUIRED_EVENT, expired);
      window.removeEventListener('online', foreground);window.removeEventListener(APP_SURFACE_CHANGE,foreground);
      window.removeEventListener('hashchange', invited);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [refresh, handshake]);
  const pair = async () => {
    const publicAccess = access?.mode === 'public';
    if (pending || (publicAccess ? (pairMode === 'password' ? !validPublicPassword(password) : !publicInvitePattern.test(invite)) : !isPairingCodeValid(code))) return;
    if (!access) return;
    setError('');
    await handshake.pair(access, () => publicAccess
      ? pairMode === 'password' ? apiPairPassword(password, deviceName.trim() || '新设备') : apiPairInvite(invite, deviceName.trim() || '新设备')
      : apiPair(code, deviceName.trim() || '我的设备'), () => {
        setPassword(''); pendingPublicInvite = ''; setInvite(''); setCode('');
      });
  };
  if (access && (access.mode === 'local' || access.paired)) return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
  if(collaborationFrame)return <main className="collaboration-page"><p role="status">{loading?uiText('正在验证控制室的房间权限…'):uiText('请从控制室的设备列表重新打开房间。')}</p>{!loading&&<button className="town-secondary" onClick={()=>void refresh()}>{uiText('重新检查连接')}</button>}</main>;
  const publicAccess = access?.mode === 'public' || (!access && !!invite);
  const remoteAccess = access?.mode === 'remote';
  const localStartup = !access && !invite && !error && isLoopbackPage();
  if (localStartup) return <AndroidConnectionFrame><main className="mobile-access-page"><section className="mobile-access-panel"><ButlerMark/><p role="status">{uiText('正在打开工作台…')}</p></section></main></AndroidConnectionFrame>;
  return <AndroidConnectionFrame><main className="mobile-access-page"><section className="mobile-access-panel">
    <ButlerMark/><p className="mobile-access-kicker">{uiText('随时连接你的电脑')}</p><h1>{loading ? uiText('正在连接云舱…') : uiText('连接你的云舱')}</h1>
    {!loading && <>{publicAccess ? <PublicPairingForm mode={pairMode} password={password} onMode={mode => { setPairMode(mode); setError(''); }} onPassword={setPassword} invite={invite} deviceName={deviceName} pending={pending} available={!!access?.enabled} onInvite={value => { pendingPublicInvite = value; setInvite(value); }} onDeviceName={setDeviceName} onPair={() => void pair()}/> : remoteAccess ? <><p>{uiText('在手机和主机上登录同一个 Tailscale 账号，并保持主机上的云舱运行。')}</p>
      {access?.mode === 'remote' && !connectionRejected && <form onSubmit={event => { event.preventDefault(); void pair(); }}>
        <label htmlFor="mobile-pair-code">{uiText('配对码（6 位或 8 位数字）')}</label>
        <input id="mobile-pair-code" inputMode="numeric" autoComplete="one-time-code" pattern={pairingCodePattern} maxLength={8} placeholder={uiText('输入配对码')} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 8))}/>
        <label htmlFor="mobile-device-name">{uiText('设备名称')}</label><input id="mobile-device-name" maxLength={64} value={deviceName} onChange={event => setDeviceName(event.target.value)} autoComplete="off"/>
        <button className="button primary" type="submit" disabled={pending || !isPairingCodeValid(code)}>{pending ? uiText('正在配对…') : uiText('连接这台主机')}</button>
      </form>}
      </> : <p>{uiText('暂时无法确认连接状态。请检查网络后重新连接。')}</p>}
      {(error || connectionRejected) && <p className="mobile-access-error" role="alert">{uiText(connectionRejected && !publicAccess ? connectionRejectedMessage : error || '')}</p>}
      <button className="button" onClick={() => void refresh()} disabled={pending}><Icon name="refresh" size={14}/>{uiText('重新连接')}</button>
      {remoteAccess && <div className="mobile-access-help"><strong>{uiText('在主机上设置配对码')}</strong><p>{uiText('打开云舱 → 设置 → 手机连接，设置固定配对码或生成一次性配对码。配对后即可查看同一份项目、对话与任务。')}</p><p>{uiText('如果再次要求配对，可继续使用固定码，也可在主机上生成一次性码。')}</p></div>}
    </>}
  </section></main></AndroidConnectionFrame>;
}

export function safeMobileUrl(value?: string) {
  if (!value) return null;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash ? url.href : null; }
  catch { return null; }
}

export function MobileAccessSettings() {
  const access = useMobileAccess();
  const [admin, setAdmin] = useState<MobileAdmin | null>(null);
  const [pairing, setPairing] = useState<{ code: string; expiresAt: string } | null>(null);
  const [fixedCode, setFixedCode] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now());
  const mounted = useRef(true);
  const refresh = useCallback(async () => {
    try { const result = await apiGet<MobileAdmin>('/api/mobile/admin'); if (mounted.current) { setAdmin(result); setError(''); } }
    catch (error) { if (mounted.current) setError(errorText(error)); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    if (access.mode === 'local') void refresh();
    const timer = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { mounted.current = false; clearInterval(timer); };
  }, [access.mode, refresh]);
  const action = async (kind: 'enable' | 'code' | 'revoke' | 'logout' | 'fixed-code' | 'disable-fixed-code', id?: string) => {
    if (pending) return;
    if (kind === 'fixed-code' && !isPairingCodeValid(fixedCode)) return;
    setPending(kind); setError(''); setNotice('');
    try {
      if (kind === 'logout') { await apiPost('/api/mobile/logout', {}); requirePairing(); return; }
      if (kind === 'code') setPairing(await apiPost('/api/mobile/admin/code', {}));
      else if (kind === 'enable') setAdmin(await apiPost('/api/mobile/admin/enable', {}));
      else if (kind === 'fixed-code' || kind === 'disable-fixed-code') {
        const result = await apiPost<{ fixedCodeEnabled: boolean }>('/api/mobile/admin/fixed-code', { code: kind === 'fixed-code' ? fixedCode : null });
        if (mounted.current) {
          setAdmin(previous => previous ? { ...previous, fixedCodeEnabled: result.fixedCodeEnabled } : previous);
          setFixedCode('');
          setNotice(result.fixedCodeEnabled ? '固定配对码已保存，长期有效。' : '固定配对码已停用。');
        }
      }
      else { await apiPost('/api/mobile/admin/revoke', { id }); setNotice('已移除此设备的访问权限。'); }
      if (kind !== 'enable') await refresh();
    } catch (error) { setError(errorText(error)); }
    finally { if (mounted.current) setPending(''); }
  };
  const url = safeMobileUrl(admin?.url);
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setNotice('已复制。'); }
    catch { setError('无法自动复制，请长按或选中上方文字复制。'); }
  };
  return <>{access.mode === 'local' && <><PublicAccessSettings/><ComputerSettings/></>}<section className="content-card mobile-settings" aria-label={uiText('手机连接')}><h3>{uiText('手机连接')}</h3>
    {access.mode !== 'local' ? <><p>{uiText('已连接这台主机。这里与电脑端共用同一份对话、项目和任务。')}</p><p className="settings-explanation">{access.cloudInbox ? uiText('主机离线时，可在原 Codex 会话发送文字。主机开机、登录并恢复连接后自动接收。') : uiText('请保持主机在线并运行云舱。手机回到前台后会重新同步。')}</p><button className="button" disabled={!!pending} onClick={() => void action('logout')}>{uiText('断开此设备的配对')}</button></> : <>
      <p>{uiText('在手机上继续使用当前云舱，沿用相同的 Codex 项目与原会话。')}</p>
      {admin?.network?.message && <p className="mobile-network-note" role="status">{admin.network.message}</p>}
      <div className="button-row"><button className="button primary" disabled={!!pending} onClick={() => void action('enable')}><Icon name="computer" size={14}/>{pending === 'enable' ? uiText('正在连接…') : admin?.enabled ? uiText('检查手机连接') : uiText('启用手机连接')}</button><button className="button" disabled={!!pending} onClick={() => void refresh()}>{uiText('刷新状态')}</button></div>
      {url && <div className="mobile-share-address"><span>{uiText('在手机浏览器中打开')}</span><a href={url} target="_blank" rel="noreferrer">{url}</a><button className="button" onClick={() => void copy(url)}><Icon name="copy" size={13}/>{uiText('复制地址')}</button></div>}
      {admin?.enabled && <><form className="mobile-share-address" aria-label={uiText('固定配对码设置')} onSubmit={event => { event.preventDefault(); void action('fixed-code'); }}>
        <span id="mobile-fixed-code-status">{admin.fixedCodeEnabled ? uiText('固定配对码已启用 · 长期有效') : uiText('固定配对码未设置')}</span>
        <label htmlFor="mobile-fixed-code">{admin.fixedCodeEnabled ? uiText('更改固定码') : uiText('设置固定码')}</label>
        <input id="mobile-fixed-code" type="password" inputMode="numeric" autoComplete="new-password" pattern={pairingCodePattern} maxLength={8} placeholder={uiText('6 位或 8 位数字')} aria-describedby="mobile-fixed-code-status" value={fixedCode} disabled={!!pending} onChange={event => setFixedCode(event.target.value.replace(/\D/g, '').slice(0, 8))} style={{ minWidth: 0, width: 160, maxWidth: '100%', padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 7, background: 'var(--white)' }}/>
        <button className="button primary" type="submit" disabled={!!pending || !isPairingCodeValid(fixedCode)}>{pending === 'fixed-code' ? uiText('正在保存…') : admin.fixedCodeEnabled ? uiText('保存新固定码') : uiText('保存固定码')}</button>
        {admin.fixedCodeEnabled && <button className="button" type="button" disabled={!!pending} onClick={() => void action('disable-fixed-code')}>{pending === 'disable-fixed-code' ? uiText('正在停用…') : uiText('停用固定码')}</button>}
      </form><div className="button-row"><button className="button" disabled={!!pending} onClick={() => void action('code')}>{pending === 'code' ? uiText('正在生成…') : uiText('生成一次性配对码')}</button></div>
        {pairing && <div className="mobile-pair-code"><span>{Date.parse(pairing.expiresAt) > now ? uiText('一次性配对码') : admin.fixedCodeEnabled ? uiText('一次性码已过期，可使用固定码或生成新码') : uiText('一次性码已过期，请生成新码或设置固定码')}</span>{Date.parse(pairing.expiresAt) > now && <><strong>{pairing.code}</strong><small>{uiText('有效至 ')}{dateTime(pairing.expiresAt)}</small><button className="button" onClick={() => void copy(pairing.code)}>{uiText('复制配对码')}</button></>}</div>}
      </>}
      <p className="settings-explanation">{uiText('手机和主机需登录同一个 Tailscale 账号。手机打开上方地址并输入配对码，即可连接。使用 iPhone 或 iPad 时，可在 Safari 分享菜单中选择「添加到主屏幕」，开启「作为网页 App 打开」。')}</p>
      <div className="mobile-device-list"><h4>{uiText('已配对设备')}</h4>{admin?.devices?.length ? admin.devices.map(device => <div className="mobile-device" key={device.id}><div><strong>{device.deviceName}</strong><small>{uiText('有效至 ')}{dateTime(device.expiresAt)}</small></div><button className="button" disabled={!!pending} onClick={() => void action('revoke', device.id)}>{uiText('移除')}</button></div>) : <p>{uiText('暂无已配对设备。')}</p>}</div>
    </>}
    {error && <p className="mobile-access-error" role="alert">{uiText(error)}</p>}{notice && <p role="status" className="mobile-access-notice">{uiText(notice)}</p>}
  </section><FileCacheSettings/></>;
}
