import {OfficeBoard} from '../../src/client/town/OfficeBoard';
import {emptyTownLayout} from '../../src/shared/town-layout';
import {WorkspaceSessionPendingBadge} from '../../src/client/SessionPendingBadge';
import {createRoot} from 'react-dom/client';
import {useAppWorkspace} from '../../src/client/useAppWorkspace';
import {useTownDirectory} from '../../src/client/town/town-data';
import {useSharedWorkspaceDirectory,beginWorkspaceRename,finishWorkspaceRename} from '../../src/client/workspace-directory-client';
import {attachWorkspaceLive} from '../../src/client/workspace-live-client';
import {dispatchSyncEvent} from '../../src/client/sync-events';
import {setToken} from '../../src/client/api';
setToken('directory-fixture');
const sent:Record<string,unknown>[]=[];
class Socket extends EventTarget {readyState=1;send(text:string){sent.push(JSON.parse(text));}}
const socket=new Socket();attachWorkspaceLive(socket as unknown as WebSocket,()=> 'directory-fixture');
socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'workspace.live',version:1})}));
let rename:ReturnType<typeof beginWorkspaceRename>|undefined;
Object.assign(window,{directoryFixture:{sent,push(value:unknown){const id=sent.filter(value=>value.type==='workspace.watch').at(-1)?.id;socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'workspace.update',id,index:0,done:true,data:JSON.stringify(value)})}));},legacy(){dispatchSyncEvent({type:'directory.changed'});},rename(nativeId:string,title:string){rename=beginWorkspaceRename(nativeId,title);},finish(title:string){if(rename)finishWorkspaceRename(rename,title);}}});
function Project(){const value=useAppWorkspace(true,true,true,null);return <div data-testid="project">{value.directory?.sessions[0]?.title}<WorkspaceSessionPendingBadge session={value.directory?.sessions[0]}/></div>;}
function Office(){const value=useTownDirectory(true,true);return <div data-testid="office">{value.directory?.sessions[0]?.title}</div>;}
function Board(){const value=useSharedWorkspaceDirectory(true);return <OfficeBoard directory={value.directory} layout={{...emptyTownLayout(),windows:value.directory?.sessions.map(item=>item.id)??[]}} active={false} connectionReady={false} picker={false} onPickerChange={()=>{}} onChange={()=>{}} onSession={()=>{}} onProjects={()=>{}}/>;}
function Selector(){const value=useSharedWorkspaceDirectory(true);return <select aria-label="应用会话">{value.directory?.sessions.map(item=><option key={item.id}>{item.title}</option>)}</select>;}
createRoot(document.getElementById('root')!).render(<><Project/><Office/><Selector/><Board/></>);
