import {stableWorkspace} from './workspace-release';
import {uiText} from './language';
import {createContext,useContext,useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {MobileAccessSettings,useMobileAccess} from './MobileAccess';
import {readinessForReport,type HostCapabilitiesReport,type CodexConnectionInfo,type CodexConnectionAction,type SetupAction,type SetupStep} from '../shared/host-capabilities';
import {useHostReadiness,useHostReadinessActivity} from './host-readiness';
import {computerStorageKey} from './computer-scope';
import {Icon} from './icons';
import './setup-center.css';
export const SETUP_OPEN='butler:setup-open';
const setupKey='butler:setup-complete';
function safeStorage(){try{return window.localStorage;}catch{return undefined;}}
export function setupComplete(storage:Pick<Storage,'getItem'>|undefined=typeof window==='undefined'?undefined:safeStorage()){try{return storage?.getItem(computerStorageKey(setupKey))==='1';}catch{return false;}}
export function completeSetup(storage:Pick<Storage,'setItem'>|undefined=safeStorage()){try{storage?.setItem(computerStorageKey(setupKey),'1');}catch{}}
export function shouldShowSetup(search:string,local:boolean,complete:boolean){const query=new URLSearchParams(search);return local&&!complete&&!query.has('app')&&!query.has('inbox');}
export function SetupDialog({title,onClose,children,className,backLabel}:{title:string;onClose:()=>void;children:ReactNode;className?:string;backLabel?:string}){
 const ref=useRef<HTMLDialogElement>(null),id=useId();
 useEffect(()=>{const element=ref.current;element?.showModal();
  // A new embedded view inherits keyboard focus. Start at the dialog title
  // instead of drawing an unsolicited ring around its first action.
  if(element?.querySelector('.dialog-close')===document.activeElement)
   element?.querySelector('h2')?.focus({preventScroll:true});
  return()=>element?.close();},[]);
 return createPortal(<dialog ref={ref} className={'setup-dialog'+(className?' '+className:'')} aria-labelledby={id} onCancel={event=>{event.preventDefault();event.stopPropagation();onClose();}}>
  <header>
   {backLabel&&<button type="button" className="dialog-back" aria-label={uiText('返回{0}', backLabel)} onClick={onClose}><Icon name="chevron" size={16}/>{backLabel}</button>}
   <h2 id={id} tabIndex={-1}>{title}</h2>
   <button type="button" className="button dialog-close" onClick={onClose} aria-label={uiText('关闭{0}', title)}><Icon name="close" size={20}/><span>{uiText('关闭')}</span></button>
  </header>
  {children}
 </dialog>,document.body);
}
const actionLabels:Record<SetupAction,string>={'repair-codex-connection':'安装/修复 Codex 连接','open-codex':'打开 Codex','configure-model':'配置模型','pair-mobile':'连接手机 / iPad','repair-documents':'检查文档环境'};
export const ModelConfiguration=createContext<(()=>void)|undefined>(undefined);
export function ConfigureModel(){
 const open=useContext(ModelConfiguration);
 return open?<button type="button" className="button" onClick={open}>{uiText('配置模型')}</button>:null;
}
export function SetupInstructions({action,platform}:{action:'configure-model'|'repair-documents';platform?:string}){
 if(action==='configure-model')return <><p>{uiText('请在「设置 → 云舱模型」中填写 API 密钥。同一账号只需填写一次。')}</p><ConfigureModel/></>;
 return <>
  <p>{uiText('云舱会自动准备 PDF 和图片编辑工具。请点击「重新检测」。')}</p>
  {!stableWorkspace&&platform==='darwin'&&<p>{uiText('Mac 开发版会下载缺少的组件。如果下载中断，请等主机恢复联网后重试。')}</p>}
  <p>{platform==='darwin'
   ?uiText('如需将 Office 文件转换为 PDF 预览，可使用已有的 LibreOffice，或在「应用中心 → 管理应用 → 办公组件」安装 LibreOfficeKit。')
   :uiText('如需将 Office 文件转换为 PDF 预览，可使用已有的 LibreOffice，或在「应用中心 → 管理应用 → 办公组件」按需安装。')}</p>
 </>;
}
export function SetupActionButton({action,disabled=false}:{action:SetupAction;disabled?:boolean}){
 const access=useMobileAccess(),state=useHostReadiness(),[help,setHelp]=useState(false);
 if(access.mode!=='local'&&action==='configure-model')return <SetupInstructions action={action}/>;
 if(access.mode!=='local')return <span className="settings-explanation">{uiText('请在主机上完成')}</span>;
 return <><button className="button" disabled={disabled||state.pending} onClick={()=>{if(action==='repair-codex-connection'||action==='open-codex')void state.run(action);else setHelp(true);}}>{uiText(actionLabels[action])}</button>
 {help&&<SetupDialog title={uiText(actionLabels[action])} onClose={()=>setHelp(false)}>{action==='pair-mobile'?<MobileAccessSettings/>:<div className="setup-help">{(action==='configure-model'||action==='repair-documents')&&<SetupInstructions action={action} platform={state.report?.platform}/>}<button className="button" onClick={()=>void state.refresh(true).catch(()=>{})}>{uiText('重新检测')}</button></div>}</SetupDialog>}</>;
}
export function setupStepDetail(step:SetupStep):string {
 if(step.reasonCode==='relay-not-started')return '连接入口已安装，本次 Codex 可能没有通过共享入口启动。请完成任务后正常退出，再从云舱打开。';
 if(step.reasonCode==='shared-connection-not-installed')return '尚未安装共享连接，请在主机上安装或修复连接。';
 if(step.reasonCode==='runtime-identity-stale')return '上次连接已过期。请完成当前任务后正常退出 Codex，再从云舱打开。';
 if(step.reasonCode==='connection-validation-failed')return uiText('连接身份校验未通过，请在本机修复。')+uiText(step.detail);
 return step.detail;
}
export function codexStatusText(mac:NonNullable<CodexConnectionInfo['mac']>){
 return !mac.hostConnected?uiText('Codex 未连接'):mac.state==='shared'?uiText('Codex 与 ChatGPT 已共用会话'):uiText('Codex 已连接');
}
export function CodexControls({connection,step,platform}:{connection:CodexConnectionInfo;step:SetupStep;platform?:string}){
 const access=useMobileAccess(),state=useHostReadiness();
 const [working,setWorking]=useState(''),[notice,setNotice]=useState('');
 const local=access.mode==='local'&&access.scope!=='collaboration-rooms';
 const mac=connection.mac;
 const connected=mac?.hostConnected??(step.state==='done');
 const shared=mac?.state==='shared';
 const hostStatus=mac
  ?codexStatusText(mac)
  :uiText(connected?'本机已连接 · 断开后自动重连':'等待自动重连');
 const menuEnabled=connection.menu==='enabled';
 const disabled=!!working||state.pending;
 const run=async(action:CodexConnectionAction)=>{
  if(!local||disabled)return;
  setNotice('');setWorking(action);
  try{
   const result=await state.run(action);
   if(!result)return;
   const ready=result.readiness?.steps.find(s=>s.id==='codex')?.state==='done';
   if(action==='reconnect'){
    // The Mac status below follows the latest report, including subsequent desktop changes.
    if(!result.codexConnection?.mac)setNotice(ready?'已确认连接可用。':'尚未连接，云舱会自动重试。');
   }
   else if(action==='open-shared'){
    setNotice('已请求打开 ChatGPT，正在确认连接…');
    for(const ms of [1200,2500,4500]){
     await new Promise(done=>setTimeout(done,ms));
     const next=await state.refresh();
     if(next?.codexConnection?.desktop==='shared'){setNotice('已确认 ChatGPT 共用本机服务。');return;}
    }
    setNotice('尚未确认共享。如果 ChatGPT 已在运行，请等任务结束后完全退出，再从这里打开。');
   }else setNotice(action==='enable-menu'?'已启用。下次从应用菜单启动 ChatGPT 时生效。':'已恢复原来的 ChatGPT 入口。');
  }catch{setNotice('请重新检测连接状态。');}finally{setWorking('');}
 };
 return <div className="codex-sharing">
  <div className="codex-sharing-status" role={mac?'status':undefined}>
   <span className="codex-auto"><span aria-hidden="true" className={connected?'connected':mac?'disconnected':''}/>{hostStatus}</span>
   {mac?.hostConnected&&!shared&&<p>{uiText('如需与 ChatGPT 共用会话，请在任务结束后退出 ChatGPT，再从云舱打开 Codex。')}</p>}
   {mac?.hostConnected&&mac.manual&&<p>{uiText('旧启动项归属或配置未能安全确认，请在本机检查登录项。')}</p>}
   {platform==='linux'&&<span>{connection.desktop==='shared'?uiText('已与 ChatGPT 共享'):connection.desktop==='unavailable'?uiText('未找到 ChatGPT'):connection.desktop==='unconfirmed'?uiText('ChatGPT 未确认共享'):uiText('ChatGPT 状态未知')}</span>}
  </div>
  {local?<><div className="codex-sharing-actions">
   <button type="button" className="button" disabled={disabled} onClick={()=>void run('reconnect')}>{working==='reconnect'?uiText('正在连接…'):uiText('重新连接')}</button>
   {connection.canOpen&&<button type="button" className="button" disabled={disabled} onClick={()=>void run('open-shared')}>{working==='open-shared'?uiText('正在打开…'):uiText('打开 ChatGPT')}</button>}
   {platform==='darwin'&&<SetupActionButton action={step.action??'open-codex'} disabled={disabled}/>}
  </div>
  {(connection.menu==='available'||menuEnabled)&&<div className="codex-menu-choice">
   <div><strong>{uiText('ChatGPT 自动共享')}</strong><p>{menuEnabled?uiText('从系统应用菜单打开 ChatGPT 时，自动使用同一个 Codex 服务。'):uiText('启用后，直接点应用菜单里的 ChatGPT 图标即可共享。仅对当前用户生效，可随时关闭。')}</p></div>
   <button type="button" role="switch" aria-label={uiText('ChatGPT 自动共享')} className="codex-menu-switch" disabled={disabled} aria-checked={menuEnabled} onClick={()=>void run(menuEnabled?'disable-menu':'enable-menu')}><span/></button>
  </div>}
  {connection.menu==='conflict'&&<p>{uiText('已保留自定义 ChatGPT 快捷方式。需要共享时，请从这里打开。')}</p>}
  {notice&&!state.error&&<p role="status">{uiText(notice)}</p>}</>:<div className="codex-sharing-actions"><button type="button" className="button" disabled={disabled} onClick={()=>void state.refresh().catch(()=>{})}>{uiText('刷新状态')}</button><span>{uiText('请在本机管理连接')}</span></div>}
 </div>;
}
export function SetupSteps({steps,report}:{steps:SetupStep[];report?:HostCapabilitiesReport}){
 return <ol className="setup-steps">{steps.map(step=>{
  const connection=step.id==='codex'?report?.codexConnection:undefined;
  // Sharing with ChatGPT is optional once Cloustra can use Codex.
  const state=connection?.mac?.hostConnected?'done':step.state;
  const showDetail=!connection||state!=='done';
  return <li key={step.id} data-setup-step={step.id}>
   <span className={'setup-state '+state}>{step.id==='documents'&&(state==='optional'||state==='pending')?uiText('使用时验证'):state==='done'?uiText('已就绪'):state==='optional'?uiText('可稍后'):state==='blocked'?uiText('待准备'):uiText('待设置')}</span>
   <h3>{uiText(step.label)}</h3>
   {step.action==='configure-model'?<SetupInstructions action={step.action}/>:<>
    {showDetail&&<p>{uiText(setupStepDetail(step))}</p>}
    {connection?<CodexControls connection={connection} step={step} platform={report?.platform}/>:step.action&&<SetupActionButton action={step.action}/>}
   </>}
  </li>;
 })}</ol>;
}
export function SetupCenter({onFinish,report:provided}:{onFinish?:()=>void;report?:HostCapabilitiesReport}){
 useHostReadinessActivity();
 const state=useHostReadiness(),access=useMobileAccess(),report=provided??state.report;
 const finish=()=>{completeSetup();onFinish?.();};
 const steps=report && readinessForReport(report).steps.filter(step=>['codex','model','documents'].includes(step.id));
 return <section className="setup-center" aria-label={uiText(onFinish?'开始使用云舱':'就绪中心')}>
  {onFinish&&<div className="setup-intro"><span className="eyebrow">{uiText('开始使用')}</span><h2>{uiText('先准备好，再开始工作')}</h2><p>{uiText('连接已有的 Codex 会话并配置模型，也可以稍后设置。')}</p></div>}
  {state.error&&<p role="alert">{uiText(state.error)} {report&&uiText('以下为上次检测结果。')}</p>}
  {steps?<SetupSteps report={report} steps={steps}/>:!state.error&&<p role="status">{uiText('正在检查本机…')}</p>}
  {access.mode!=='local'&&<p>{uiText('请在运行云舱的电脑上调整连接设置。你仍可以查看历史和使用已连接的功能。')}</p>}
  <div className="button-row">
   {onFinish&&<><button className="button" onClick={finish}>{uiText('稍后设置')}</button><button className="button primary" onClick={finish}>{uiText('进入工作台')}</button></>}
   <button className="button" disabled={state.pending} onClick={()=>void state.refresh(access.mode==='local').catch(()=>{})}>{state.pending?uiText('正在检测…'):uiText('重新检测')}</button>
  </div>
  {onFinish&&<p className="settings-explanation">{uiText('可以在「功能状态」或云舱设置中再次打开。')}</p>}
 </section>;
}
