import {AgentStatusRow,ConnectionRow} from './AgentConnection';
import {managedDrivers,nativeCodex} from './session-drivers';
import {createContext,useContext,type ReactNode,useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {readinessForReport,type HostCapabilitiesReport,type SetupStep} from '../shared/host-capabilities';
import {uiText} from './language';
import {ModelConfiguration,CodexControls,SetupActionButton,setupStepDetail} from './SetupCenter';
import {useHostReadiness,useHostReadinessActivity} from './host-readiness';
import {useMobileAccess} from './MobileAccess';
import {Icon} from './icons';
import './host-capabilities.css';

const FeatureEntry=createContext<{entry:HTMLButtonElement|null;open:(entry:HTMLButtonElement)=>void}|null>(null);

// Keep the status dialog open when navigation switches between the desktop bar and mobile drawer.
export function FeatureStatusProvider({children,configureModel,closeStartup}:{children:ReactNode;configureModel?:()=>void;closeStartup?:()=>void}){
 const [entry,setEntry]=useState<HTMLButtonElement|null>(null);
 return <ModelConfiguration.Provider value={configureModel}><FeatureEntry.Provider value={{entry,open:setEntry}}>
  {children}
  {(entry||closeStartup)&&createPortal(<FeatureDialog trigger={entry} close={closeStartup??(()=>setEntry(null))}/>,document.body)}
 </FeatureEntry.Provider></ModelConfiguration.Provider>;
}

export function HostCapabilitiesButton(){
 const host=useContext(FeatureEntry);
 const button=useRef<HTMLButtonElement>(null);
 if(!host)return <FeatureStatusProvider><HostCapabilitiesButton/></FeatureStatusProvider>;
 return <button ref={button} type="button" className="host-capabilities-entry" aria-label={uiText('查看本机可用功能')}
  aria-haspopup="dialog" aria-expanded={!!host.entry&&host.entry===button.current} onClick={event=>host.open(event.currentTarget)}>
  <Icon name="activity" size={14}/><span>{uiText('功能状态')}</span>
 </button>;
}

function CodexStatusRow({step,report}:{step:SetupStep;report:HostCapabilitiesReport}){
 const connection=report.codexConnection;
 const ready=connection?.mac?.hostConnected??step.state==='done';
 const shared=connection?.desktop;
 const detail=setupStepDetail(step);
 const hint=!ready||!connection?detail:connection.mac?connection.mac.detail:
  shared==='shared'?'断开后自动重连 · 已与 ChatGPT 共享':shared==='unconfirmed'?'断开后自动重连 · ChatGPT 共享未确认':'断开后自动重连';
 return <ConnectionRow id={step.id} title={uiText('{0} 连接',nativeCodex.name)} ready={ready} hint={uiText(hint)}>
   {connection?<CodexControls connection={connection} step={step} platform={report.platform}/>:<>
    <p>{uiText(detail)}</p>
    {step.action&&<SetupActionButton action={step.action}/>}
   </>}
 </ConnectionRow>;
}

function FeatureDialog({trigger,close}:{trigger:HTMLButtonElement|null;close:()=>void}){
 useHostReadinessActivity();
 const {report,pending,error,refresh,refreshAgents}=useHostReadiness(),access=useMobileAccess();
 const dialog=useRef<HTMLDialogElement>(null),title=useId();
 const local=access.mode==='local'&&access.scope!=='collaboration-rooms';
 const steps=report&&readinessForReport(report).steps;
 const codex=steps?.find(step=>step.id===nativeCodex.provider);
 useEffect(()=>{
  const element=dialog.current!;
  element.showModal();
  return()=>{
   element.close();
   if(trigger?.isConnected)trigger.focus({preventScroll:true});
  };
 },[trigger]);
 const [refreshing,setRefreshing]=useState(false);
 const recheck=()=>{
  setRefreshing(true);
  void Promise.allSettled([refresh(local),refreshAgents()]).finally(()=>setRefreshing(false));
 };
 return <dialog ref={dialog} className="host-capabilities-dialog" aria-labelledby={title}
   onCancel={e=>{e.preventDefault();close()}}
   onClick={e=>{if(e.target===e.currentTarget)close()}}>
  <section className="feature-status" aria-label={uiText('就绪中心')}>
   <header>
    {/* Keep initial dialog focus stable while startup enables the refresh action. */}
    <h2 id={title} tabIndex={-1}>{uiText('功能状态')}</h2>
    <button type="button" className="feature-refresh" disabled={pending||refreshing} onClick={recheck}>
     <Icon name="refresh" size={16}/>{uiText(pending||refreshing?'正在检测…':'重新检测')}
    </button>
    <button type="button" className="icon-button" aria-label={uiText('关闭功能状态')} onClick={close}><Icon name="close" size={18}/></button>
   </header>
   <div className="feature-body">
    {error&&<p role="alert">{uiText(error)} {report&&uiText('以下为上次检测结果。')}</p>}
    {!report&&!error&&<p role="status">{uiText('正在检查本机…')}</p>}
    {report&&codex&&<CodexStatusRow step={codex} report={report}/>}
    {report&&access.scope!=='collaboration-rooms'&&managedDrivers.map(driver=><AgentStatusRow driver={driver} key={driver.provider}/>)}
   </div>
  </section>
 </dialog>;
}
