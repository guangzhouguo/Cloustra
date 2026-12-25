import {createRoot} from 'react-dom/client';
import {ApplicationWorkspace} from '../../src/client/ApplicationWorkspace';
import {ApplicationSwitchContext} from '../../src/client/MobileApplicationSwitcher';
import {FixtureToolWindows} from './tool-window-provider';
import {setToken,setAccessMode,getDirectController} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/uw.css';
const application={id:'codex' as const,name:'项目',description:'App 项目与会话',mode:'local-sessions' as const,installed:true,localHistory:true,connectionNote:''};
setToken('synthetic-workspace-token');
const query=new URLSearchParams(location.search);
if(query.has('syntheticCloud'))setAccessMode('public');
if(query.has('syntheticDirect')){
 setAccessMode('public');const controller=getDirectController();controller.snapshot={...controller.snapshot,preference:'direct',state:'ready',version:'direct-business-v2'};
 controller.captureBusiness=()=>({peer:{requestRemote:async (call:any)=>(await fetch(`/fixture-direct-${call.operation}`)).json()} as any,signal:new AbortController().signal,release(){}});
}
const content=<ApplicationSwitchContext.Provider value={{applications:[application],selected:'codex',choose:()=>{}}}><ApplicationWorkspace app="codex" application={application} workspaceMode active ready={!query.has('noService')} onImportContext={()=>{}}/></ApplicationSwitchContext.Provider>;
createRoot(document.getElementById('root')!).render(query.has('roomUw')?<FixtureToolWindows>{content}</FixtureToolWindows>:content);
