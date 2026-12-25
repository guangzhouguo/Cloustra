import type {ManagedSessionAgent} from '../shared/agent-workspace';
import {uiText, useInterfaceLanguage} from './language';
import {sessionFileTarget} from './session-file-target';
import {UwDocumentScope} from './uw-document-client';
import { useContext,memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type {UwPdfPreview} from '../shared/uw';
import type { ActivityStep, ApplicationId, SessionItem } from '../shared/types';
import { Message } from './components';
import { MessageContent } from './message-content';
import {createMessageMath,MessageMathContext} from './message-math-cache';
import { GeneratedArtwork, ImageMessageScope, SyncedImages } from './SyncedImages';
import { Icon, type IconName } from './icons';
import './conversation.css';
import { codexQuestionAnchor } from './CodexInteractions';
import {pendingCodexInteractions,type CodexInteraction} from '../shared/codex-interactions';
import {openUwPending} from './codex-pending';
import { reconcileCodexQuestionHistory, type CodexQuestionHistoryView } from './CodexQuestionHistory';
import {sessionItemKey} from '../shared/session-sync';

export { conversationEntries } from '../shared/conversation';
import { conversationDisplayEntries, activitySummary, activityDisplaySteps, isProcessCommentary, didActivityFail as didFail, type ActivityEntry, type ConversationEntry } from '../shared/conversation';

type DisplayActivity = ActivityEntry & { summary: ReturnType<typeof activitySummary>; generated?:SessionItem[] };
type DisplayEntry = DisplayActivity | (Extract<ConversationEntry,{type:'message'}> & {generated?:SessionItem[]});

// A tool's execution record stays in its chronological disclosure. The artwork
// belongs to the reply for that turn, even if a steer separated them. Keep the
// original item for preview renewal, drag/drop and file actions.
function placeArtwork(entries:DisplayEntry[]){
  const replies=new Map<string,DisplayEntry>();
  const moved=new Set<DisplayEntry>();
  for(let n=entries.length-1;n>=0;n--){
    const entry=entries[n];
    if(entry.type==='message'){
      const item=entry.item;
      if(!item.turnId||item.role!=='assistant'||item.asyncQuestions?.length||item.assistantPhase==='commentary')continue;
      if(item.kind==='imageGeneration'&&item.images?.length&&!item.text.trim()){
        const target=replies.get(item.turnId);
        if(target){(target.generated??=[]).unshift(item);moved.add(entry);}
      }else if(item.text.trim()&&(item.assistantPhase==='final'||!replies.has(item.turnId))){
        replies.set(item.turnId,entry);
      }
    }else{
      const images=entry.items.filter(item=>item.kind==='imageGeneration'&&item.images?.length);
      if(!images.length)continue;
      const turn=entry.items[0].turnId;
      const target=turn&&replies.get(turn)||entry;
      (target.generated??=[]).unshift(...images);
    }
  }
  return moved.size?entries.filter(entry=>!moved.has(entry)):entries;
}
/** Group boundaries can become known only after an older page arrives. Keep a
 * mounted disclosure with its retained native records, never its list ordinal. */
function prepareEntries(previous:ConversationEntry[],items:SessionItem[]) {
  const keys=new Map(previous.flatMap(entry=>entry.type==='activity'?entry.items.map(item=>[sessionItemKey(item),entry.key] as const):[]));
  const used=new Set<string>();
  const timedTurns=new Set<string>();
  return placeArtwork(conversationDisplayEntries(items).map(entry=>{
    if(entry.type!=='activity')return entry;
    const retained=entry.items.map(item=>keys.get(sessionItemKey(item))).find(key=>key&&!used.has(key));
    const key=retained??`activity:record:${sessionItemKey(entry.items[0])}`;used.add(key);
    // Distinct reply segments can still share one turn duration.
    const summary=activitySummary(entry.items);
    const turn=entry.items[0].turnId;
    if(turn && summary.timed){
      if(timedTurns.has(turn))return {...entry,key,summary:{...summary,timed:false,label:'处理过程'}};
      timedTurns.add(turn);
    }
    return {...entry,key,summary};
  }));
}
const recordAnchor=(item:SessionItem,step=0)=>`record:${sessionItemKey(item)}:${step}`;

const actionIcons: Record<ActivityStep['kind'], IconName> = {
  read: 'book', search: 'search', list: 'folder', command: 'terminal', agent: 'spark', edit: 'file', tool: 'activity',
};

const StableMessage=memo(Message);
const ActivityGroup=memo(function ActivityGroup({ entry, live }: { entry: DisplayActivity; live:boolean }) {
  useInterfaceLanguage();
  const threadId=useContext(UwDocumentScope);
  const { label, count, failed, incomplete, running, timed } = entry.summary;
  const [disclosure,setDisclosure]=useState({live,open:false});
  // A status transition resets the default; ordinary polling preserves a manual toggle.
  if(disclosure.live!==live)setDisclosure({live,open:false});
  const progress=live?entry.items.filter(isProcessCommentary):[];
  const records=live?entry.items.filter(item=>!isProcessCommentary(item)):entry.items;
  return <div className="conversation-process" data-conversation-key={entry.key} data-conversation-group>
    {entry.generated&&<GeneratedArtwork items={entry.generated}/>}
    {progress.length>0&&<div className="conversation-progress-live">{progress.map(item=><div className="activity-progress" key={`${item.turnId}:${item.id}`} data-session-item-key={sessionItemKey(item)} data-conversation-key={recordAnchor(item)}><ImageMessageScope.Provider value={item}><MessageContent text={item.text} images={item.images}/></ImageMessageScope.Provider></div>)}</div>}
    {records.length>0&&<details className="conversation-activity" open={disclosure.live===live&&disclosure.open} onToggle={event=>setDisclosure({live,open:event.currentTarget.open})}>
    <summary>{!timed && <Icon name={label.includes('读取') ? 'book' : label.includes('搜索') ? 'search' : 'activity'} size={14}/>}<span>{running&&!live?uiText('处理过程'):uiText(label)}</span><Icon name="chevron" size={10}/>{!timed && <span className="activity-count">{uiText(count===1?'1 项':'{0} 项',count)}</span>}{live && <span className="activity-running">{uiText('进行中')}</span>}</summary>
    {(failed>0||incomplete)&&<p className="activity-detail-note">{failed>0&&<span>{uiText('{0} 项未成功',failed)}</span>}{incomplete&&<span>{uiText('部分内容未展开')}</span>}</p>}
    <ol className="activity-records" data-conversation-scroll>{records.flatMap(item => isProcessCommentary(item)
      ? [<li key={`${item.turnId}:${item.id}`} className="activity-progress" data-session-item-key={sessionItemKey(item)} data-conversation-key={recordAnchor(item)}><ImageMessageScope.Provider value={item}><MessageContent text={item.text} images={item.images}/></ImageMessageScope.Provider></li>]
      : activityDisplaySteps(item).map((step, index) => <li key={`${item.turnId ?? ''}:${item.id}:${index}`} data-session-item-key={sessionItemKey(item)} data-conversation-key={recordAnchor(item,index)} className={didFail(item) || item.readWarning ? 'activity-record-warning' : undefined}>
      <Icon name={actionIcons[step.kind]} size={16}/>
      <div><p>{uiText(step.label)}{step.fileName && <> <span {...sessionFileTarget(threadId,step.filePath?{path:step.filePath}:null)} className="activity-file-name" title={step.filePath}>{step.fileName}</span></>}</p>
        {index === 0 && item.images && item.kind!=='imageGeneration' && <ImageMessageScope.Provider value={item}><SyncedImages images={item.images}/></ImageMessageScope.Provider>}
        {index === 0 && (didFail(item) || item.readWarning) && item.text && !['运行命令','网页搜索','工具调用'].includes(item.text) && <details className="activity-record-detail"><summary>{uiText('查看详情')}</summary><pre>{item.text}</pre></details>}
      </div>
    </li>))}</ol>
  </details>}</div>;
},(before,after)=>before.live===after.live && before.entry.summary.timed===after.entry.summary.timed && before.entry.key===after.entry.key && before.entry.generated?.length===after.entry.generated?.length &&
  before.entry.items.length===after.entry.items.length && before.entry.items.every((item,index)=>item===after.entry.items[index]));

export function CodexQuestionRecord({item}:{item:CodexInteraction}) {
  const nativeAnswerConfirmed=item.state==='answered'&&item.answerSource==='history';
  const status=item.state==='answered'?(nativeAnswerConfirmed?'答案已送达 Codex':'答案已提交'):item.state==='pending'?'回答同步中':item.state==='unavailable'?'问题记录':item.state==='ignored'?'已忽略':'待回答';
  return <article id={codexQuestionAnchor(item)} className="codex-question-record" aria-label={uiText('Codex 问题记录')}>
    <header><Icon name="chat" size={14}/><strong title={nativeAnswerConfirmed?uiText('原生 Codex 的问题卡片需在原生界面收起，无需重新回答。'):undefined}>{uiText(status)}</strong></header>
    {item.questions?.map(question=><div key={question.id}><p>{question.question}</p>{item.answers?.[question.id]&&<p className="codex-question-answer"><Icon name="check" size={16}/><strong>{question.isSecret?uiText('已填写私密回答'):item.answers[question.id].join('、')}</strong></p>}</div>)}
    {(item.state==='unanswered'||item.state==='pending')&&<button type="button" className="button" onClick={()=>openUwPending(item.threadId)}>{item.state==='pending'?uiText('在会话交互中查看进度'):uiText('在会话交互中回答')}</button>}
  </article>;
}

// Let the browser skip offscreen layout and paint without removing selectable
// content, anchors or disclosure state. Never guess a formula's height on load.
function useMeasuredHistory(count:number){
  const list=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!list.current||count<12||typeof ResizeObserver==='undefined'||!CSS.supports('content-visibility','auto'))return;
    const measure=new ResizeObserver(records=>{
      for(const {target,contentRect} of records){
        if(!contentRect.height)continue;
        const row=target as HTMLElement;
        row.style.setProperty('--history-height',contentRect.height+'px');
        row.classList.add('measured-history-message');
        measure.unobserve(row);
      }
    });
    // Keep the live tail and its controls in normal layout.
    for(const row of list.current.querySelectorAll(':scope > [data-conversation-key]:nth-last-child(n+5) > article.message:not(.measured-history-message)'))measure.observe(row);
    return ()=>measure.disconnect();
  },[count]);
  return list;
}

