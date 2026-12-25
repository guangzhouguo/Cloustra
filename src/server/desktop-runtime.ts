import type {SessionDetail} from '../shared/types.js';
import type {AgentConnection,ZCodeTurnSettings} from '../shared/agent-connection.js';
import type {SessionGuide} from './session-context.js';

export type DesktopCandidate={id:string;fingerprint:string};
export type DesktopHistory=Pick<SessionDetail,'items'|'totalItems'|'coverage'|'coverageNote'|'desktopIndex'|'historyRequestIds'|'zcodeModel'|'latestTurn'> & {
  /** An original title only when verified with the same history and binding. */
  antigravityTitle?:string;
  /** Current host activity only. The workspace supplies the public session ID. */
  desktopActivity?:{phase:'working'|'executing';observedAt:string};
};
export interface TurnOptions {steerTarget?:string;rememberCandidate?:(candidate:DesktopCandidate)=>void;zcodeSettings?:ZCodeTurnSettings;guide?:SessionGuide;workspaceId?:string;requestId?:string;images?:string[];model?:string;reasoningLevel?:string;title?:string;linked?:boolean;recoverable?:boolean}
export interface DesktopRuntime {
  steerTarget?(id:string,cwd:string):string|undefined;
  canCreateIn?(cwd:string):boolean;
  creationWorkspace?(projectId:string):{id:string;cwd:string}|undefined;
  creationModels?():Promise<AgentConnection['models']>;
  connection?(refresh?:boolean):Promise<AgentConnection>;
  desktop?:boolean;
  /** Native history can confirm a turn boundary independently of a send receipt. */
  readsTurnState?:boolean;
  recover?(id:string,cwd:string,requestId:string,candidate?:DesktopCandidate):string|undefined;
  observe?(id:string,cwd:string,changed:(state:string,updated?:'history')=>void,signal?:AbortSignal):void;
  rename?(id:string,cwd:string,title:string,check:()=>void,workspaceId?:string):Promise<void>;
  open?(id:string,cwd:string):Promise<void>;
  ownsTurn?(id:string,cwd:string):boolean;
  stop?(id:string,cwd:string):Promise<void>;
  available():boolean;
  // Without a binding this checks creation only. A resumed desktop session
  // must be verified against its native ID and exact workspace directory.
  writable?(id?:string,cwd?:string,workspaceId?:string):boolean;
  imports?():Array<{id:string;title:string;cwd:string}>;
  list(cwd:string):Array<{id:string;title:string}>;
  history(id:string,cwd:string,limit:number,workspaceId?:string):DesktopHistory;
  create(id:string,cwd:string):Promise<void>;
  send(id:string,cwd:string,text:string,check:()=>void,options?:TurnOptions):Promise<{sessionId?:string;turnId?:string;pollProgress?:boolean;finished:Promise<boolean>;failure?:()=>string}|void>;
}

// Only while a session is being watched. A disk revision invalidates that room's snapshot,
// never a delivery receipt, a writable connection, or the desktop task state.
export function watchHistory(signal:AbortSignal|undefined,revision:()=>string|null,notify:(state:string,updated?:'history')=>void){
 if(!signal||signal.aborted)return;
 let last=revision();
 const timer=setInterval(()=>{
  if(signal.aborted)return;
  const next=revision();
  if(last!==next){last=next;notify('unknown','history');}
 },2500);
 timer.unref();
 signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
}
