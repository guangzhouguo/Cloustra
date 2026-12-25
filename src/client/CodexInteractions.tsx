import {uiText} from './language';
import {workspacePendingCounts} from './session-pending-count';
import {useControlView} from './use-codex-control-view';
export {useControlView} from './use-codex-control-view';
import type {ToolWindowCloseState} from './tool-window-state';
import {useCallback,useLayoutEffect} from 'react';
import {useContext} from 'react';
import {CodexQuestionDraftContext,questionDraftsFor} from './codex-question-drafts';
import {computerBasePath} from './computer-scope';
import {useToolWindowEnvironment} from './tool-window-environment';
import {SendProgress} from './SendProgress';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { CodexAutoApprovalView, CodexInteractionDismiss, CodexInteractionDismissResult, CodexInteraction, CodexInteractionAnswer, CodexInteractionResult, CodexInteractionView, CodexQueueAction, CodexQueueActionResult, CodexQueueView, CodexQueueItem } from '../shared/codex-interactions';
import type {CodexDelivery} from '../shared/codex-sync';
import type {SessionItem} from '../shared/types';
import {isNativeDeliverySettled} from './codex-sync';
import { apiPost, ApiResponseError, errorText } from './api';
import { Icon } from './icons';
import { prepareSyncedUserText } from '../shared/synced-user-content';
import { dispatchSyncEvent } from './sync-events';
import {clearLegacyDesktopChecks} from './codex-pending';
import {pendingCodexInteractions,parseAsyncQuestionReply} from '../shared/codex-interactions';
import './codex-interactions.css';

type Answers = Record<string, {choice:string|null;text:string}>;
type Busy = Record<string,string>;
const sessionPath=(threadId:string)=>`/api/apps/codex/sessions/${encodeURIComponent(threadId)}`;

