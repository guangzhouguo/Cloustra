// Frozen runtime functions from 5fbdf18:src/client/CodexInteractions.tsx.
// Keep the historical validation contract; do not replace with current helpers.
import type {CodexInteraction,CodexInteractionView,CodexInteractionAnswer} from '../../src/shared/codex-interactions';
type Answers=Record<string,{choice:string|null;text:string}>;

export function validateInteractionView(threadId:string, view:CodexInteractionView):CodexInteractionView {
  if (!view || view.threadId!==threadId || !Array.isArray(view.items) || (view.retainedQuestions!==undefined&&!Array.isArray(view.retainedQuestions)) || (view.questionHistory!==undefined&&!Array.isArray(view.questionHistory)) || [...view.items,...(view.retainedQuestions??[]),...(view.questionHistory??[])].some(item=>!item || item.threadId!==threadId || typeof item.id!=='string' || !['question','approval','unsupported'].includes(item.kind))) throw new Error('选择请求的会话不匹配，正在重新核对。');
  if(view.questionHistory?.some(item=>item.kind!=='question'||!item.id.startsWith('async:')||typeof item.sourceItemId!=='string'||!item.sourceItemId||!['unanswered','pending','answered','unavailable'].includes(item.state??'')))throw new Error('历史问题的来源不匹配，正在重新核对。');
  return view;
}
export function interactionCandidates(view:CodexInteractionView|null,resolved:ReadonlySet<string>):CodexInteraction[] {
  // History is authoritative and can carry a new request ID after a partial
  // answer. Reconcile by native source before filtering answered requests.
  return [...new Map([...(view?.items??[]),...(view?.retainedQuestions??[]),...(view?.questionHistory??[])].map(item=>[item.sourceItemId?codexQuestionAnchor(item):item.id,item])).values()]
    .filter(item=>!resolved.has(item.id)&&(!item.state||item.state==='unanswered'||item.state==='pending'));
}
export function buildCodexAnswer(item:CodexInteraction, drafts:Answers):CodexInteractionAnswer {
  if (item.kind!=='question' || !item.questions?.length || item.state&&item.state!=='unanswered') throw new Error('当前请求不能提交回答。');
  const answers:Record<string,string[]>=Object.create(null);
  for (const question of item.questions) {
    if(Object.hasOwn(item.answers??{},question.id))continue;
    const draft=Object.hasOwn(drafts,question.id) ? drafts[question.id] : undefined;
    const hasOptions=!!question.options?.length;
    const choice=hasOptions && question.options?.some(option=>option.label===draft?.choice) ? draft!.choice : null;
    const text=(!hasOptions || question.isOther && draft?.choice==='__other') ? draft?.text.trim() : '';
    const answer=choice || text;
    if (!answer) throw new Error(`请回答「${question.header || question.question}」。`);
    answers[question.id]=[answer];
  }
  if(!Object.keys(answers).length)throw new Error('此问题已回答。');
  return {requestId:item.id,answers};
}
export function codexQuestionAnchor(item:Pick<CodexInteraction,'threadId'|'turnId'|'sourceItemId'>):string {
  return `codex-question-${encodeURIComponent(JSON.stringify([item.threadId,item.turnId,item.sourceItemId]))}`;
}
