import {createContext,useContext,type ReactNode} from 'react';
import {createPortal} from 'react-dom';

export const MspaceDockContext=createContext<HTMLElement|null>(null);
// Standalone windows keep their own controls. The desktop workbench gives its
// active view a slot in the same row as the device and primary navigation.
export const WorkspaceToolbarHost=createContext<HTMLElement|null|undefined>(undefined);
export function usePhoneSessionToolbar(){
 const host=useContext(WorkspaceToolbarHost);
 return host?.classList.contains('android-session-tools')?host:null;
}
export function WorkspaceToolbarSection({active,children,fallback=children}:{active:boolean;children:ReactNode;fallback?:ReactNode}){
 const host=useContext(WorkspaceToolbarHost);
 if(host===undefined||(!host&&active&&typeof document==='undefined'))return fallback;
 return active&&host?createPortal(children,host):null;
}
