import type {SessionItem,SessionTurn} from './types.js';

export interface SessionReply {id:string;text:string;phase?:'commentary'|'final'}
export interface WorkerBackground {id:string;role:'user'|'assistant';text:string}
export interface WorkerTurn {background?:WorkerBackground[];turn:SessionTurn|null;replies:SessionReply[];repliesReady:boolean}
type SourceMessage=Pick<SessionItem,'id'|'role'|'text'|'turnId'|'assistantPhase'|'readWarning'|'imageSources'>&{kind?:string;displayRestricted?:boolean};

// Older Server records did not store the item kind on generated-image progress cards.
const legacyImageLabels=new Set(['正在生成图片…','图片生成失败。','图片生成额度暂不可用。']);
export function visibleTurnReplies(messages:readonly SourceMessage[],turnId:string|null):SessionReply[]{
 if(!turnId)return [];
 const replies=new Map<string,SessionReply>();
 for(const message of messages){
  if(message.turnId!==turnId||message.role!=='assistant'||!message.id)continue;
  if(message.displayRestricted||message.readWarning==='unreadable'||message.readWarning==='truncated'){
   replies.delete(message.id);continue;
  }
  if(message.kind&&message.kind!=='agentMessage'||!message.text.trim())continue;
  if(!message.kind&&!message.assistantPhase&&(message.imageSources?.length||legacyImageLabels.has(message.text)))continue;
  const phase:string|undefined=message.assistantPhase;
  if(phase!==undefined&&!['commentary','final','final_answer'].includes(phase))continue;
  replies.set(message.id,{id:message.id,text:message.text,...(phase?{phase:phase==='commentary'?'commentary':'final'}:{})});
 }
 return [...replies.values()];
}


export function priorTurnBackground(messages:readonly SourceMessage[],turnId:string|null):WorkerBackground[]{
 if(!turnId)return [];
 const user=messages.findLast(m=>m.turnId===turnId&&m.role==='user'&&(!m.kind||m.kind==='userMessage')&&!m.displayRestricted&&!m.readWarning&&m.text.trim());
 const reply=visibleTurnReplies(messages,turnId).findLast(m=>m.phase!=='commentary');
 const result:WorkerBackground[]=[];
 if(user)result.push({id:user.id,role:'user',text:user.text.slice(0,600)});
 if(reply)result.push({id:reply.id,role:'assistant',text:reply.text.slice(0,600)});
 return result;
}
