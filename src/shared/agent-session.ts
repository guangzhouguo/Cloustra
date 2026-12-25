/** Public execution observations. Raw model reasoning and tool arguments are never projected. */
export interface AgentActivity {
  id:string;threadId:string;turnId:string;kind:'summary'|'message'|'plan'|'tool';
  text:string;at:number;complete:boolean;truncated?:boolean;
  /** Explicitly marked public commentary, not native model reasoning. Absent on older records. */
  summarySource?:'agent-progress';
}
export interface AgentGuidance {
  id:string;commandId:string;text:string;state:'queued'|'dispatching'|'delivered'|'unknown'|'rejected';
  createdAt:number;updatedAt:number;delivery?:'turn-input'|'active-turn';error?:string;
}
export interface AgentSessionTurn {
  id:string;turnId:string|null;status:string;createdAt:number;output:string|null;
  activities:AgentActivity[];guidance:AgentGuidance[];
}
export interface AgentSession {
  id:string;label:string;provider:string;role:string;objective:string;status:string;
  threadId:string|null;turns:AgentSessionTurn[];
  guidance:{mode:'active-turn'|'next-cycle'|'unavailable';commandId?:string;reason?:string};
}
export interface AgentSessions {version:1;taskId:string;sessions:AgentSession[];warnings:string[]}
export interface SessionGuidanceInput {requestId:string;commandId:string;text:string}