export function validateInteractionView(threadId:string, view:CodexInteractionView):CodexInteractionView {
  if (!view || view.threadId!==threadId || !Array.isArray(view.items) || (view.retainedQuestions!==undefined&&!Array.isArray(view.retainedQuestions)) || (view.questionHistory!==undefined&&!Array.isArray(view.questionHistory)) || [...view.items,...(view.retainedQuestions??[]),...(view.questionHistory??[])].some(item=>!item || item.threadId!==threadId || typeof item.id!=='string' || !['question','approval','unsupported'].includes(item.kind))) throw new Error('选择请求的会话不匹配。');
  if(view.questionHistory?.some(item=>item.kind!=='question'||!item.id.startsWith('async:')||typeof item.sourceItemId!=='string'||!item.sourceItemId||!['unanswered','pending','answered','unavailable','ignored'].includes(item.state??'')))throw new Error('历史问题的来源不匹配。');
  if(view.source!==undefined&&!['live','history'].includes(view.source))throw Error('交互来源不匹配。');
  if(view.source&&[...view.items,...(view.retainedQuestions??[]),...(view.questionHistory??[])].some(item=>item.id.startsWith('async:')!==(view.source==='history')))throw Error('交互来源不匹配。');
  return view;
}
export function interactionCandidates(view:CodexInteractionView|null,resolved:ReadonlySet<string>):CodexInteraction[] {
  // History is authoritative and can carry a new request ID after a partial
  // answer. Reconcile by native source before filtering answered requests.
  return pendingCodexInteractions(view,resolved);
}
export function validateQueueView(threadId:string, view:CodexQueueView):CodexQueueView {
  if (!view || view.threadId!==threadId || !Array.isArray(view.items) || view.items.some(item=>!item || typeof item.id!=='string' || typeof item.revision!=='string')) throw new Error('排队消息的会话不匹配。');
  return view;
}
/** Only the exact native receipt or an acknowledged action can retire a control. */
export function reconcileCodexQueue(view:CodexQueueView|null,receipts:readonly CodexDelivery[],settled:ReadonlySet<string>):CodexQueueView|null {
  if(!view)return view;
  const confirmed=receipts.filter(receipt=>receipt.threadId===view.threadId&&isNativeDeliverySettled(receipt));
  const items=view.items.filter(item=>!settled.has(item.id)&&!(item.owned&&confirmed.some(receipt=>item.clientUserMessageId?receipt.requestId===item.clientUserMessageId:receipt.queueId===item.id)));
  return items.length===view.items.length?view:{...view,items};
}
const noReceipts:readonly CodexDelivery[]=[];
const noHistory:readonly SessionItem[]=[];
export interface CodexControlStatus {autoApproval?:CodexAutoApprovalView;threadId:string;approvals:number;questions:number;unsupported:number;queued:number;total:number;fresh:boolean;error:string}
export function summarizeCodexControls(threadId:string,view:CodexInteractionView|null,queue:CodexQueueView|null,resolved:ReadonlySet<string>,fresh:boolean,error:string):CodexControlStatus {
  if(view)validateInteractionView(threadId,view);
  if(queue)validateQueueView(threadId,queue);
  const items=interactionCandidates(view,resolved);
  const approvals=items.filter(item=>item.kind==='approval').length;
  const questions=items.filter(item=>item.kind==='question').length;
  const unsupported=items.filter(item=>item.kind==='unsupported').length;
  return {...view?.autoApproval?{autoApproval:view.autoApproval}:{},threadId,approvals,questions,unsupported,queued:queue?.items.length??0,total:approvals+questions+unsupported,fresh,error};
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
export function buildCodexQueueAction(view:CodexQueueView, queueId:string, action:'steer'|'delete'):CodexQueueAction {
  const item=view.items.find(item=>item.id===queueId);
  if (!item || (action==='steer' ? !view.canSteer || !item.canSteer : !item.canDelete)) throw new Error('这条消息的状态已改变，请刷新后再操作。');
  return {queueId,action,expectedTurnId:view.activeTurnId,revision:item.revision};
}
export interface CodexQueueDraft {threadId:string;queueId:string;revision:string;expectedTurnId:string|null;text:string;originalText:string;imageCount:number;pending:boolean}
export class CodexQueueDrafts {
  private drafts=new Map<string,Map<string,CodexQueueDraft>>();
  list(threadId:string):CodexQueueDraft[]{return [...(this.drafts.get(threadId)?.values()??[])];}
  begin(view:CodexQueueView,queueId:string,reload=false):void {
    const item=view.items.find(item=>item.id===queueId);
    if(!item?.owned||item.canEdit!==true)throw Error('这条消息暂不能修改。');
    const entries=this.drafts.get(view.threadId)??new Map<string,CodexQueueDraft>();
    if(entries.has(queueId)&&!reload)return;
    entries.set(queueId,{threadId:view.threadId,queueId,revision:item.revision,expectedTurnId:view.activeTurnId,text:item.text,originalText:item.text,imageCount:item.imageCount,pending:false});
    this.drafts.set(view.threadId,entries);
  }
  change(threadId:string,queueId:string,text:string):void {
    const draft=this.drafts.get(threadId)?.get(queueId);if(draft&&!draft.pending)this.drafts.get(threadId)!.set(queueId,{...draft,text});
  }
  pending(threadId:string,queueId:string,pending:boolean):void {
    const draft=this.drafts.get(threadId)?.get(queueId);if(draft)this.drafts.get(threadId)!.set(queueId,{...draft,pending});
  }
  remove(threadId:string,queueId:string):void {this.drafts.get(threadId)?.delete(queueId);}
}
export function buildCodexQueueEdit(view:CodexQueueView,draft:CodexQueueDraft):CodexQueueAction {
  const item=view.items.find(item=>item.id===draft.queueId);
  if(draft.threadId!==view.threadId||!item?.owned||item.canEdit!==true||item.revision!==draft.revision||view.activeTurnId!==draft.expectedTurnId||draft.pending)throw Error('排队消息或当前回合已变化，草稿已保留。');
  if(draft.text.length>50000||(!draft.text.trim()&&!item.imageCount))throw Error('请输入文字，最多 50000 字；原有图片会保留。');
  return {queueId:draft.queueId,action:'edit',revision:draft.revision,expectedTurnId:draft.expectedTurnId,text:draft.text};
}
export async function submitCodexInteraction(threadId:string, answer:CodexInteractionAnswer, post:(path:string,body:unknown)=>Promise<unknown>=(path,body)=>apiPost(path,body,15000)):Promise<CodexInteractionResult> {
  const result=await post(`${sessionPath(threadId)}/interactions/answer`,answer) as CodexInteractionResult;
  if (!result || result.threadId!==threadId || result.requestId!==answer.requestId || !['resolved','pending'].includes(result.status)) throw new Error('选择结果待更新。');
  return result;
}
export async function submitCodexQueueAction(threadId:string, action:CodexQueueAction, post:(path:string,body:unknown)=>Promise<unknown>=(path,body)=>apiPost(path,body,15000)):Promise<CodexQueueActionResult> {
  const result=await post(`${sessionPath(threadId)}/queue/action`,action) as CodexQueueActionResult;
  const allowed=action.action==='edit'?['edited','unknown']:action.action==='delete'?['deleted','unknown']:['steered','started','unknown'];
  if (!result || result.threadId!==threadId || result.queueId!==action.queueId || !allowed.includes(result.status)) throw new Error('队列待更新。');
  return result;
}

export function canIgnoreCodexQuestion(item:CodexInteraction,restore=false):boolean {
  const eligible=restore?item.state==='ignored':item.state==='unanswered'&&!item.responding||item.state==='pending'&&item.deliveryStatus==='delivery_unknown';
  return item.canIgnore===true&&item.kind==='question'&&!item.blocking&&!!item.sourceItemId&&item.id.startsWith('async:')&&eligible;
}
export function buildCodexDismiss(threadId:string,items:readonly CodexInteraction[],restore=false):CodexInteractionDismiss {
  if(!items.length||items.length>100||new Set(items.map(item=>item.id)).size!==items.length||items.some(item=>item.threadId!==threadId||!canIgnoreCodexQuestion(item,restore)))throw Error('问题状态已改变。');
  return {requestIds:items.map(item=>item.id),...(restore?{restore:true}:{})};
}
export async function submitCodexDismiss(threadId:string,body:CodexInteractionDismiss,post:(path:string,body:unknown)=>Promise<unknown>=(path,body)=>apiPost(path,body,15000)):Promise<CodexInteractionDismissResult>{
  const result=await post(`${sessionPath(threadId)}/interactions/dismiss`,body) as CodexInteractionDismissResult;
  const statuses=body.restore?['restored','already-resolved','unavailable']:['ignored','already-resolved','unavailable'];
  if(!result||result.threadId!==threadId||result.nativePanel!=='unsupported'||!Array.isArray(result.items)||result.items.length!==body.requestIds.length||new Set(result.items.map(item=>item?.requestId)).size!==body.requestIds.length||result.items.some(item=>!item||!body.requestIds.includes(item.requestId)||!statuses.includes(item.status)))throw Error('忽略操作结果尚未确认。');
  return result;
}
export function CodexIgnoredQuestions({items,enabled,onRestore}:{items:CodexInteraction[];enabled:boolean;onRestore:(item:CodexInteraction)=>Promise<void>}){
  if(!items.length)return null;
  return <details className="codex-ignored-questions"><summary>{uiText('已忽略 · ')}{items.length}</summary><ul>{items.map(item=><li key={codexQuestionAnchor(item)}><p>{item.questions?.map(question=>question.question).join(' / ')}</p>{item.detail&&['failed','delivery_unknown'].includes(item.deliveryStatus??'')&&<p role="status">{item.detail}</p>}<button type="button" className="button" disabled={!enabled||item.responding||!canIgnoreCodexQuestion(item,true)} onClick={()=>void onRestore(item)}>{uiText('恢复待处理')}</button></li>)}</ul></details>;
}

export function canRetryInteraction(item:CodexInteraction|undefined,fresh:boolean,snapshotGeneration:number,uncertainAfter:number):boolean {
  return fresh && snapshotGeneration>uncertainAfter && item?.responding===false && (!item.state||item.state==='unanswered');
}
export function canRetryQueueAction(item:CodexQueueItem|undefined,fresh:boolean,snapshotGeneration:number,uncertainAfter:number):boolean {
  return fresh && snapshotGeneration>uncertainAfter && !!item && (item.canSteer || item.canDelete || item.canEdit===true);
}
function withoutIds<T>(values:Record<string,T>,ids:string[]):Record<string,T> {
  const next={...values};for (const id of ids) delete next[id];return next;
}

/** Sources refresh independently; a successful live read cannot authorize a
 * historical card whose own read failed or predates the last foreground entry. */
export function useInteractionView(threadId:string,enabled:boolean){
  const live=useControlView(threadId,'interactions',enabled,validateInteractionView,'live');
  const legacy=!!live.view&&live.view.source===undefined;
  const history=useControlView(threadId,'interactions',enabled&&!legacy,validateInteractionView,'history');
  const historical=history.view?.source==='history'?history.view:null;
  const view=useMemo<CodexInteractionView|null>(()=>{
    if(legacy)return live.view;
    if(!live.view&&!historical)return null;
    return {threadId,items:[...(live.view?.items??[]),...(historical?.items??[])],
      retainedQuestions:historical?.retainedQuestions,questionHistory:historical?.questionHistory,observedAt:historical?.observedAt,
      autoApproval:live.view?.autoApproval??historical?.autoApproval,
      warning:[live.view?.warning,historical?.warning].filter(Boolean).join(' ')||undefined};
  },[threadId,legacy,live.view,historical]);
  const reader=(id:string)=>!legacy&&id.startsWith('async:')?history:live;
  const historyFresh=legacy?live.fresh:history.fresh&&!!historical;
  const counts=enabled&&threadId?workspacePendingCounts():undefined;
  useEffect(()=>{
    if(!counts||!view)return;
    const freshLive=live.fresh&&!live.view?.warning;
    const freshHistory=!legacy&&historyFresh&&!historical?.warning;
    const optimistic=(live.optimistic||history.optimistic)&&!!(legacy||live.view&&historical);
    if(!freshLive&&!freshHistory&&!optimistic)return;
    const complete=optimistic||freshLive&&(legacy||freshHistory);
    const observed=complete?view:freshLive?live.view:historical;
    if(observed)counts.observe(threadId,pendingCodexInteractions(observed).length,complete);
  },[counts,threadId,view,live.view,historical,live.fresh,historyFresh,legacy,live.snapshotGeneration,history.snapshotGeneration,live.optimistic,history.optimistic]);
  return {view,error:live.error||(!legacy?history.error:''),notice:live.notice||(!legacy?history.notice:''),
    fresh:live.fresh||historyFresh,historyFresh,
    snapshotGeneration:live.snapshotGeneration+history.snapshotGeneration,
    historySnapshotGeneration:legacy?live.snapshotGeneration:history.snapshotGeneration,
    freshFor:(id:string)=>reader(id).fresh&&(!id.startsWith('async:')||legacy||!!historical),
    snapshotFor:(id:string)=>reader(id).snapshotGeneration,
    latestRequest:(id:string)=>reader(id).latestRequest(),
    refreshFor:(id:string)=>reader(id).refresh(),
    submit:(item:CodexInteraction,send:(clientRequestId?:string)=>Promise<CodexInteractionResult>)=>reader(item.id).submit(item,send),
    dismiss:(items:CodexInteraction[],restore:boolean,send:(clientRequestId?:string)=>Promise<CodexInteractionDismissResult>)=>(legacy?live:history).dismiss(items,restore,send),
    latestHistoryRequest:()=>legacy?live.latestRequest():history.latestRequest(),
    refresh:()=>{live.refresh();if(!legacy)history.refresh();}};
}

// The native async panel has a display deadline, not an answer deadline. Use
// the server observation to avoid relying on the phone's wall clock.
export function questionDisplayDeadline(item:CodexInteraction,observedAt?:string,now=Date.now()):number|undefined {
  if(item.kind!=='question'||item.blocking||item.expiresAt===undefined)return undefined;
  const expires=Date.parse(item.expiresAt??'');
  const observed=Date.parse(observedAt??'');
  return Number.isFinite(expires)?now+Math.max(0,expires-(Number.isFinite(observed)?observed:now)):0;
}
export function questionDisplayVisible(deadline:number|undefined,editing:boolean,pending:boolean,now=Date.now()):boolean {
  return deadline===undefined||editing||pending||now<deadline;
}
export function questionPresentation(deadline:number|undefined,hasDraft:boolean,editing:boolean,pending:boolean,now=Date.now()):'question'|'draft'|'pending'|'hidden' {
  if(questionDisplayVisible(deadline,false,false,now))return 'question';
  if(pending)return 'pending';
  if(hasDraft)return editing?'question':'draft';
  return 'hidden';
}
export function watchQuestionEditor(owner:Pick<Document,'addEventListener'|'removeEventListener'|'hidden'>,contains:(target:EventTarget|null)=>boolean,leave:()=>void):()=>void {
  const outside=(event:Event)=>{if(!contains(event.target))leave();};
  const hide=()=>{if(owner.hidden)leave();};
  owner.addEventListener('pointerdown',outside);
  owner.addEventListener('visibilitychange',hide);
  return()=>{owner.removeEventListener('pointerdown',outside);owner.removeEventListener('visibilitychange',hide);};
}

export function codexQuestionAnchor(item:Pick<CodexInteraction,'threadId'|'turnId'|'sourceItemId'>):string {
  return `codex-question-${encodeURIComponent(JSON.stringify([item.threadId,item.turnId,item.sourceItemId]))}`;
}

export function CodexInteractionCard({item,enabled,status,ignoreEnabled,onAnswer,onIgnore,onRecheck,observedAt,persistent=false}:{item:CodexInteraction;persistent?:boolean;enabled:boolean;status?:string;ignoreEnabled?:boolean;observedAt?:string;onAnswer:(answer:CodexInteractionAnswer)=>Promise<void>;onIgnore?:(item:CodexInteraction)=>Promise<void>;onRecheck?:()=>void}) {
  const {document,window}=useToolWindowEnvironment();
  const memory=useContext(CodexQuestionDraftContext)??questionDraftsFor(document),draftKey=computerBasePath()+':'+codexQuestionAnchor(item)+(item.sourceItemId?'':':'+item.id);
  const [drafts,setDrafts]=useState<Answers>(()=>memory?.get(draftKey)??{});
  useEffect(()=>{if(!memory)return;memory.set(draftKey,drafts);if(memory.size>100)memory.delete(memory.keys().next().value!);},[memory,draftKey,drafts]);
  const [editing,setEditing]=useState(false);
  const card=useRef<HTMLElement|null>(null);
  const resumeFocus=useRef(false);
  const [,tick]=useState(0);
  const candidate=persistent||item.sourceItemId&&item.state?undefined:questionDisplayDeadline(item,observedAt);
  const deadline=useRef(candidate);
  // Polling or rerendering must never restart an untouched question's timer.
  deadline.current=candidate===undefined?undefined:Math.min(deadline.current??candidate,candidate);
  const expires=deadline.current;
  const pending=!!status||!!item.responding;
  let feedbackText=item.responding?'等待结果。':status||'正在提交…';
  if(item.deliveryStatus==='delivery_unknown')feedbackText=item.detail||'提交结果未知；不会自动重发。';
  if(item.deliveryStatus==='failed'&&item.detail)feedbackText=item.detail;
  else if(item.deliveryStatus==='submitting')feedbackText='主机已收到回答，正在送入 Codex。';
  else if(item.deliveryStatus==='queued')feedbackText='主机已收到回答，正在 Codex 队列中等待。';
  const feedback=<><p className="codex-control-note" role="status">{feedbackText}</p>{onRecheck&&pending&&<button className="button" type="button" onClick={onRecheck}>{uiText('刷新状态')}</button>}</>;
  const hasDraft=Object.values(drafts).some(draft=>!!draft.choice||!!draft.text.trim());
  useEffect(()=>{
    if(expires===undefined)return;
    const remaining=expires-Date.now();
    if(remaining<=0)return;
    const timer=setTimeout(()=>tick(value=>value+1),remaining+1);
    return()=>clearTimeout(timer);
  },[expires]);
  useEffect(()=>{
    const leave=()=>setEditing(false);
    const stop=watchQuestionEditor(document,target=>!!card.current?.contains(target as Node|null),leave);
    window.addEventListener('blur',leave);
    return()=>{window.removeEventListener('blur',leave);stop();};
  },[document,window]);
  useEffect(()=>{
    if(editing&&resumeFocus.current){resumeFocus.current=false;card.current?.querySelector<HTMLElement>('fieldset :is(button,input):not(:disabled)')?.focus({preventScroll:true});}
  },[editing]);
  const disabled=!enabled || !!status || !!item.responding || !!item.state&&item.state!=='unanswered';
  const displayed=(id:string)=>{
    const saved=Object.hasOwn(item.answers??{},id)?item.answers![id][0]:undefined;
    if(saved===undefined)return drafts[id];
    const option=item.questions?.find(q=>q.id===id)?.options?.some(option=>option.label===saved);
    return {choice:option?saved:'__other',text:saved};
  };
  const edit=(id:string,patch:Partial<Answers[string]>)=>{
    const previous=Object.hasOwn(drafts,id)?drafts[id]:{choice:null,text:''};
    const next={...drafts,[id]:{...previous,...patch}};
    setEditing(true);
    memory.set(draftKey,next);
    setDrafts(next);
    return next;
  };
  const completeAnswer=(values:Answers)=>{
    try {return buildCodexAnswer(item,values);} catch {return undefined;}
  };
  const pick=(id:string,choice:string)=>{
    if(disabled)return;
    const answer=completeAnswer(edit(id,{choice}));
    if(answer)void onAnswer(answer);
  };
  const unanswered=item.questions?.filter(q=>!Object.hasOwn(item.answers??{},q.id))??[];
  const hasTextInput=unanswered.some(q=>!q.options?.length||q.isOther&&displayed(q.id)?.choice==='__other');
  const textAnswer=hasTextInput?completeAnswer(drafts):undefined;
  const presentation=questionPresentation(expires,hasDraft,editing,pending);
  if(presentation==='hidden')return null;
  if(presentation==='pending')return <div>{feedback}</div>;
  if(presentation==='draft')return <button className="button codex-answer-draft" type="button" onClick={()=>{resumeFocus.current=true;setEditing(true);}}>{uiText('继续填写回答 · 草稿已保留')}</button>;
  return <article id={!persistent&&item.sourceItemId?codexQuestionAnchor(item):undefined} ref={card} className="codex-interaction-card" aria-label={item.title}>
    <header><Icon name={item.kind==='approval'?'warning':'chat'} size={16}/><strong>{item.title}</strong></header>
    {item.detail && item.deliveryStatus!=='failed' && !(item.responding && item.deliveryStatus==='delivery_unknown') && <details className="codex-interaction-detail"><summary>{uiText('查看请求详情')}</summary><pre>{item.detail}</pre></details>}
    {item.kind==='question' && <form onFocusCapture={()=>{if(enabled)setEditing(true);}} onBlurCapture={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setEditing(false);}} onSubmit={event=>{event.preventDefault();if (!disabled && textAnswer) void onAnswer(textAnswer);}}>
      {unanswered.length>1&&<p className="codex-control-note">{uiText('共 ')}{unanswered.length}{uiText(' 题，答齐后一起发送。')}</p>}
      {item.questions?.map(question=><fieldset key={question.id} disabled={disabled||Object.hasOwn(item.answers??{},question.id)}>
        <legend>{question.header && <small>{question.header}</small>}{question.question}</legend>
        {!!question.options?.length && <div className="codex-choice-options">
          {question.options.map((option,index)=><button key={`${index}:${option.label}`} type="button" aria-pressed={displayed(question.id)?.choice===option.label} onClick={()=>pick(question.id,option.label)}>
            <strong>{option.label}</strong><Icon name="check" size={18}/>{option.description && <small>{option.description}</small>}
          </button>)}
          {question.isOther && <button type="button" aria-pressed={displayed(question.id)?.choice==='__other'} onClick={()=>edit(question.id,{choice:'__other'})}><strong>{uiText('其他')}</strong><Icon name="check" size={18}/></button>}
        </div>}
        {(!question.options?.length || question.isOther && displayed(question.id)?.choice==='__other') && <input className="codex-choice-text" type={question.isSecret?'password':'text'} autoComplete="off" aria-label={uiText('回答：{0}', question.question)} placeholder={uiText('填写你的回答…')} value={displayed(question.id)?.text ?? ''} onChange={event=>edit(question.id,{text:event.target.value})} onKeyDown={event=>{
          if(event.key==='Enter'&&(event.nativeEvent.isComposing||event.nativeEvent.keyCode===229))event.preventDefault();
        }}/>}
      </fieldset>)}
      {hasTextInput&&(!item.state||item.state==='unanswered')&&<button className="button codex-interaction-submit" type="submit" disabled={disabled || !textAnswer}>{uiText('发送回答')}</button>}
      {onIgnore&&canIgnoreCodexQuestion(item)&&<button className="button codex-question-ignore" type="button" disabled={!enabled||!(ignoreEnabled??!status)} onClick={()=>void onIgnore(item)}>{uiText('忽略此项')}</button>}
      {item.state==='answered'&&<p className="codex-control-note" role="status">{uiText('已回答')}</p>}
      {item.state==='unavailable'&&<p className="codex-control-note">{uiText('此问题目前不可回答。')}</p>}
    </form>}
    {item.kind==='approval' && <div className="codex-approval-actions">{item.decisions?.map(decision=><button className="button" type="button" key={decision.id} disabled={disabled} onClick={()=>void onAnswer({requestId:item.id,decision:decision.id})}>{decision.label}</button>)}</div>}
    {item.kind==='unsupported' && <p className="codex-control-note">{uiText('此项暂不能在云舱中选择，请在 Codex 中处理。')}</p>}
    {(status || item.responding || item.deliveryStatus==='failed') && feedback}
  </article>;
}

