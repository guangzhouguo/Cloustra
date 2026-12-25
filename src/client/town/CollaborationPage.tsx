import {uiText} from '../language';
import {useEffect,useState} from 'react';
import {TownWorkspace} from './TownWorkspace';
import {useService} from '../hooks';
import {useMobileAccess} from '../MobileAccess';
import {DirectConnection,useDirectConnection} from '../DirectConnection';
import {useAccountDevices} from '../AccountDevices';
import {apiGet,errorText} from '../api';
import {HostReadinessProvider} from '../host-readiness';
import {ToolWindowsProvider,ToolWindowsHost} from '../ToolWindows';
import {renderToolWindow} from '../ToolWindowContents';
import {ButlerWorkspace} from '../ButlerWorkspace';
import {ApplicationWorkspace} from '../ApplicationWorkspace';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import {COLLABORATION_READY,COLLABORATION_VISIBILITY} from '../../shared/collaboration';
import {assertCollaborationCapability} from './collaboration-client';
import {setAppSurfaceActive} from '../app-surface-visibility';

/** Runs inside the target's authenticated document, never the parent host's API scope. */
export function CollaborationPage(){
 const query=new URLSearchParams(location.search),hostId=query.get('collaboration'),parentOrigin=query.get('parentOrigin');
 const account=useAccountDevices(),service=useService(),access=useMobileAccess(),direct=useDirectConnection();
 const [active,setActive]=useState(true),[checked,setChecked]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState<AppWorkspaceSession|null>(null),[roomKey,setRoomKey]=useState(0),[projects,setProjects]=useState(false),[imported,setImported]=useState<{id:string;text:string}|null>(null);
 const ready=!!service.data&&service.authorized&&(direct.state==='ready'||access.mode==='local'||service.online);
 const validTarget=!!hostId&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(hostId)&&(!account||account.hostId===hostId);
 useEffect(()=>{if(window.parent===window||!parentOrigin)return;const receive=(event:MessageEvent)=>{if(event.source===window.parent&&event.origin===parentOrigin&&event.data?.type===COLLABORATION_VISIBILITY&&event.data.hostId===hostId&&typeof event.data.active==='boolean')setActive(event.data.active);};window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive);},[hostId,parentOrigin]);
 useEffect(()=>{setAppSurfaceActive(active);return()=>setAppSurfaceActive(true);},[active]);
 useEffect(()=>{if(!ready||!validTarget)return;let closed=false;void apiGet('/api/codex-server').then(value=>{assertCollaborationCapability(value,true);if(!closed){setChecked(true);setError('');}}).catch(e=>{if(!closed)setError(errorText(e));});return()=>{closed=true;};},[ready,validTarget]);
 const failure=!validTarget?'目标设备与当前连接不匹配，请返回设备列表重新选择。':error;
 useEffect(()=>{if(!parentOrigin||window.parent===window||!checked&&!failure)return;try{const origin=new URL(parentOrigin);if(origin.origin!==parentOrigin||!['http:','https:'].includes(origin.protocol))return;window.parent.postMessage({type:COLLABORATION_READY,hostId,...failure?{error:failure}:{}},parentOrigin);}catch{}},[checked,failure,hostId,parentOrigin]);
 const back=()=>{setProjects(false);setImported(null);setSelected(null);setRoomKey(n=>n+1);};
 return <section className="collaboration-page" aria-label={uiText('设备原工作区')}>{access.scope!=='collaboration-rooms'&&<DirectConnection quiet compact ready={!!service.data}/>}{failure?<p role="alert">{uiText(failure)}</p>:!checked?<p role="status">{uiText('正在确认设备原工作区…')}</p>:<ToolWindowsProvider><HostReadinessProvider writesReady={ready} active={active}>
 <div hidden={!!selected||projects||!!imported}><TownWorkspace key={roomKey} collaborationEmbedded active={active&&!selected&&!projects&&!imported} ready={ready} onSession={setSelected} onProjects={()=>setProjects(true)} onImportContext={text=>setImported({id:crypto.randomUUID(),text})}/></div>
 {(selected||projects||imported)&&<><button className="town-secondary" onClick={back}>{uiText('返回原房间')}</button>{imported?<ButlerWorkspace service={service} selectedApplication={null} importedContext={imported} onOpenApplication={()=>{setImported(null);setProjects(true);}}/>:<ApplicationWorkspace app="codex" application={{id:'codex',name:'项目',description:'原 Session',mode:'local-sessions',installed:true,localHistory:true,connectionNote:''}} onImportContext={text=>setImported({id:crypto.randomUUID(),text})} sessionOnly={!!selected} workspaceMode workflowRequest={selected?{id:1,threadId:selected.nativeThreadId??selected.id,workspaceSession:selected}:undefined} active={active} ready={ready}/>}</>}
 <ToolWindowsHost ready={ready&&active} renderWindow={entry=>renderToolWindow(entry,ready&&active)}/></HostReadinessProvider></ToolWindowsProvider>}</section>;
}
