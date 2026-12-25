import {uiText} from './language';
import {openWorkspaceMenu} from './WorkspaceNavigation';
import {useContext,useState,type ReactNode} from 'react';
import {ApplicationSwitchContext} from './MobileApplicationSwitcher';
import {ComputerPicker} from './Computers';
import {ClipboardButton} from './Clipboard';
import {ThemeToggle} from './ThemeToggle';
import {SetupDialog} from './SetupCenter';
import {Icon,type IconName} from './icons';
import {WorkspaceSearch} from './WorkspaceSearch';
import type {WorkbenchTaskDraft} from './workbench-actions';
import {workspaceAgentName,type AppWorkspaceSession} from '../shared/agent-workspace';
import {SessionTitle} from './SessionActivityTabs';
import './phone-workspace.css';

export {isPhoneWorkspace,usePhoneWorkspace} from './workspace-layout';

export function PhoneWorkspaceNavigation({
  town,mail,desktopTools,townActive,projectActive,recentsActive=false,onRecents,
  directory,onFind,onNavigate,findActive=false,
}:{
  town?:()=>void; mail?:()=>void; desktopTools?:()=>void; directory?:{label:string;open:()=>void};
  townActive:boolean; projectActive:boolean; recentsActive?:boolean; onRecents:()=>void;
  onFind?:()=>void; onNavigate?:()=>void; findActive?:boolean;
}){
  const nav=useContext(ApplicationSwitchContext);
  const [more,setMore]=useState(false);
  if(!nav)return null;
  function open(action:(()=>void)|undefined){setMore(false);action?.();}
  function tab(label:string,icon:IconName,selected:boolean,action:()=>void){
    return <button type="button" aria-current={selected&&!findActive?'page':undefined} onClick={()=>{onNavigate?.();action();}}><Icon name={icon} size={21}/><span>{uiText(label)}</span></button>;
  }
  return <><nav className="phone-workspace-nav" aria-label={uiText('主导航')}>
    {town&&tab('我的城镇','town',townActive,town)}
    {tab('项目','folder',projectActive,()=>nav.choose('codex'))}
    {tab('最近会话','sessions',recentsActive,onRecents)}
    {nav.files&&tab('文件','file',!!nav.filesActive,nav.files)}
    <button type="button" aria-current={findActive?'page':undefined} aria-haspopup="dialog" aria-expanded={findActive||more} onClick={()=>onFind?onFind():setMore(true)}><Icon name="search" size={21}/><span>{onFind?uiText('找功能'):uiText('更多')}</span></button>
  </nav>{more&&<SetupDialog title={uiText('更多')} onClose={()=>setMore(false)}><div className="phone-workspace-options">
    {nav.copilot&&<button aria-label={uiText('打开小舱')} aria-haspopup="dialog" onClick={()=>open(nav.copilot)}>{uiText('小舱')}</button>}
    {directory&&<button onClick={()=>open(directory.open)}>{directory.label}</button>}
    {nav.home&&<button onClick={()=>open(nav.home)}>{uiText('总览')}</button>}
    {nav.center&&<button onClick={()=>open(nav.center)}>{uiText('应用中心')}</button>}
    {mail&&<button onClick={()=>open(mail)}>{uiText('邮箱')}</button>}
    {nav.server&&<button onClick={()=>open(nav.server)}>Codex Server</button>}
    {nav.applications.filter(app=>app.id!=='codex'&&app.id!=='chatgpt').map(app=><button key={app.id} onClick={()=>open(()=>nav.choose(app.id))}>{uiText(app.name)}</button>)}
    {desktopTools&&<button onClick={()=>open(desktopTools)}>{uiText('桌面工具')}</button>}
    <ClipboardButton onOpen={()=>setMore(false)}/><ThemeToggle/>
    {nav.screen&&<button onClick={()=>open(nav.screen)}>{uiText('主机锁屏')}</button>}
    {nav.model&&<button onClick={()=>open(nav.model)}>{uiText('云舱模型')}</button>}
    {nav.credentials&&<button onClick={()=>open(nav.credentials)}>{uiText('账号与密钥')}</button>}
  </div></SetupDialog>}</>;
}

