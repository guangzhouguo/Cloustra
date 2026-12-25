import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {HostScreenControl} from '../../src/client/HostScreenControl';
import {MobileApplicationSwitcher,ApplicationSwitchContext} from '../../src/client/MobileApplicationSwitcher';
import {SetupDialog} from '../../src/client/SetupCenter';
import {setAccessMode,setToken} from '../../src/client/api';
import '../../src/client/styles.css';import '../../src/client/mobile-navigation.css';
setAccessMode(new URLSearchParams(location.search).has('local')?'local':'public');setToken('fixture-token');
function Fixture(){
 const[open,setOpen]=useState(false),[drawer,setDrawer]=useState(true);
 if(!new URLSearchParams(location.search).has('navigation'))return <HostScreenControl/>;
 return <ApplicationSwitchContext.Provider value={{applications:[],selected:null,choose:()=>{},screen:()=>setOpen(true)}}>
  {drawer&&<div className="workspace-shell"><MobileApplicationSwitcher onChoose={()=>setDrawer(false)}/></div>}
  {open&&<SetupDialog title="主机锁屏" onClose={()=>setOpen(false)}><HostScreenControl/></SetupDialog>}
 </ApplicationSwitchContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
