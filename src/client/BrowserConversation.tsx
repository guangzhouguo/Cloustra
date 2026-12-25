import {uiText} from './language';
import type {ReactNode} from 'react';
import type {BrowserActivity,BrowserJob,BrowserMessage} from '../shared/browser';
import {Icon} from './icons';

export function BrowserActivityLog({activity=[]}:{activity?:BrowserActivity[]}){
  if(!activity.length)return null;
  return <details className="browser-activity"><summary><Icon name="search" size={13}/>{activity.filter(a=>a.kind==='search'||a.kind==='read').length}{uiText(' 次检索与阅读')}<span>{uiText('查看过程')}</span></summary><ol>{activity.map(item=><li key={item.id} className={item.kind}><span>{item.kind==='plan'?uiText('计划'):item.kind==='search'?uiText('搜索'):item.kind==='read'?uiText('阅读'):uiText('反馈')}</span>{item.text}</li>)}</ol></details>;
}
export function BrowserConversation({job,renderAnswer,renderPending}:{job:BrowserJob;renderAnswer:(message:BrowserMessage,current:boolean)=>ReactNode;renderPending:()=>ReactNode}){
  const messages=job.messages??[];
  const lastAssistant=messages.findLast(m=>m.role==='assistant');
  const answered=lastAssistant?.turnId===job.currentTurnId;
  return <div className="browser-conversation" aria-label={uiText('网页研究对话')}>{messages.map(message=>message.role==='user'?<article key={message.id} className="browser-user-message"><span className="sr-only">{uiText('你：')}</span><p>{message.text}</p></article>:<article key={message.id} className="browser-assistant-message"><div className="browser-agent-label"><Icon name="spark" size={14}/>{uiText('网页助手')}</div><BrowserActivityLog activity={message.activity}/>{renderAnswer(message,answered&&message.id===lastAssistant?.id)}</article>)}{(!answered||job.verification||['queued','running'].includes(job.status))&&<article className="browser-assistant-message"><div className="browser-agent-label"><Icon name="spark" size={14}/>{uiText('网页助手')}</div><BrowserActivityLog activity={job.activity}/>{renderPending()}</article>}</div>;
}
