import type {AppWorkspaceSession} from '../shared/agent-workspace';
import type {AttentionSession,SessionAttentionStore,SessionIndicator} from './session-attention';
import {sessionActivity} from './server-session-activity';
export function workspaceSessionSummary(record:AppWorkspaceSession):AttentionSession {
  return {...record.summary,id:record.nativeThreadId??record.id,attentionLegacyId:record.id,provider:record.agent,title:record.title,cwd:record.cwd,model:record.summary?.model??null,updatedAt:record.updatedAt,archived:record.archived,state:record.summary?.state??'unknown',stateSource:record.summary?.stateSource??'app',capabilities:record.summary?.capabilities??{read:true,send:false,interrupt:false}};
}

// Live history and directory updates can arrive in either order. A strictly
// later reply supersedes an old running turn, never a new or unnumbered run.
export function workspaceSessionActivity(session:AppWorkspaceSession,attention:SessionAttentionStore){
  const activity=sessionActivity(session),turn=session.summary?.latestTurn;
  if(activity==='running'&&turn?.status==='inProgress'&&turn.ordinal!=null){
    const completed=attention.lastCompletion(workspaceSessionSummary(session));
    if(completed?.ordinal!=null&&completed.ordinal>turn.ordinal)return;
  }
  return activity;
}

// A persisted turn can still say inProgress after the host has stopped it.
// Keep the workspace's native activity check separate from read receipts.
export function workspaceSessionIndicator(session:AppWorkspaceSession,attention:SessionAttentionStore):SessionIndicator|undefined{
  const activity=workspaceSessionActivity(session,attention);
  if(activity)return activity;
  if(!session.archived&&attention.hasUnread(workspaceSessionSummary(session)))return 'unread';
}
