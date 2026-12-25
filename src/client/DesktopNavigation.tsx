import {LanguagePicker} from './LanguagePicker';
import {uiText} from './language';
import {phoneWorkspaceQuery} from './workspace-layout';
import type {DesktopPin} from './desktop-workspace-view';
import {useContext, useEffect, useLayoutEffect, useRef, useState, type Ref} from 'react';
import octopus from '../../native/desktop/octopus.png';
import {ApplicationSwitchContext} from './MobileApplicationSwitcher';
import {HostCapabilitiesButton} from './HostCapabilities';
import {openWorkspaceMenu,futureShortcuts} from './WorkspaceNavigation';
import {WorkspaceAbout} from './WorkspaceAbout';
import {ComputerPicker} from './Computers';
import {ClipboardButton} from './Clipboard';
import {DevelopmentGuideLink} from './DevelopmentGuideLink';
import {AppearanceButton, ThemeToggle, useInterfaceTheme} from './ThemeToggle';
import {Icon, type IconName} from './icons';
import {useMobileAccess} from './MobileAccess';
import './desktop-navigation.css';

type Panel = 'device' | 'more' | 'future';
// The desktop owns its address bar until it acknowledges this workspace.
function useInlineBar(enabled: boolean) {
  const bridge = enabled ? window.cloustraWorkspaceBar : undefined;
  const [accepted, setAccepted] = useState(false);
  useLayoutEffect(() => {
    if (!bridge) return;
    const media = matchMedia(phoneWorkspaceQuery);
    let generation = 0;
    const sync = () => {
      const request = ++generation;
      void bridge.setInline(!media.matches).then(ok => {
        if (generation === request) setAccepted(ok);
      }, () => { if (generation === request) setAccepted(false); });
    };
    sync();
    media.addEventListener('change', sync);
    return () => {
      generation++;
      media.removeEventListener('change', sync);
      void bridge.setInline(false).catch(() => {});
    };
  }, [bridge]);
  return accepted ? bridge : undefined;
}
interface NavigationProps {
  host: string;
  platform?: string;
  onConnection: () => void;
  onMeeting: () => void;
  barSlot: Ref<HTMLDivElement>;
  onSearch: ()=>void;
  onSettings: ()=>void;
  pins: DesktopPin[];
  navigate: (pin:DesktopPin)=>void;
  embedded: boolean;
  nativeInline:boolean;
  webTabs:boolean;
  offline: boolean;
  projects: boolean;
  onProjects:()=>void;
  workflow: boolean;
  files: boolean;
  onFiles: () => void;
  onMobile: () => void;
  collapsed: boolean;
  onCollapse: () => void;
  copilotSlot: Ref<HTMLSpanElement>;
  documentDock: Ref<HTMLDivElement>;
}

