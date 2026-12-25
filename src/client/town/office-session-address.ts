import {createContext,type ComponentProps,type Dispatch,type SetStateAction} from 'react';
import type {ApplicationWorkspace} from '../ApplicationWorkspace';
import type {OfficeReloadView} from '../application-routing';

import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import type {HistorySearchTarget} from '../../shared/history-search';
import type {OfficeNotificationRequest} from './office-session';

export type TownSessionAddress=OfficeReloadView & {inOffice:boolean};

/** Only the main shell publishes a foreground conversation in its address bar. */
export const OfficeSessionAddress=createContext<((address:TownSessionAddress|null)=>void)|null>(null);

export type ProjectLinkOptions={historyTarget?:HistorySearchTarget;openUw?:OfficeNotificationRequest['openUw']};
/** Available inside the same computer's project shell. Paired room documents own their navigation. */
export const ProjectSessionNavigation=createContext<((session:AppWorkspaceSession,options?:ProjectLinkOptions)=>void)|null>(null);

type WorkspaceProps=ComponentProps<typeof ApplicationWorkspace>;
export type OfficeProjectPane={
 host:HTMLElement;
 session:AppWorkspaceSession;
 directory:{label:string;open:()=>void;files?:()=>void};
} & Pick<WorkspaceProps,'active'|'ready'|'historyTarget'|'onHistoryTargetConsumed'|'uwRequest'|'onOpenWorker'|'onOpenThread'|'onViewedSession'>;
export const OfficeProjectOutlet=createContext<Dispatch<SetStateAction<OfficeProjectPane|null>>|null>(null);

export function projectSessionHref(id:string){
 const url=new URL(location.href);
 for(const key of ['town','home','mail','applications','codexServer','multiAgent','officeSession','notificationSession','notificationSource','inbox','planConnect'])url.searchParams.delete(key);
 url.hash='';
 url.searchParams.set('app','codex');
 url.searchParams.set('workspaceSession',id);
 return url.href;
}
