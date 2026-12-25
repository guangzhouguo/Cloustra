import {uiText} from './language';
import {Icon} from './icons';
import {openUwPending} from './codex-pending';
import {useSessionPendingCount} from './session-pending-count';
import './session-interactions.css';

/** Uses the same observed count and owner as the original interaction panel. */
export function SessionInteractionsButton({threadId,count,onOpen}:{threadId:string;count?:number;onOpen?:(anchor:HTMLButtonElement)=>void}){
  const observed=useSessionPendingCount(threadId,count);
  const pending=typeof observed==='number'&&Number.isSafeInteger(observed)&&observed>0?observed:0;
  const label=pending?uiText('会话交互 · {0} 项待处理',pending):uiText('会话交互');
  return <button type="button" className={`session-interactions-entry${pending?' has-pending':''}`} aria-label={label} title={label} aria-haspopup="dialog" onClick={event=>onOpen?onOpen(event.currentTarget):openUwPending(threadId,event.currentTarget)}>
    <Icon name="chat" size={18}/><span className="session-interactions-label">{uiText('会话交互')}</span>
    {pending>0&&<span className="session-interactions-count" aria-hidden="true">{pending>99?'99+':pending}</span>}
  </button>;
}