export function DesktopNavigation({host, platform, onConnection, onMeeting, barSlot, onSearch, onSettings, pins, navigate, embedded, nativeInline, webTabs, offline, projects, onProjects, workflow, files, onFiles, onMobile, collapsed, onCollapse, copilotSlot, documentDock}: NavigationProps) {
  const actions = useContext(ApplicationSwitchContext)!;
  const access = useMobileAccess();
  const design = useInterfaceTheme();
  const guo = design === 'guo', navigator = design === 'navigator';
  const legacyInline = useInlineBar(embedded && design === 'classic' && !window.cloustraWorkspaceBar?.setEnabled);
  const inline = nativeInline ? window.cloustraWorkspaceBar : legacyInline;
  const workspaceMenu = nativeInline && design === 'classic' && access.scope !== 'collaboration-rooms';
  const nativeBar = embedded && !inline;
  const local = access.mode === 'local', full = access.scope !== 'collaboration-rooms';
  const platformName = platform === 'darwin' ? 'Mac' : platform === 'linux' ? 'Linux' : platform === 'win32' ? 'Windows' : '';
  const locationLabel = local ? uiText('本机') : platformName ? uiText('已配对 {0}',platformName) : uiText('连接设备');
  const [shellName, setShellName] = useState<string | null>(null);
  useLayoutEffect(() => {
    setShellName(null);
    return inline?.onDeviceName?.(setShellName);
  }, [inline]);
  const displayName = (inline && shellName) || host;
  const deviceName = locationLabel + (displayName ? ' · ' + displayName : '');
  const [panel, setPanel] = useState<Panel | null>(null);
  const futureOpen = workspaceMenu && panel === 'future';
  const menuOpen = panel === 'more' || futureOpen;
  const futureControl = useRef<HTMLButtonElement>(null);
  const wasFutureOpen = useRef(false);
  useLayoutEffect(() => {
    if (futureOpen || (wasFutureOpen.current && panel === 'more')) futureControl.current?.focus();
    wasFutureOpen.current = futureOpen;
  }, [futureOpen, panel]);
  const rail = useRef<HTMLElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!nativeInline) return;
    const open = (event:Event) => {
      const button = moreButton.current;
      if (!button) return;
      event.preventDefault();
      opener.current = button;
      button.focus({preventScroll:true});
      setPanel('more');
    };
    window.addEventListener('cloustra-open-workspace', open);
    return () => window.removeEventListener('cloustra-open-workspace', open);
  }, [nativeInline]);
  const toggle = (next: 'device' | 'more', button: HTMLButtonElement) => {
    opener.current = button;
    setPanel(current => current === next || (next === 'more' && current === 'future') ? null : next);
  };

  useEffect(() => { setPanel(null); }, [design]);
  useEffect(() => {
    if (!panel) return;
    const outside = (event: Event) => {
      if (!rail.current?.contains(event.target as Node)) setPanel(null);
    };
    const escape = (event: KeyboardEvent) => {
      // A focused option handles Escape by closing its own picker first.
      if (event.key !== 'Escape' || event.target instanceof HTMLOptionElement) return;
      if (panel === 'future') {
        setPanel('more');
        return;
      }
      setPanel(null);
      opener.current?.focus();
    };
    // The Copilot launcher is a portal. Observe its DOM click just like the other tools.
    const select = (event: MouseEvent) => {
      const item = (event.target as Element).closest('button,a');
      if (item && rail.current?.contains(item) && !item.hasAttribute('data-panel')) setPanel(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    document.addEventListener('click', select);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('click', select);
    };
  }, [panel]);

  const link = (name: string, icon: IconName, onClick: (() => void) | undefined, active = false, label = name) =>
    <button type="button" className="workspace-link" data-icon={icon} aria-label={uiText(label)} aria-current={active ? 'page' : undefined}
      title={uiText(name)} onClick={onClick}><Icon name={icon} size={18}/><span>{uiText(name)}</span></button>;
  // Reuse the same overview action as the desktop shell, including when an
  // office is already the foreground workspace. A plain app switch keeps it open.
  const openTown = () => {
    if (window.dispatchEvent(new Event('cloustra-open-town', {cancelable:true}))) actions.town?.();
  };
  const town = link('我的城镇', 'town', openTown, actions.townActive, '打开云舱城镇');
  const overview = link('工作总览', 'compass', actions.home, workflow, '打开工作流首页');
  const center = link('应用中心', 'apps', actions.center, actions.centerActive && !files);
  const search = full&&link('找功能','search',onSearch);
  const menuLabel = uiText(workspaceMenu ? '枢纽' : '工作区');
  const meeting = link('云舱会议', 'person', onMeeting, false, '打开云舱会议');
  const mail = link('邮箱', 'inbox', actions.mail, actions.mailActive);
  const fileCenter = link('文件中心', 'file', onFiles, files);
  const quickTools = <>
    <span ref={copilotSlot} className="copilot-rail-slot"/>
    <ClipboardButton/>
  </>;
  const hubLinks = () => futureOpen ? (
    <div className="workspace-future" role="group" aria-label={uiText('未来方向')}>
      <div className="workspace-future-header">
        <button ref={futureControl} type="button" className="workspace-link" data-panel="more"
          aria-label={uiText('返回{0}', menuLabel)} onClick={() => setPanel('more')}>
          <Icon name="chevron" size={15}/><span>{uiText(menuLabel)}</span>
        </button>
        <strong>{uiText('未来方向')}</strong>
      </div>
      {mail}
      {futureShortcuts.map(item =>
        <span key={item.id}>{link(item.label, item.icon, () => navigate(item.id), actions.selected === item.id)}</span>)}
    </div>
  ) : (
    <div className="workspace-links" role="group" aria-label={uiText('工作区应用')}>
      {fileCenter}
      {center}
      {meeting}
      {quickTools}
      <HostCapabilitiesButton/>
    </div>
  );
  const more = <button ref={moreButton} type="button" className="workspace-more" data-panel="more" aria-label={workspaceMenu ? menuLabel : uiText('更多应用与工具')}
    title={workspaceMenu ? menuLabel : uiText('工作区 · 更多应用与工具')} aria-expanded={menuOpen} onClick={event => toggle('more', event.currentTarget)}>
    {guo?<Icon name="more" size={18}/>:<><Icon name="apps" size={18}/><span>{uiText(menuLabel)}</span></>}
  </button>;
  const device = <button type="button" className="workspace-device" data-panel="device" title={uiText('设备与连接')}
    aria-haspopup={nativeInline ? 'menu' : undefined} aria-expanded={nativeInline && panel !== 'device' ? undefined : panel === 'device'}
    onClick={event => {
      const button = event.currentTarget;
      if (nativeInline) setPanel(null);
      openWorkspaceMenu(nativeInline ? 'inline' : 'web', 'device', () => toggle('device', button));
    }}>
    <Icon name="computer" size={15}/><span>{deviceName}</span><Icon name="chevron" size={12}/>
  </button>;
  return <nav className="application-rail" aria-label={uiText('应用切换')} ref={rail}>
    {!guo && !(nativeBar && navigator) && <div className="workspace-toolbar" role="toolbar" aria-label={uiText('工作区工具栏')}>
      {inline && <button type="button" className="workspace-avatar" aria-label={uiText('设备空间')} title={uiText('设备空间')}
        onClick={() => void (nativeInline?inline.openMenu?.('account'):inline.show('devices'))}><img src={octopus} width="30" height="30" alt=""/></button>}
      {!embedded && <img src={octopus} width="30" height="30" alt={uiText('云舱')}/>}
      {!nativeBar && device}
      {!navigator && town}
      {nativeBar && <>{overview}{full && center}</>}
      {inline && <div ref={documentDock} id="workbench-document-tabs"/>}
      {full&&webTabs&&<div ref={barSlot} className="workspace-browser-slot"/>}
      {!workspaceMenu && search}
      {more}
    </div>}
    <div className="workspace-devices" hidden={!guo && panel !== 'device'}>
      {!guo && <strong><span className={`status-dot ${offline ? 'offline' : ''}`}/>{deviceName}</strong>}
      <ComputerPicker/>
      {!guo && <>
        {local ? link('手机连接设置', 'computer', onMobile) : link('连接详情', 'computer', onConnection)}
        {link('主机锁屏', 'shield', actions.screen, false, '打开主机锁屏')}
        {!full && actions.model && link('云舱模型','spark',actions.model)}
        {!full && link('账号与密钥', 'settings', actions.credentials, false, '打开账号与密钥')}
      </>}
    </div>
    <div className="workspace-destinations" data-combined={workspaceMenu||undefined} role={navigator ? 'group' : undefined} aria-label={navigator ? uiText('工作区') : undefined}
      hidden={design === 'classic' && !menuOpen}>
      {guo ? <>
        <button className={'application-button '+(actions.townActive?'active':'')} aria-label={uiText('打开云舱城镇')} aria-current={actions.townActive?'page':undefined} onClick={actions.town}><span aria-hidden="true">⌂</span><span>{uiText('我的城镇')}</span></button>
        <button className={'application-button '+(workflow?'active':'')} aria-label={uiText('打开工作流首页')} aria-current={workflow?'page':undefined} onClick={actions.home}><span aria-hidden="true">◇</span><span>{uiText('工作总览')}</span></button>
      </> : workspaceMenu ? hubLinks() : <>
        {navigator && <header>
          <strong>{uiText('工作区')}</strong>
          <button type="button" aria-label={collapsed ? uiText('展开工作区侧栏') : uiText('收起工作区侧栏')} aria-expanded={!collapsed} onClick={onCollapse}>
            <Icon name={collapsed ? 'panel-open' : 'panel-close'} size={18}/>
          </button>
        </header>}
        {(navigator || full) && <div className="workspace-links">
          {navigator && town}
          {navigator && nativeBar && search}
          {full && <>
            {link('全部项目', 'folder', onProjects, projects)}
            {link('任务', 'activity', actions.multiAgent, actions.multiAgentActive)}
            {fileCenter}
          </>}
        </div>}
        {(navigator || !nativeBar || full) && <div className="workspace-links">
          {(navigator || !nativeBar) && overview}
          {inline && link('浏览器与标签页', 'panel', () => void (nativeInline?inline.openMenu?.('more'):inline.show('tools')))}
          {full && mail}
          {full && meeting}
          {full && (navigator || !nativeBar) && center}
        </div>}
        {nativeBar && navigator && more}
      </>}
      <div className="workspace-tools" hidden={futureOpen || (navigator && panel !== 'more')}>
        {nativeBar && !guo && device}
        {guo&&search}
        {full&&actions.model&&link('云舱模型','spark',actions.model)}
        {full&&link('账号与密钥','shield',actions.credentials,false,'打开账号与密钥')}
        {full && !workspaceMenu && link('设置','settings',onSettings)}
        {full && !workspaceMenu && pins.map(pin=><span key={pin}>{link(({'codex-server':'Codex Server',butler:'云舱助手',zcode:'ZCode',paint:'图片编辑'})[pin],'pin',()=>navigate(pin))}</span>)}
        {!workspaceMenu && quickTools}
        {guo ? <>
          <button className="application-button" aria-label={uiText('打开主机锁屏')} onClick={actions.screen}><span aria-hidden="true">⌑</span><span>{uiText('主机锁屏')}</span></button>
          {!full && <button className="application-button" aria-label={uiText('打开账号与密钥')} onClick={actions.credentials}><span aria-hidden="true">⚿</span><span>{uiText('账号与密钥')}</span></button>}
        </> : workspaceMenu ? <AppearanceButton/> : <DevelopmentGuideLink className="workspace-link"/>}
        {workspaceMenu && <LanguagePicker/>}
      </div>
      {workspaceMenu && !futureOpen && <div className="workspace-links">
        <WorkspaceAbout returnFocus={moreButton}/>
        <button ref={futureControl} type="button" className="workspace-link workspace-future-open" data-panel="future"
          onClick={() => setPanel('future')}>
          <Icon name="spark" size={18}/><span>{uiText('未来方向')}</span><Icon name="chevron" size={14}/>
        </button>
      </div>}
      {!workspaceMenu && <div className="rail-footer">
        {guo && <DevelopmentGuideLink className="application-button"/>}
        <ThemeToggle/>
        {guo && <div className="rail-bottom"><span className={`status-dot ${offline ? 'offline' : ''}`}/>{uiText(locationLabel)}</div>}
      </div>}
    </div>
  </nav>;
}
