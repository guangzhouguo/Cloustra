import {createHash} from 'node:crypto';
import type {AgentSession} from '../../shared/agent-session.js';

/** Review receives original user guidance, never the observation transcript.
 * Keep whole messages within a bounded context; omitted evidence cannot pass review. */
export function sessionGuidanceEvidence(sessions:AgentSession[]){
 const all=sessions.flatMap(session=>session.turns.flatMap(turn=>turn.guidance.filter(g=>g.commandId===turn.id).map(g=>({
  ref:'guidance:'+g.id,requestId:g.id,commandId:g.commandId,threadId:session.threadId,turnId:turn.turnId,role:session.role,
  text:g.text,textSha256:createHash('sha256').update(g.text).digest('hex'),state:g.state,delivery:g.delivery??null,
  createdAt:g.createdAt,updatedAt:g.updatedAt,
 })))).sort((a,b)=>a.createdAt-b.createdAt||a.requestId.localeCompare(b.requestId));
 const entries:typeof all=[];let size=0;
 for(const entry of all){const bytes=JSON.stringify(entry).length;if(size+bytes>16000)break;entries.push(entry);size+=bytes;}
 return {version:1 as const,entries,total:all.length,omitted:all.length-entries.length,complete:entries.length===all.length};
}
