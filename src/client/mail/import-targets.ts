import type {AppWorkspaceSession} from '../../shared/agent-workspace';
export interface MailImportTarget {id:string;title:string}
export function mailImportTargets(sessions:AppWorkspaceSession[],server:Array<{id:string;title:string}>=[]):MailImportTarget[]{
 const bound=sessions.filter(s=>!s.archived&&s.agent==='codex'&&s.nativeThreadId).map(s=>({id:s.nativeThreadId!,title:s.title}));
 return [...new Map([...bound,...server.map(s=>({id:s.id,title:s.title+' · Codex Server'}))].map(s=>[s.id,s])).values()];
}
