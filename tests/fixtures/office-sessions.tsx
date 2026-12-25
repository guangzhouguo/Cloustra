import {ToolWindowsProvider,ToolWindowsHost} from '../../src/client/ToolWindows';
import {renderToolWindow} from '../../src/client/ToolWindowContents';
import {ApplicationWorkspace} from '../../src/client/ApplicationWorkspace';
import {useService} from '../../src/client/hooks';
import {MobileAccessGate} from '../../src/client/MobileAccess';
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {App} from '../../src/client/App';
import {DesktopTransferProgress} from '../../src/client/DesktopTransferProgress';
import {ApplicationSwitchContext} from '../../src/client/MobileApplicationSwitcher';
import {TownWorkspace} from '../../src/client/town/TownWorkspace';
import {useMobileViewport} from '../../src/client/mobile';
import {ClipboardProvider} from '../../src/client/Clipboard';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/compact-composer.css';
import '../../src/client/mobile-navigation.css';
import '../../src/client/tablet.css';
setToken('office-fixture');
for(const type of ['butler:open-chatgpt-browser','butler-paint-open','butler:setup-open'])window.addEventListener(type,event=>{document.body.dataset.navigation=JSON.stringify({type,detail:(event as CustomEvent).detail});});
function ConnectedOffice(){const service=useService();return service.data?<Office/>:<p>Connecting fixture</p>;}
function Office(){useMobileViewport();const [active,setActive]=useState(true),[project,setProject]=useState(false),draftTest=new URLSearchParams(location.search).has('drafts');return <ApplicationSwitchContext.Provider value={{applications:[{id:'butler',name:'云舱'},{id:'codex',name:'项目'},{id:'zcode',name:'ZCode'}] as any,selected:null,home:()=>{},town:()=>{},townActive:true,center:()=>{},mail:()=>{},server:()=>{},screen:()=>{},credentials:()=>{},multiAgent:()=>{},choose:id=>{document.body.dataset.switchedApplication=id;}}}><ClipboardProvider><ToolWindowsProvider><div className="workspace-shell" style={{display:'flex',flexDirection:'column'}}><button onClick={()=>setActive(!active)}>测试办公室可见</button><div className="workspace-host">{draftTest&&<><button onClick={()=>setProject(!project)}>测试项目视图</button><div hidden={!project} data-project-draft><ApplicationWorkspace app="codex" application={{id:'codex',name:'项目',description:'fixture',mode:'local-sessions',installed:true,localHistory:true,connectionNote:''}} active={project} ready sessionOnly workspaceMode workflowRequest={{id:1,threadId:'11111111-1111-4111-8111-111111111111'}} onImportContext={()=>{}}/></div></>}<div hidden={project}><TownWorkspace active={active&&!project} ready onSession={()=>{}} onProjects={()=>{}} onOpenThread={id=>{document.body.dataset.openedThread=id;}} onImportContext={text=>{document.body.dataset.importedContext=text;}}/></div></div></div><ToolWindowsHost ready renderWindow={entry=>renderToolWindow(entry,true)}/></ToolWindowsProvider></ClipboardProvider></ApplicationSwitchContext.Provider>;}
createRoot(document.getElementById('root')!).render(new URLSearchParams(location.search).has('officeSession')?<App/>:new URLSearchParams(location.search).has('real')?<ConnectedOffice/>:new URLSearchParams(location.search).has('publicOffice')?<MobileAccessGate><DesktopTransferProgress/><Office/></MobileAccessGate>:<Office/>);