export function CodexQueueEditor({draft,item,enabled,status,activeTurnId,onChange,onCancel,onReload,onSave}:{draft:CodexQueueDraft;item?:CodexQueueItem;enabled:boolean;status?:string;activeTurnId:string|null;onChange:(text:string)=>void;onCancel:()=>void;onReload:()=>void;onSave:()=>void}) {
  const changed=!item||item.revision!==draft.revision||activeTurnId!==draft.expectedTurnId;
  const pending=draft.pending||!!status;
  const canSave=enabled&&!pending&&!changed&&item?.owned&&item.canEdit===true&&draft.text!==draft.originalText&&draft.text.length<=50000&&(!!draft.text.trim()||draft.imageCount>0);
  return <form className="codex-queue-editor" aria-label={uiText('修改消息')} onSubmit={event=>{event.preventDefault();if(canSave)onSave();}}>
    <label>{uiText('修改消息')}<textarea aria-label={uiText('消息内容')} rows={3} maxLength={50000} value={draft.text} readOnly={pending} onChange={event=>onChange(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.nativeEvent.isComposing){event.preventDefault();if(canSave)onSave();}}}/></label>
    {draft.imageCount>0&&<p className="codex-control-note">{uiText('保留原有 ')}{draft.imageCount}{uiText(' 张图片')}</p>}
    {changed&&<p className="codex-control-note" role="status">{uiText('原消息已变化，草稿已保留。')}{item?.canEdit===true&&!pending&&<button className="codex-queue-reload" type="button" onClick={onReload}>{uiText('重新载入原消息')}</button>}</p>}
    {pending&&<SendProgress label={uiText('正在保存修改')}/>}
    <div className="codex-queue-actions"><button type="submit" className="button" disabled={!canSave}>{uiText('保存修改')}</button><button type="button" className="button" disabled={pending} onClick={onCancel}>{uiText('取消修改')}</button></div>
  </form>;
}

