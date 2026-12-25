import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ApplicationWorkspace} from '../../src/client/ApplicationWorkspace';
import {PaintWorkspace} from '../../src/client/PaintWorkspace';
import {ApplicationSwitchContext} from '../../src/client/MobileApplicationSwitcher';
import {ClipboardProvider} from '../../src/client/Clipboard';
import {ThemeProvider} from '../../src/client/ThemeToggle';
import {setToken} from '../../src/client/api';
import type {ApplicationId,ApplicationInfo} from '../../src/shared/types';
import '../../src/client/multi-agent-workbench.css';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/mobile-navigation.css';
import '../../src/client/tablet.css';
import '../../src/client/theme.css';
const applications:ApplicationInfo[]=[
 {id:'butler',name:'云舱',mode:'butler'},
 {id:'codex',name:'项目',mode:'local-sessions'},
 {id:'zcode',name:'ZCode 历史',mode:'official-web'},
 {id:'paint',name:'PS',mode:'drawing'},
].map(app=>({...app,description:'',installed:true,localHistory:true,connectionNote:''})) as ApplicationInfo[];
setToken('synthetic-navigation-token');
function Fixture(){
 const [selected,choose]=useState<ApplicationId|null>('codex');
 return <ThemeProvider><ClipboardProvider><ApplicationSwitchContext.Provider value={{applications,selected,choose,home:()=>choose(null),town:()=>choose(null),center:()=>choose(null),mail:()=>choose(null),server:()=>choose(null),multiAgent:()=>choose(null)}}><div className="workspace-shell"><nav className="application-rail"><span>桌面工具</span></nav><div className="workspace-body">{location.search==='?paint'?<PaintWorkspace active source={null}/>:<ApplicationWorkspace app="codex" application={applications[1]} workspaceMode active ready onImportContext={()=>{}}/>}<output aria-label="所选应用" hidden>{selected??'home'}</output></div></div></ApplicationSwitchContext.Provider></ClipboardProvider></ThemeProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
