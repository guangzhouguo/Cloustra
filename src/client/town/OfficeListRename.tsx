import {useState} from 'react';
import {isManagedSessionAgent,type AppWorkspaceDirectory,type AppWorkspaceSession} from '../../shared/agent-workspace';
import {OfficeRenameDialog} from './OfficeRenameDialog';

// Let the host check the binding and the authority to rename an original.
// Native Codex rows keep their separate native actions.
function managedEntry(session:AppWorkspaceSession){
 return isManagedSessionAgent(session.agent)&&!session.nativeThreadId&&!session.archived&&!session.sourceArchived;
}

export function useOfficeListRename(directory:AppWorkspaceDirectory|null,online:boolean){
 const [target,setTarget]=useState<AppWorkspaceSession|null>(null);
 const action=(session:AppWorkspaceSession)=>online&&managedEntry(session)?()=>setTarget(session):undefined;
 // Keep the original title for the host's comparison, but never carry an
 // open editor across a change of binding or removal from this directory.
 const current=target&&directory?.sessions.find(session=>session.id===target.id);
 const dialog=target&&current&&managedEntry(current)&&current.projectId===target.projectId&&current.agent===target.agent&&
  <OfficeRenameDialog session={target} online={online} onClose={()=>setTarget(null)}/>;
 return {action,dialog};
}