interface QueueEditingProps {edits?:CodexQueueDraft[];onBeginEdit?:(queueId:string)=>void;onChangeEdit?:(queueId:string,text:string)=>void;onCancelEdit?:(queueId:string)=>void;onReloadEdit?:(queueId:string)=>void}
export function CodexQueueList({view,enabled,busy,onAction,edits=[],onBeginEdit,onChangeEdit,onCancelEdit,onReloadEdit,hidePreview=false}:{view:CodexQueueView;enabled:boolean;busy:Busy;onAction:(action:CodexQueueAction)=>Promise<void>;hidePreview?:boolean}&QueueEditingProps) {
  const missing=edits.filter(draft=>!view.items.some(item=>item.id===draft.queueId));
  if (!view.items.length&&!missing.length) return null;
  const editor=(draft:CodexQueueDraft,item?:CodexQueueItem)=><CodexQueueEditor draft={draft} item={item} enabled={enabled} status={busy[draft.queueId]} activeTurnId={view.activeTurnId} onChange={text=>onChangeEdit?.(draft.queueId,text)} onCancel={()=>onCancelEdit?.(draft.queueId)} onReload={()=>onReloadEdit?.(draft.queueId)} onSave={()=>void onAction(buildCodexQueueEdit(view,draft))}/>;
  const compact=hidePreview&&!missing.length&&view.items.length===1;
  const content=<ol>{view.items.map(item=>{const draft=edits.find(draft=>draft.queueId===item.id);const prepared=prepareSyncedUserText(item.text);const preview=prepared.text||prepared.document?.label||'';const status=busy[item.id]?'正在确认操作':!enabled?'正在同步队列状态':item.reason;return <li key={item.id}>{draft?editor(draft,item):<>{(busy[item.id]||!enabled)&&<SendProgress label={status && uiText(status)}/>}<div className="codex-queue-preview">{!hidePreview&&preview && <p title={preview}>{preview}</p>}{!hidePreview&&item.imageCount>0 && <small><Icon name="attach" size={12}/>{item.imageCount}{uiText(' 张图片')}</small>}{status&&<small>{uiText(status)}</small>}</div><div className="codex-queue-actions">
      {item.canSteer && view.canSteer && <button type="button" className="button" disabled={!enabled || !!busy[item.id]} onClick={()=>void onAction(buildCodexQueueAction(view,item.id,'steer'))}><Icon name="arrow" size={13}/>{view.activeTurnId?uiText('立即发送'):uiText('执行')}</button>}
      {item.owned&&item.canEdit===true&&onBeginEdit&&<button type="button" className="button" disabled={!enabled||!!busy[item.id]} onClick={()=>onBeginEdit(item.id)}>{uiText('修改')}</button>}
      {item.canDelete && <button type="button" className="button" disabled={!enabled || !!busy[item.id]} onClick={()=>void onAction(buildCodexQueueAction(view,item.id,'delete'))}>{uiText('撤回')}</button>}
    </div></>}</li>;})}{missing.map(draft=><li key={draft.queueId}>{editor(draft)}</li>)}</ol>;
  if(compact)return <div className="codex-queue-list">{content}</div>;
  return <details className="codex-queue-list" open><summary><span>{uiText('消息队列 · ')}{view.items.length}{!!missing.length&&uiText(' · {0} 份草稿', missing.length)}</span><Icon name="chevron" size={12}/></summary>{content}</details>;
}

