import {useContext,useState,type Ref} from 'react';
import {WideWebTabs} from './AndroidWorkspaceNavigation';
import type {AndroidDestination} from './AndroidWorkspace';
import {ClipboardButton} from './Clipboard';
import {HostCapabilitiesButton} from './HostCapabilities';
import {Icon,type IconName} from './icons';
import {uiText} from './language';
import {LanguagePicker} from './LanguagePicker';
import {ModelConfiguration,SetupDialog} from './SetupCenter';
import {futureShortcuts} from './WorkspaceNavigation';
import {WorkspaceAbout} from './WorkspaceAbout';
import './workspace-hub.css';

type Props={navigate:(target:AndroidDestination)=>void;copilotSlot?:Ref<HTMLSpanElement>};

export function WorkspaceHub({navigate,copilotSlot}:Props){
 const wide=useContext(WideWebTabs),openModel=useContext(ModelConfiguration);
 const [future,setFuture]=useState(false);
 const link=(target:AndroidDestination,icon:IconName,label:string)=>
  <button type="button" key={target} onClick={()=>{setFuture(false);navigate(target);}}>
   <Icon name={icon} size={20}/><span>{uiText(label)}</span>
  </button>;
 return <div className="workspace-hub">
  {!wide&&<div className="hub-grid hub-town">
   <button type="button" onClick={()=>navigate('town')}>
    <Icon name="town" size={20}/><span>{uiText('我的城镇')}</span><Icon name="chevron" size={16}/>
   </button>
  </div>}
  <div className="hub-grid" role="group" aria-label={uiText('工作区应用')}>
   {link('files','file','文件中心')}
   {link('applications','apps','应用中心')}
   {link('meeting','person','云舱会议')}
   <span className="hub-copilot" ref={copilotSlot}/>
   <ClipboardButton/>
   <HostCapabilitiesButton/>
  </div>
  <div className="hub-grid hub-preferences" role="group" aria-label={uiText('偏好与安全')}>
   {link('credentials','shield','账号与密钥')}
   {openModel&&<button type="button" onClick={openModel}>
    <Icon name="spark" size={20}/><span>{uiText('云舱模型')}</span>
   </button>}
   {link('appearance','sun','外观')}
   <LanguagePicker/>
  </div>
  <div className="hub-footer">
   <WorkspaceAbout/>
   <button type="button" aria-haspopup="dialog" aria-expanded={future} onClick={()=>setFuture(true)}>
    <Icon name="spark" size={18}/>{uiText('未来方向')}<Icon name="chevron" size={15}/>
   </button>
  </div>
  {future&&<SetupDialog className="hub-future" title={uiText('未来方向')} backLabel={uiText('枢纽')} onClose={()=>setFuture(false)}>
   <div className="hub-grid">
    {link('mail','inbox','邮箱')}
    {futureShortcuts.map(item=>link(item.id,item.icon,item.label))}
   </div>
  </SetupDialog>}
 </div>;
}