export function PhoneWorkspaceBar({host,ready,prepare,openSession,children,toolbar,native,onFind,reading,mspaceHost}:{mspaceHost?:(node:HTMLDivElement|null)=>void;onFind?:()=>void;reading?:{session:AppWorkspaceSession;project?:string;back:()=>void};toolbar:ReactNode;native:'web'|'legacy'|'inline';host:string;ready:boolean;prepare:(draft:WorkbenchTaskDraft)=>void;openSession:(session:AppWorkspaceSession)=>void;children:ReactNode}){
  const [panel,setPanel]=useState<'device'|'search'|'task'|null>(null);
  return <><header className="phone-workspace-bar" data-reading-project={reading?true:undefined} role="toolbar" aria-label={uiText('工作区工具栏')}>
    {reading&&<>
      <nav className="phone-reading-nav" aria-label={uiText('会话导航')}>
        <button type="button" className="reading-back" aria-label={uiText('返回项目')} onClick={reading.back}><Icon name="chevron" size={17}/>{uiText('项目')}</button>
        <div className="mspace-slot" ref={mspaceHost}/>
      </nav>
      <div className="phone-reading-heading"><SessionTitle id={reading.session.id} title={reading.session.title||uiText('未命名会话')}/>
       <p><Icon name="folder" size={15}/>{[reading.project,workspaceAgentName(reading.session.agent)].filter(Boolean).join(' · ')}</p></div>
    </>}
    <div className="phone-command-row" hidden={!!reading}>
    {native==='inline'&&<button type="button" className="workspace-avatar" aria-label={uiText('切换设备')} onClick={()=>openWorkspaceMenu(native,'account',()=>setPanel('device'))}><img src={new URL('../../native/desktop/octopus.png',import.meta.url).href} alt=""/></button>}
    <button className="phone-device-button" type="button" aria-label={uiText('设备与连接 · ')+host} aria-expanded={panel==='device'} onClick={()=>openWorkspaceMenu(native,'device',()=>setPanel(panel==='device'?null:'device'))}><Icon name="computer" size={15}/><span>{host}</span><Icon name="chevron" size={11}/></button>
    {toolbar}
    {!onFind&&<button className="phone-workspace-search" type="button" aria-label={uiText('搜索项目与会话')} onClick={()=>setPanel('search')}><Icon name="search" size={19}/></button>}
    <button className="phone-new-task" aria-label={uiText('新建任务')} type="button" onClick={()=>setPanel('task')}><Icon name="plus" size={16}/><span>{uiText('新建任务')}</span></button>
    {!reading&&<div className="mspace-slot" ref={mspaceHost}/>}
    </div>
  </header>
  <div className="phone-workspace-connection" data-expanded={panel==='device'}>
    {panel==='device'&&<div className="phone-device-details"><span>{uiText('当前设备 · ')}{host}</span><ComputerPicker/><button type="button" onClick={()=>setPanel(null)}>{uiText('收起')}</button></div>}
    {children}
  </div>
  {panel==='search'&&<SetupDialog title={uiText('搜索项目与会话')} onClose={()=>setPanel(null)}><WorkspaceSearch open={session=>{setPanel(null);openSession(session);}}/></SetupDialog>}
  <PhoneTaskDialog open={panel==='task'} host={host} ready={ready} prepare={prepare} close={()=>setPanel(null)}/></>;
}

export function PhoneTaskDialog({open,host,ready,prepare,close}:{open:boolean;host:string;ready:boolean;prepare:(draft:WorkbenchTaskDraft)=>void;close:()=>void}){
  const [objective,setObjective]=useState(''),[kind,setKind]=useState<'text'|'code'>('text');
  if(!open)return null;
  return <SetupDialog title={uiText('新建任务')} onClose={close} className="task-sheet"><form className="phone-task-form" onSubmit={event=>{
    event.preventDefault();if(!ready||!objective.trim())return;
    prepare({id:crypto.randomUUID(),objective:objective.trim(),kind});setObjective('');setKind('text');close();
  }}>
    <p className="task-device"><Icon name="computer" size={16}/>{uiText('执行设备')}<strong>{host}</strong></p>
    <label>{uiText('任务要求')}<textarea value={objective} onChange={event=>setObjective(event.target.value)} maxLength={12000} rows={3} placeholder={uiText('描述要完成的工作')}/></label>
    <fieldset className="task-kind"><legend>{uiText('任务类型')}</legend><div>
      <label><input type="radio" name="task-kind" checked={kind==='text'} onChange={()=>setKind('text')}/><span><Icon name="file" size={17}/>{uiText('文字与资料')}</span></label>
      <label><input type="radio" name="task-kind" checked={kind==='code'} onChange={()=>setKind('code')}/><span><Icon name="terminal" size={17}/>{uiText('代码与应用')}</span></label>
    </div></fieldset>
    <button className="button primary" type="submit" disabled={!ready||!objective.trim()}>{uiText('准备任务')}<Icon name="forward" size={16}/></button>
  </form></SetupDialog>;
}
