import {uiText} from '../language';
import {Icon} from '../icons';
import {openConference} from '../meetings/open-conference';
import {errorText} from '../api';
import {useContext,useState} from 'react';
import {ApplicationSwitchContext,MobileApplicationSwitcher} from '../MobileApplicationSwitcher';
import {SetupDialog} from '../SetupCenter';
import './town-applications.css';

/** Town owns the application directory; opening a tool keeps its original workspace. */
export function TownApplications({phoneRefresh}:{phoneRefresh?:()=>void}={}){
 const navigation=useContext(ApplicationSwitchContext),[open,setOpen]=useState(false),[error,setError]=useState('');
 if(!navigation)return null;
 const showSwitcher=!!phoneRefresh||!navigation.desktopMenu;
 return <>
  {!phoneRefresh&&navigation.center&&<button type="button" className="town-secondary town-applications-open" aria-label={uiText('打开应用中心')} onClick={navigation.center}><Icon name="apps" size={16}/>{uiText('应用中心')}</button>}
  {phoneRefresh?<button type="button" className="android-town-workspace" aria-label={uiText('工作区')} aria-haspopup="dialog" onClick={()=>{setError('');setOpen(true);}}>
   <Icon name="apps" size={21}/>
  </button>:showSwitcher&&<button type="button" className="town-secondary town-applications-open" aria-haspopup="dialog" onClick={()=>{setError('');setOpen(true);}}><Icon name="panel" size={16}/>{uiText('切换工作区')}</button>}
  {open&&showSwitcher&&<SetupDialog title={phoneRefresh?uiText('工作区'):uiText('切换工作区')} onClose={()=>setOpen(false)}>
   <div className="town-applications">
    {error&&<p role="alert">{uiText(error)}</p>}
    <MobileApplicationSwitcher fromTown onChoose={()=>setOpen(false)}>
     {phoneRefresh&&<button type="button" onClick={()=>{phoneRefresh();setOpen(false);}}><Icon name="refresh" size={22}/>{uiText('刷新城镇目录')}</button>}
     <button type="button" aria-label={uiText('打开云舱会议')} onClick={()=>{
      setError('');
      void openConference().then(()=>setOpen(false)).catch(reason=>setError(errorText(reason)));
     }}><Icon name="person" size={22}/>{uiText('云舱会议')}</button>
    </MobileApplicationSwitcher>
   </div>
  </SetupDialog>}
 </>;
}
