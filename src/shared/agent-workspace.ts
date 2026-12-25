import {z} from 'zod';

import type {SessionSummary} from './types.js';
// Sources declare capabilities separately from registration. The room coordinator is a
// separate, managed role, not a selectable provider for a regular session.
export const sessionAgents={
  codex:{name:'Codex',label:'GPT',transport:'native',logo:'openai'},
  zcode:{
    name:'ZCode',label:'ZCode',transport:'workspace',logo:'zcode',
    sourceId:/^sess(?:ion)?_[a-zA-Z0-9_-]{1,128}$/,bindingField:'zcodeSessionId',openPath:'/api/apps/zcode/open'
  },
  antigravity:{
    name:'Antigravity',label:'Antigravity',transport:'workspace',logo:'antigravity',
    sourceId:/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,bindingField:'sourceSessionId',openPath:undefined
  }
} as const;
export type SessionAgent=keyof typeof sessionAgents;
export type WorkspaceAgent=SessionAgent|'deepseek';
export type ManagedSessionAgent={
  [K in SessionAgent]:typeof sessionAgents[K]['transport'] extends 'workspace'?K:never
}[SessionAgent];
export function isManagedSessionAgent(agent:string):agent is ManagedSessionAgent{
  return isSessionAgent(agent)&&sessionAgents[agent].transport==='workspace';
}
export const importAgents=Object.keys(sessionAgents) as [SessionAgent,...SessionAgent[]];
export type ImportAgent=SessionAgent;
export function isSessionAgent(key:string):key is SessionAgent{return Object.hasOwn(sessionAgents,key);}
export const workspaceAgentName=(agent:WorkspaceAgent)=>agent==='deepseek'?'房间主会话':sessionAgents[agent].label;
export type CollaborationHandling = 'execute_reply' | 'execute_wait_reply' | 'no_execute';
export interface AgentSessionSettings {
  threadId:string; sessionId:string; projectId:string; title:string;
  agent:WorkspaceAgent; collaboration:CollaborationHandling; revision:number;
  agents:Array<{id:WorkspaceAgent;name:string;available:boolean;reason?:string}>;
  collaborationConnected:boolean;
}
export interface AgentSessionSettingsUpdate {
  revision:number; agent?:WorkspaceAgent; collaboration?:CollaborationHandling;
}
export const UNGROUPED_PROJECT_ID='00000000-0000-4000-8000-000000000001';
export interface StoredWorkspaceProject {collaboration?:true;recordUrl?:string;id:string;name:string;roots:string[];nativeProjectId:string|null;systemGroup?:'ungrouped'}
export interface WorkspaceProjectState {projectId:string;requestedProjectId?:string;removed:boolean;preservedSessions:number}
export const workspaceProjectOrderSchema=z.object({projectIds:z.array(z.string().uuid()).max(10000).refine(ids=>new Set(ids).size===ids.length,'项目不能重复。'),revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export type WorkspaceProjectOrder=z.infer<typeof workspaceProjectOrderSchema>;
export interface StoredWorkspaceSession {executionDriver?:'codex-server';recordUrl?:string;id:string;projectId:string;title:string;cwd:string;nativeThreadId:string|null}

export const agentSettingsUpdateSchema=z.object({revision:z.number().int().nonnegative(),agent:z.enum(importAgents).optional(),collaboration:z.enum(['execute_reply','execute_wait_reply','no_execute']).optional()}).strict().refine(value=>value.agent!==undefined||value.collaboration!==undefined);
export type NativeRunState='active'|'inactive'|'unknown';
export interface AppWorkspaceSession extends StoredWorkspaceSession {
  /** A source-side archive cannot be undone by changing the workspace flag. */
  sourceArchived?:true;
  /** Additional display locations only. Execution and file access remain with projectId. */
  linkedProjectIds?:string[];
  /** The host keeps the desktop session id private. */
  desktopLinked?:boolean;
  /** Last verified native title. A different workspace title is an explicit alias. */
  antigravityTitle?:string;
  nativeRunState?:NativeRunState;
  pausedTurnId?:string;
  /** Host-observed UW interactions for nativeThreadId, independent of history. */
  pendingInteractionCount?:number;
  agent:WorkspaceAgent; collaboration:CollaborationHandling; archived:boolean; updatedAt:string;
  summary:SessionSummary|null;
}
// File ownership follows the execution binding, never a display title.
export function sessionFileId(session:AppWorkspaceSession):string|undefined {
  if(session.archived)return;
  if(!isSessionAgent(session.agent))return;
  if(sessionAgents[session.agent].transport==='native')return session.executionDriver==='codex-server'?session.id:session.nativeThreadId??undefined;
  if(!session.nativeThreadId)return session.id;
}
export function needsNativeRunState(session:AppWorkspaceSession):boolean {
  return !session.archived&&session.agent==='codex'&&session.executionDriver!=='codex-server'&&!!session.nativeThreadId
    &&session.summary?.stateSource==='persisted'&&session.summary.latestTurn?.status==='inProgress';
}
export interface AppWorkspaceDirectory {
  liveCursor?:string;
  capabilities?:{directoryEvents?:boolean;projectRemoval:boolean;projectRename?:boolean;sessionArchive?:boolean;projectOrdering?:boolean;selectiveImport?:boolean;townImport?:boolean;importAgents?:ImportAgent[];roomCoordinator?:boolean;nativeMini?:boolean};
  importState?:{completed:boolean};
  projectOrderRevision?:string;
   page?:{nextCursor:string|null;totalProjects:number;totalSessions:number};
  projects:StoredWorkspaceProject[]; sessions:AppWorkspaceSession[];
  observedAt:string; sync:{available:boolean;note:string};
}
export interface AppWorkspaceConnection {session:AppWorkspaceSession;connected:boolean;note:string}

export type WorkspaceImportCandidate =
  | {kind:'project';id:string;name:string;roots:string[];imported:boolean}
  | {kind:'session';id:string;projectKey:string|null;title:string;cwd:string;archived:boolean;imported:boolean};
export interface WorkspaceImportCatalog {items:WorkspaceImportCandidate[];total:number;nextCursor:string|null;partial:boolean;note:string}
export interface WorkspaceImportResult {importedProjects:number;importedSessions:number;completed:true}
