import {uiText} from './language';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import {useSessionPendingCount} from './session-pending-count';

export function WorkspaceSessionPendingBadge({session}:{session?:AppWorkspaceSession}){
  const threadId=session?.agent==='codex'&&session.executionDriver!=='codex-server'&&!session.archived?session.nativeThreadId:null;
  return <SessionPendingBadge threadId={threadId??undefined} count={session?.pendingInteractionCount??session?.summary?.pendingInteractionCount}/>;
}

export function SessionPendingBadge({count:catalogCount,threadId}:{count:number|undefined;threadId?:string}){
  const count=useSessionPendingCount(threadId,catalogCount);
  if(!Number.isSafeInteger(count)||!count||count<0)return null;
  const label=uiText('{0} 项待你处理',count);
  return <span className="codex-session-pending" role="status" aria-label={label} title={label}>{count>99?'99+':count}</span>;
}