export const SessionConversation=memo(function SessionConversation({ items, application, renderItemAfter, questionHistory, inlinePending=false, filePreviews,assistantName }: { items: SessionItem[]; application: ApplicationId|ManagedSessionAgent; renderItemAfter?: (item:SessionItem)=>ReactNode; questionHistory?:CodexQuestionHistoryView; inlinePending?:boolean; filePreviews?:UwPdfPreview[];assistantName?:string }) {
  useInterfaceLanguage();
  const [display,setDisplay]=useState(()=>({items,entries:prepareEntries([],items)}));
  let entries=display.entries;
  if(display.items!==items){entries=prepareEntries(display.entries,items);setDisplay({items,entries});}
  const previewsByMessage=useMemo(()=>{
    const grouped=new Map<string,UwPdfPreview[]>();
    for(const file of filePreviews??[]){
      const group=grouped.get(file.sourceItemId);
      if(group)group.push(file);else grouped.set(file.sourceItemId,[file]);
    }
    return grouped;
  },[filePreviews]);
  const list=useMeasuredHistory(entries.length);
  const threadId=useContext(UwDocumentScope);
  const math=useMemo(createMessageMath,[threadId,application]);
  const lastActivity=entries.findLastIndex(entry=>entry.type==='activity');
  const questions=application==='codex'?reconcileCodexQuestionHistory(questionHistory?.items??[],items):[];
  const match=(item:SessionItem)=>item.role==='assistant'&&item.asyncQuestions?.length?questions.find(question=>question.sourceItemId===item.id&&question.turnId===item.turnId):undefined;
  // The same rules as the live cards keep queued, ignored and completed answers in history.
  const pending=inlinePending&&questions.length?new Set(pendingCodexInteractions({threadId:questions[0].threadId,items:questions})):null;
  const renderQuestion=(question:typeof questions[number])=>pending?.has(question)?null:<CodexQuestionRecord key={codexQuestionAnchor(question)} item={question}/>;
  const earlier=questions.filter(question=>!pending?.has(question)&&!items.some(item=>match(item)===question));
  return <MessageMathContext.Provider value={math}><div ref={list} className="session-history synced-conversation">{earlier.length>0&&<details className="codex-earlier-questions"><summary>{uiText('更早的问题与回答 · ')}{earlier.length}</summary>{earlier.map(renderQuestion)}</details>}{entries.map((entry,index) => entry.type === 'message'
    ? <div key={entry.key} data-session-item-key={sessionItemKey(entry.item)} data-conversation-key={entry.key}>{match(entry.item)?renderQuestion(match(entry.item)!):<StableMessage message={entry.item} application={application} assistantName={assistantName} filePreviews={entry.item.role==='assistant'?previewsByMessage.get(entry.item.id):undefined} generated={entry.generated}/>}{renderItemAfter?.(entry.item)}</div>
    : <ActivityGroup key={entry.key} entry={entry} live={(!!entry.items[0]?.turnStatus||index===lastActivity)&&entry.summary.running&&!entries.slice(index+1).some(next=>next.type==='message'&&(next.item.assistantPhase==='final'||next.item.turnId&&entry.items[0]?.turnId&&next.item.turnId!==entry.items[0].turnId))}/>)}</div></MessageMathContext.Provider>;
});
