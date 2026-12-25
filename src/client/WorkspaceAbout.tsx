import {type RefObject, useEffect, useRef, useState} from 'react';
import {workspaceRelease} from './workspace-release';
import type {ReleaseInfo} from '../shared/build-info';
import octopus from '../../native/desktop/octopus.png';
import {Icon} from './icons';
import {uiText} from './language';
import {SetupDialog} from './SetupCenter';
import './workspace-about.css';

type DesktopInfo = Pick<ReleaseInfo, 'version' | 'channel'> & {
  canCheck: boolean;
  canOpenFullDiskAccess?: boolean;
  canQuitAndStop?: boolean;
};
type AboutAction = 'check' | 'openFullDiskAccess' | 'quitAndStop';
const actionErrors = {
  check: '暂时无法检查更新，请稍后重试。',
  openFullDiskAccess: '无法打开完全磁盘访问权限设置，请稍后重试。',
  quitAndStop: '无法停止后台，请稍后重试。',
};
declare global {
  interface Window {
    cloustraAbout?: {
      info(): Promise<DesktopInfo | null>;
      check(): Promise<boolean>;
      openFullDiskAccess?(): Promise<boolean>;
      quitAndStop?(): Promise<boolean>;
    };
  }
}

export function WorkspaceAbout({returnFocus}: {returnFocus?: RefObject<HTMLButtonElement | null>}) {
  const entry = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const title = uiText('关于云舱Cloustra');
  return <>
    <button ref={entry} type="button" className="workspace-link workspace-about" aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(true)}>
      <Icon name="info" size={18}/><span>{title}</span>
    </button>
    {open && <SetupDialog className="about-cloustra" title={title} onClose={() => {
      setOpen(false);
      // The desktop flyout closes on selection. Restore focus after the modal is gone.
      requestAnimationFrame(() => (returnFocus ?? entry).current?.focus({preventScroll:true}));
    }}>
      <AboutContent/>
    </SetupDialog>}
  </>;
}

function AboutContent() {
  const bridge = window.cloustraAbout;
  const [desktop, setDesktop] = useState<DesktopInfo | null | undefined>(bridge ? undefined : null);
  const [pending, setPending] = useState<AboutAction | null>(null);
  const [failed, setFailed] = useState<AboutAction | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    bridge.info().catch(() => null).then(info => { if (active) setDesktop(info); });
    return () => { active = false; };
  }, [bridge]);

  async function run(action: AboutAction) {
    if (!bridge || pending) return;
    setPending(action);
    setFailed(null);
    try {
      // Keep the native invocation inside the activating click, including keyboard clicks.
      if (!await bridge[action]?.()) setFailed(action);
    } catch {
      setFailed(action);
    } finally {
      setPending(null);
    }
  }

  const build = desktop ?? workspaceRelease;
  return <>
    <div className="about-release">
      <img src={octopus} width="56" height="56" alt=""/>
      <div aria-live="polite">
        {desktop === undefined ? uiText('加载中…') : build ? <>
          <span>{uiText(desktop ? '桌面应用版本' : '工作台版本')}</span>
          <div className="about-version">
            <strong>{build.version}</strong>
            {build.channel === 'development' && <span>{uiText('开发版')}</span>}
          </div>
        </> : uiText('暂时无法读取版本信息。')}
      </div>
    </div>
    {desktop && <div className="about-actions">
      {desktop.canCheck
        ? <button type="button" className="button primary" disabled={!!pending} onClick={() => run('check')}>
            <Icon name="refresh" size={17}/>
            {uiText(pending === 'check' ? '正在检查更新…' : '检查更新')}
          </button>
        : <p>{uiText('此版本不支持在线检查更新。')}</p>}
      {desktop.canOpenFullDiskAccess && bridge?.openFullDiskAccess &&
        <button type="button" className="button" data-cloustra-action="openFullDiskAccess"
          disabled={!!pending} onClick={() => run('openFullDiskAccess')}>
          <Icon name="shield" size={17}/>
          {uiText(pending === 'openFullDiskAccess' ? '正在打开…' : '完全磁盘访问权限')}
        </button>}
      {desktop.canQuitAndStop && bridge?.quitAndStop &&
        <button type="button" className="button danger" data-cloustra-action="quitAndStop"
          disabled={!!pending} onClick={() => run('quitAndStop')}>
          <Icon name="stop" size={17}/>
          {uiText(pending === 'quitAndStop' ? '正在停止后台…' : '退出并停止后台')}
        </button>}
    </div>}
    {failed && <p role="alert">{uiText(actionErrors[failed])}</p>}
  </>;
}
