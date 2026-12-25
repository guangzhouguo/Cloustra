import type { CodexInteraction } from '../shared/codex-interactions';
import { parseAsyncQuestionReply } from '../shared/codex-interactions';
import type { SessionItem } from '../shared/types';
import { useControlView, validateInteractionView } from './CodexInteractions';

export interface CodexQuestionHistoryView {
  items:CodexInteraction[];
}

/** Conversation and controls refresh independently. A persisted native reply in
 * the visible history can settle its exact card before the next control read. */
export function reconcileCodexQuestionHistory(history:readonly CodexInteraction[],items:readonly SessionItem[]):CodexInteraction[] {
  const replies=items.flatMap(item=>item.role==='user'?parseAsyncQuestionReply(item.sourceText??item.text)??[]:[]);
  return history.map(item=>{
    if(!item.sourceItemId||!item.turnId||!item.questions?.length||history.filter(other=>other.sourceItemId===item.sourceItemId).length!==1)return item;
    const sources=items.filter(source=>source.role==='assistant'&&source.asyncQuestions?.length&&source.id===item.sourceItemId);
    if(sources.some(source=>source.turnId!==item.turnId))return item;
    const nativeAnswers:Record<string,string[]>=Object.create(null);
    for(const [index,question] of item.questions.entries()){
      if(question.id!==JSON.stringify(['request_user_input_async',item.sourceItemId,index])||sources.some(source=>source.asyncQuestions?.[index]?.title!==question.question))continue;
      const reply=replies.find(reply=>reply.questionItemId===question.id&&reply.question===question.question);
      if(reply)nativeAnswers[question.id]=[reply.answer];
    }
    if(!Object.keys(nativeAnswers).length)return item;
    // A queued selection is not proof that the remaining fields reached Codex.
    const answered=item.questions.every(question=>Object.hasOwn(nativeAnswers,question.id)||item.state!=='pending'&&Object.hasOwn(item.answers??{},question.id));
    const confirmed=item.questions.every(question=>Object.hasOwn(nativeAnswers,question.id)||item.answerSource==='history'&&Object.hasOwn(item.answers??{},question.id));
    return {...item,answers:{...item.answers,...nativeAnswers},...(answered?{state:'answered' as const,responding:false}:{}),...(confirmed?{answerSource:'history' as const}:{})};
  });
}

/** Read-only conversation records. UW owns every submission and its lock. */
export function useCodexQuestionHistory(threadId:string,active:boolean):CodexQuestionHistoryView&{error:string;refresh:()=>void} {
  const controls=useControlView(threadId,'interactions',active,validateInteractionView,'history');
  const history=controls.view?.threadId===threadId?controls.view.questionHistory??[]:[];
  return {items:history,error:controls.notice,refresh:controls.refresh};
}
