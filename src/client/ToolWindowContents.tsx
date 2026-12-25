import {uiText} from './language';
import {LibraryOriginalEditor} from './LibraryOriginalEditor';
import {isLibraryWorkspace} from '../shared/office-workspace';
import {ServerUwContent} from './agent-workbench/ServerUwContent';
import {RoomUwContent} from './room-coordinator/RoomUwContent';
import {useCallback,useRef} from 'react';
import {useToolWindows} from './ToolWindows';
import {useToolWindowSource} from './tool-window-sources';
import {ToolWindowFrame} from './ToolWindowFrame';
import {UwWindowContent} from './UwWindowContent';
import {MagicSpace} from './MagicSpace';
import {applicationPanelId,type ToolWindowEntry} from './tool-window-state';
import {UwDocumentWindow} from './UwDocumentEditor';
import {FilePreviewWindow} from './FilePreview';
import {UwDocumentScope} from './uw-document-client';
import {ApplicationPanel} from './application-center/ApplicationPanel';

function windowContents(entry:ToolWindowEntry,ready:boolean){
 const request=entry.request;
 const pluginId=applicationPanelId(request);
 if(pluginId!==undefined)return <ApplicationPanel entry={entry} ready={ready} pluginId={pluginId}/>;
 switch(request.kind){
  case 'document':if(isLibraryWorkspace(request.owner.threadId)&&request.source&&'documentId' in request.source)return <LibraryOriginalEditor entry={entry} documentId={request.source.documentId} ready={ready}/>;return <UwDocumentWindow entry={entry}/>;
  case 'file-preview':return <FilePreviewWindow entry={entry} ready={ready}/>;
  // Older window requests may include a chat tab. All now open session interactions.
  case 'uw':
  case 'session-settings':
  case 'magic-space':return <ScopedTool entry={entry} ready={ready}/>;
 }
}

export function ToolWindowContent({entry,ready}:{entry:ToolWindowEntry;ready:boolean}){return renderToolWindow(entry,ready);}
export function renderToolWindow(entry:ToolWindowEntry,ready:boolean){
 return <UwDocumentScope.Provider value={entry.request.owner.threadId}>{windowContents(entry,ready)}</UwDocumentScope.Provider>;
}

function ScopedTool({entry,ready}:{entry:ToolWindowEntry;ready:boolean}){
 const store=useToolWindows(),{request}=entry,source=useToolWindowSource(request.owner);
 const close=useCallback(()=>store.remove(entry.id),[store,entry.id]);
 const changeOpen=useCallback((value:boolean)=>{if(!value)close();},[close]);
 const closeGuard=useRef<(()=>void)|null>(null),registerClose=useCallback((handler:()=>void)=>{closeGuard.current=handler;},[]);
 const magic=request.kind==='magic-space',settings=request.kind==='session-settings';
 const title=magic?'Magic Space':settings?'会话设置':'会话交互';
 const Content='engine' in source&&source.engine==='codex-server'?ServerUwContent:UwWindowContent;
 return <ToolWindowFrame entry={entry} title={title} subtitle={magic?undefined:source.title} ariaLabel={`${title} · ${source.title}`}
   closeLabel={settings?uiText('关闭会话设置'):magic?uiText('关闭 Magic Space'):uiText('关闭会话交互')} onRequestClose={()=>closeGuard.current?closeGuard.current():close()} canDetach>
   {magic?<MagicSpace threadId={request.owner.threadId} sessionTitle={source.title} active ready={ready&&!source.archived&&!source.unavailable} open onOpenChange={changeOpen} onSelectSession={()=>{}} windowed/>
    :settings&&'engine' in source&&source.engine==='room'?<RoomUwContent owner={request.owner}/>
    :<Content owner={request.owner} settingsOnly={settings} onRequestClose={close} onRegisterClose={registerClose}/>}
 </ToolWindowFrame>;
}