export function CodexQueuePanel({view,enabled,busy,onAction,notice,error,onRefresh,pendingDeliveries=noReceipts,historyItems=noHistory,...editing}:{view:CodexQueueView|null;enabled:boolean;busy:Busy;onAction:(action:CodexQueueAction)=>Promise<void>;notice:string;error:string;onRefresh:()=>void;pendingDeliveries?:readonly CodexDelivery[];historyItems?:readonly SessionItem[]}&QueueEditingProps) {
  // Unknown delivery is a historical receipt, not active queue work. Keep it
  // in the sending journal instead of pinning an unclosable composer notice.
  const shownInHistory=(requestId:string|undefined)=>!!requestId&&historyItems.some(item=>item.role==='user'&&item.clientRequestId===requestId);
  const activeDeliveries=pendingDeliveries.filter(receipt=>(receipt.status==='submitting'||receipt.status==='queued')&&!shownInHistory(receipt.requestId));
  if(!view?.items.length&&!editing.edits?.length&&!activeDeliveries.length&&!(enabled&&error))return null;
  const hideQueuePreview=view?.items.length===1&&shownInHistory(view.items[0].clientUserMessageId);
  return <section className="codex-queue-panel" aria-label={uiText('消息发送状态')}>
    {view&&<CodexQueueList view={view} enabled={enabled} busy={busy} onAction={onAction} hidePreview={hideQueuePreview} {...editing}/>}
    {activeDeliveries.length>0&&<div className="codex-queue-list"><ol>{activeDeliveries.map(receipt=>{
      const prepared=prepareSyncedUserText(receipt.text),preview=prepared.text||prepared.document?.label||'';
      return <li key={receipt.requestId}><div className="codex-queue-preview">{preview&&<p>{preview}</p>}{!!receipt.attachmentIds?.length&&<small><Icon name="attach" size={12}/>{receipt.attachmentIds.length}{uiText(' 张图片')}</small>}</div></li>;
    })}</ol></div>}
    {enabled&&error&&<details className="send-status-detail"><summary>{uiText('查看状态')}</summary><p>{uiText(error)}</p><button type="button" onClick={onRefresh}>{uiText('刷新')}</button></details>}
  </section>;
}

