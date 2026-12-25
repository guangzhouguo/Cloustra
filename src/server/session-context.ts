import type {SessionAgent} from '../shared/agent-workspace.js';
import {guideInstructions,sessionGuideText,sessionTopics} from '../shared/product-guide.js';

// Every registered provider must explicitly declare how a session can receive
// public reference material. This is not a permission or a writable connection.
export const guideDelivery={
  codex:'thread-tools',
  zcode:'isolated-instructions',
  antigravity:'no-instructions',
} as const satisfies Record<SessionAgent,'thread-tools'|'isolated-instructions'|'no-instructions'>;

/** Host-only envelope. A provider keeps its own history. Never serialize the
 * envelope into the user's text, a delivery receipt or a provider config. */
export function sessionTurn(agent:SessionAgent,sessionId:string,requestId:string|undefined,text:string,images?:string[]){
  return {
    agent,sessionId,requestId,
    input:{text,images},
    guide:{
      delivery:guideDelivery[agent],instructions:guideInstructions,
      // Resolve lazily: the native queue uses the standalone lookup tool.
      get topics(){return sessionTopics(text);},
    },
  };
}
export type SessionGuide=ReturnType<typeof sessionTurn>['guide'];

// Only curated definitions leave this function. Neither the query nor an
// inferred file, permission, session ID or local path is included.
export function sessionReference(guide:SessionGuide){
  return sessionGuideText(guide.topics,guide.instructions);
}

export function codexTurnInput({input:{text,images}}:ReturnType<typeof sessionTurn>,wordPrompt?:string){
  return [...(text.trim()?[{type:'text' as const,text:wordPrompt??text,text_elements:[] as []}]:[]),
    ...(images??[]).map(path=>({type:'localImage' as const,path}))];
}
