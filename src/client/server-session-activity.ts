import {needsNativeRunState,type AppWorkspaceSession} from '../shared/agent-workspace';
import type {ServerSessionSummary} from '../shared/agent-workbench';
import type {SessionSummary} from '../shared/types';
export {serverLastCompletedTurn as serverReply} from '../shared/server-last-reply';

export type SessionActivity='running'|'paused';

export function nativeSessionPaused(summary:SessionSummary){
 return summary.provider==='codex'&&!summary.archived&&summary.stateSource!=='codex-server'&&
  !!summary.latestTurn?.id&&summary.latestTurn.status==='interrupted';
}

// An interrupted Server message alone doesn't mean that turn can be resumed.
export function serverSessionActivity(session:Pick<ServerSessionSummary,'turnId'|'pausedTurnId'|'archived'|'pendingCount'>&{state:string}):SessionActivity|undefined{
 if(session.archived)return;
 if(session.state==='running'||session.state==='sending')return 'running';
 if(session.state==='failed'&&!session.pendingCount&&session.pausedTurnId&&session.pausedTurnId===session.turnId)return 'paused';
}

export function sessionActivity(session:AppWorkspaceSession):SessionActivity|undefined{
 if(session.archived||needsNativeRunState(session)&&session.nativeRunState!=='active')return;
 const summary=session.summary;
 if(!summary)return;
 if(summary.latestTurn?.status==='inProgress'||!summary.latestTurn&&['inProgress','running'].includes(summary.state))return 'running';
 if(session.executionDriver==='codex-server'){
  return serverSessionActivity({state:summary.state,turnId:summary.latestTurn?.id??null,pausedTurnId:session.pausedTurnId,pendingCount:session.pendingInteractionCount});
 }
 if(session.agent==='codex'&&session.nativeThreadId&&nativeSessionPaused(summary))return 'paused';
}