// Keep a single controller and action lock. The main Session places its queue above the composer.
export function CodexControlsLayout({queueTarget,controlsTarget,queue,children}:{queueTarget?:HTMLElement|null;controlsTarget?:HTMLElement|null;queue:ReactNode;children:ReactNode}) {
  const controls=children&&<section className="codex-controls" aria-label={uiText('Codex 选择')}>{children}</section>;
  return <>{controlsTarget?createPortal(controls,controlsTarget):controls}{queueTarget?createPortal(queue,queueTarget):queue}</>;
}

export function CodexInteractions(props:Parameters<typeof CodexInteractionsSession>[0]){return <CodexInteractionsSession key={props.threadId} {...props}/>;}

function CodexInteractionsSession({threadId,active,ready,onStatusChange,queueTarget,controlsTarget,queueDrafts,deliveries=noReceipts,historyItems=noHistory,onQueueObserved,onQueueAccepted,onDraftStateChange,queueOnly=false,includeQueue=true,monitorQuestions=true}:{threadId:string;active:boolean;ready:boolean;onStatusChange?:(status:CodexControlStatus)=>void;queueTarget?:HTMLElement|null;controlsTarget?:HTMLElement|null;queueDrafts?:CodexQueueDrafts;deliveries?:readonly CodexDelivery[];historyItems?:readonly SessionItem[];onDraftStateChange?:(state:ToolWindowCloseState)=>void;onQueueObserved?:(view:CodexQueueView)=>void;onQueueAccepted?:(view:CodexQueueView,item:CodexQueueItem,result:CodexQueueActionResult)=>void;queueOnly?:boolean;includeQueue?:boolean;monitorQuestions?:boolean}) {
  const interactions=useInteractionView(threadId,active&&ready&&(!queueOnly||monitorQuestions));
  const rawQueue=useControlView(threadId,'queue',active&&ready&&includeQueue,validateQueueView);
  useEffect(()=>{if(includeQueue&&rawQueue.view)onQueueObserved?.(rawQueue.view);},[includeQueue,rawQueue.view,onQueueObserved]);
  const [settledQueue,setSettledQueue]=useState<Set<string>>(()=>new Set());
  const queueView=useMemo(()=>reconcileCodexQueue(rawQueue.view,deliveries,settledQueue),[rawQueue.view,deliveries,settledQueue]);
  const queue={...rawQueue,view:queueView};
  const settledNow=new Set(settledQueue);
  for(const item of rawQueue.view?.items??[])if(!queueView?.items.some(remaining=>remaining.id===item.id))settledNow.add(item.id);
  for(const receipt of deliveries)if(receipt.threadId===threadId&&receipt.queueId&&isNativeDeliverySettled(receipt)){
    const item=rawQueue.view?.items.find(item=>item.id===receipt.queueId);
    if(!item || item.owned&&(!item.clientUserMessageId||item.clientUserMessageId===receipt.requestId))settledNow.add(receipt.queueId);
  }
  const settledRef=useRef(settledNow);settledRef.current=settledNow;
  const editStore=useRef(queueDrafts??new CodexQueueDrafts()).current;
  const [,renderEdits]=useState(0);
  const edits=editStore.list(threadId);
  const discardEdits=useCallback(()=>{for(const draft of editStore.list(threadId))if(!draft.pending)editStore.remove(threadId,draft.queueId);renderEdits(n=>n+1);},[editStore,threadId]);
  const editDirty=edits.length>0,editPending=edits.some(draft=>draft.pending);
  useLayoutEffect(()=>{onDraftStateChange?.({dirty:includeQueue&&editDirty,busy:includeQueue&&editPending,discard:discardEdits});},[onDraftStateChange,includeQueue,editDirty,editPending,discardEdits]);
  const pendingEdits=()=>editStore.list(threadId).filter(draft=>draft.pending);
  const [queueBusy,setQueueBusy]=useState<Busy>(()=>Object.fromEntries(pendingEdits().map(draft=>[draft.queueId,'草稿已保留。'])));
  const [uncertainQueue,setUncertainQueue]=useState<Record<string,number>>(()=>Object.fromEntries(pendingEdits().map(draft=>[draft.queueId,0])));
  const resolved=useMemo(()=>new Set<string>(),[]);
  useEffect(()=>clearLegacyDesktopChecks(threadId),[threadId]);
  const [notice,setNotice]=useState('');
  const [actionError,setActionError]=useState('');
  const [queueNotice,setQueueNotice]=useState('');
  const [queueActionError,setQueueActionError]=useState('');
  const locks=useRef(new Set<string>(pendingEdits().map(draft=>`queue:${draft.queueId}`)));
  const confirmedEdits=useRef(new Set<string>());
  const mounted=useRef(true);
  const items=interactionCandidates(interactions.view,resolved);
  const ignored=controlsTarget?[]:(interactions.view?.questionHistory??[]).filter(item=>item.state==='ignored');
  // The scoped monitor enables uncertain-answer recovery only after a host snapshot.
  // Dismissing it never releases its submission lock or resends the answer.
  const canDismiss=(item:CodexInteraction,restore=false)=>canIgnoreCodexQuestion(item,restore)&&!locks.current.has(`request:${item.id}`);
  const eligible=items.filter(item=>canDismiss(item));
  const summary=useMemo(()=>summarizeCodexControls(threadId,interactions.view,queue.view,resolved,interactions.fresh&&queue.fresh,interactions.error||queue.error),[threadId,interactions.view,interactions.fresh,interactions.error,queue.view,queue.fresh,queue.error,resolved]);
  useEffect(()=>{onStatusChange?.(summary);},[onStatusChange,summary]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>{if (!notice) return;const timer=setTimeout(()=>setNotice(''),5000);return()=>clearTimeout(timer);},[notice]);
  useEffect(()=>{if (!queueNotice) return;const timer=setTimeout(()=>setQueueNotice(''),5000);return()=>clearTimeout(timer);},[queueNotice]);
  useEffect(()=>{
    const ids=Object.entries(uncertainQueue).filter(([id,after])=>canRetryQueueAction(queue.view?.items.find(item=>item.id===id),queue.fresh,queue.snapshotGeneration,after)).map(([id])=>id);
    if (!ids.length) return;
    let editConfirmed=false,needsRetry=false;
    for (const id of ids) {
      locks.current.delete(`queue:${id}`);
      const draft=editStore.list(threadId).find(draft=>draft.queueId===id);
      const item=queue.view?.items.find(item=>item.id===id);
      if(confirmedEdits.current.delete(id))continue;
      if(draft?.pending&&item?.revision!==draft.revision&&item?.text===draft.text){editStore.remove(threadId,id);editConfirmed=true;}
      else {if(draft)editStore.pending(threadId,id,false);needsRetry=true;}
    }
    renderEdits(value=>value+1);
    setQueueBusy(previous=>withoutIds(previous,ids));setUncertainQueue(previous=>withoutIds(previous,ids));
    if(editConfirmed)setQueueNotice('已修改排队消息，原有附件已保留。');
    if(needsRetry)setQueueActionError('');
  },[queue.view,queue.fresh,queue.snapshotGeneration,uncertainQueue,editStore,threadId]);
  useEffect(()=>{
    const confirmed=settledRef.current;
    if([...confirmed].some(id=>!settledQueue.has(id)))setSettledQueue(new Set(confirmed));
    const ids=Object.keys(queueBusy).filter(id=>confirmed.has(id));
    if(!ids.length)return;
    for(const id of ids){locks.current.delete(`queue:${id}`);editStore.pending(threadId,id,false);}
    setQueueBusy(previous=>withoutIds(previous,ids));setUncertainQueue(previous=>withoutIds(previous,ids));setQueueActionError('');
  },[deliveries,rawQueue.view,settledQueue,queueBusy,editStore,threadId]);
  // The host resolves questions against their exact session and request ID.
  // A visible answer can travel while the foreground history refresh is in flight.
  const canRespond=(item:CodexInteraction)=>active&&ready&&item.threadId===threadId&&
    (item.kind==='question'||interactions.freshFor(item.id));
  const answer=async(value:CodexInteractionAnswer)=>{
    const sourceItem=items.find(item=>item.id===value.requestId);
    if(!sourceItem||!canRespond(sourceItem)||locks.current.has(`request:${value.requestId}`))return;
    setActionError('');
    await interactions.submit(sourceItem,clientRequestId=>submitCodexInteraction(threadId,{...value,...clientRequestId?{clientRequestId}:{}}));
  };
  const dismiss=async(selected:CodexInteraction[],restore=false)=>{
    if(!interactions.historyFresh||!selected.length||selected.some(item=>!canDismiss(item,restore)))return;
    // Capture exact displayed IDs now. Later arrivals are never added to a batch.
    const batches:CodexInteractionDismiss[]=[];
    try {for(let start=0;start<selected.length;start+=100)batches.push(buildCodexDismiss(threadId,selected.slice(start,start+100),restore));}
    catch(error){setActionError(errorText(error));return;}
    setActionError('');setNotice('');
    for(const batch of batches)await interactions.dismiss(selected.filter(item=>batch.requestIds.includes(item.id)),restore,clientRequestId=>submitCodexDismiss(threadId,{...batch,...clientRequestId?{clientRequestId}:{}}));
  };
  const act=async(value:CodexQueueAction)=>{
    const key=`queue:${value.queueId}`;
    const sourceView=queue.view,sourceItem=sourceView?.items.find(item=>item.id===value.queueId);
    if (!sourceView || !sourceItem || !queue.fresh || locks.current.has(key) || settledRef.current.has(value.queueId)) return;
    locks.current.add(key);setQueueBusy(previous=>({...previous,[value.queueId]:value.action==='delete'?'正在撤回…':value.action==='edit'?'正在保存修改…':'正在发送到 Codex…'}));setQueueActionError('');setQueueNotice('');
    if(value.action==='edit'){editStore.pending(threadId,value.queueId,true);renderEdits(current=>current+1);}
    let confirmed=false;
    try {
      const result=await submitCodexQueueAction(threadId,value);
      confirmed=result.status!=='unknown';
      if(result.status==='steered'||result.status==='started')onQueueAccepted?.(sourceView,sourceItem,result);
      if(value.action==='edit'&&result.status==='edited')editStore.remove(threadId,value.queueId);
      if (!mounted.current) return;
      if(settledRef.current.has(value.queueId))return;
      if(['steered','started','deleted'].includes(result.status)){settledRef.current.add(value.queueId);setSettledQueue(previous=>new Set(previous).add(value.queueId));}
      if (result.status==='unknown') {setQueueBusy(previous=>({...previous,[value.queueId]:'等待结果。'}));setUncertainQueue(previous=>({...previous,[value.queueId]:queue.latestRequest()}));}
      else {setQueueBusy(previous=>({...previous,[value.queueId]:'正在同步队列…'}));setQueueNotice(result.status==='edited'?'已修改排队消息，原有附件已保留。':result.status==='deleted'?'已撤回排队消息。':'');}
      if(result.status==='edited'){confirmedEdits.current.add(value.queueId);setUncertainQueue(previous=>({...previous,[value.queueId]:queue.latestRequest()}));renderEdits(current=>current+1);}
    } catch (error) {
      if(settledRef.current.has(value.queueId))return;
      const rejected=error instanceof ApiResponseError && error.status>=400 && error.status<500;
      if(value.action==='edit'&&rejected)editStore.pending(threadId,value.queueId,false);
      if (!mounted.current) return;
      if (rejected) {locks.current.delete(key);setQueueBusy(previous=>{const next={...previous};delete next[value.queueId];return next;});setQueueActionError(errorText(error));renderEdits(current=>current+1);}
      else {const after=queue.latestRequest();setQueueBusy(previous=>({...previous,[value.queueId]:'等待结果。'}));setUncertainQueue(previous=>({...previous,[value.queueId]:after}));}
    } finally {if (mounted.current&&(!confirmed||!queue.live())) {queue.refresh();dispatchSyncEvent({type:'session.changed',app:'codex',threadId});}}
  };
  const hasInteractions=!queueOnly&&!!(items.length||ignored.length||notice||actionError||interactions.notice||interactions.view?.warning);
  // Compaction can consume a queue entry before its user item/turn receipt is
  // published. Preserve the durable handoff as read-only content in that gap.
  // It is neither proof of execution nor permission to replay/steer the input.
  const pendingDeliveries=deliveries.filter(receipt=>receipt.threadId===threadId&&!receipt.id.startsWith('cloud:')&&!receipt.turnId
    &&['submitting','queued','delivery_unknown'].includes(receipt.status)&&!(receipt.queueId&&settledNow.has(receipt.queueId))
    &&!queue.view?.items.some(item=>item.clientUserMessageId===receipt.requestId||!item.clientUserMessageId&&item.id===receipt.queueId)
    &&!edits.some(draft=>draft.queueId===receipt.queueId)
    &&!historyItems.some(item=>item.role==='user'&&item.clientRequestId===receipt.requestId));
  const hasQueue=includeQueue&&!!(queue.view?.items.length||edits.length||pendingDeliveries.length||queueActionError);
  if(!hasInteractions&&!hasQueue)return null;
  const edit=(id:string,reload=false)=>{if(queue.view&&queue.fresh&&!locks.current.has(`queue:${id}`)){try{editStore.begin(queue.view,id,reload);renderEdits(current=>current+1);}catch(error){setQueueActionError(errorText(error));}}};
  return <CodexControlsLayout queueTarget={queueTarget} controlsTarget={controlsTarget} queue={hasQueue&&<CodexQueuePanel historyItems={historyItems} view={queue.view??{threadId,activeTurnId:null,canSteer:false,items:[]}} pendingDeliveries={pendingDeliveries} enabled={queue.fresh} busy={queueBusy} onAction={act} notice={queueNotice} error={queueActionError} onRefresh={()=>{queue.refresh();setQueueActionError('');}} edits={edits} onBeginEdit={id=>edit(id)} onReloadEdit={id=>edit(id,true)} onChangeEdit={(id,text)=>{editStore.change(threadId,id,text);renderEdits(current=>current+1);}} onCancelEdit={id=>{if(!locks.current.has(`queue:${id}`)){editStore.remove(threadId,id);renderEdits(current=>current+1);}}}/>}>{hasInteractions&&<>
    {!controlsTarget&&!!eligible.length&&<div className="codex-question-ignore-tools"><button type="button" className="button" disabled={!interactions.historyFresh} onClick={()=>void dismiss(eligible)}>{uiText('当前会话一键忽略')}</button>{eligible.length>100&&<p className="codex-control-note">{uiText('将按每批最多 100 项处理本次显示的 ')}{eligible.length}{uiText(' 项问题。')}</p>}</div>}
    {!controlsTarget&&(eligible.length>0||ignored.length>0)&&<p className="codex-control-note">{uiText('忽略后会在云舱已连接的浏览器间同步，可恢复待处理。')}</p>}
    <CodexIgnoredQuestions items={ignored} enabled={interactions.historyFresh} onRestore={item=>dismiss([item],true)}/>
    {items.map(item=><CodexInteractionCard key={item.sourceItemId?codexQuestionAnchor(item):item.id} item={item} persistent observedAt={interactions.view?.observedAt} enabled={canRespond(item)} ignoreEnabled={interactions.freshFor(item.id)&&canDismiss(item)} onAnswer={answer} onIgnore={item=>dismiss([item])} onRecheck={()=>interactions.refreshFor(item.id)}/>)}
    {interactions.view?.warning&&<p className="codex-control-note" role="status">{uiText(interactions.view.warning)}</p>}
    {notice && <p className="codex-control-note" role="status">{uiText(notice)}</p>}
    {(actionError || interactions.notice) && <div className="codex-control-error" role="status"><span>{actionError || uiText('选择同步暂不可用：{0}', interactions.notice)}</span><button type="button" onClick={()=>{interactions.refresh();setActionError('');}}>{uiText('刷新状态')}</button></div>}
  </>}</CodexControlsLayout>;
}
