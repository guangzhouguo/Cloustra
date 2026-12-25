import type {SessionDetail} from '../shared/types';
import type {CodexDelivery} from '../shared/codex-sync';
import {type CodexDraft,type CodexDrafts,codexDraftNotice} from './codex-sync';
import {agentNotice,uiText} from './language';

type Props={
  detail:SessionDetail;
  draft:Readonly<CodexDraft>;
  returned:ReturnType<CodexDrafts['unsubmitted']>;
  restore:(requestId:string)=>void;
  agent?:string;
  connectionHint?:string;
  latest?:CodexDelivery;
};

// A pending bubble can already carry a receipt. Only suppress feedback
// for that exact request, never for a different send with the same text.
export function SessionDeliveryFeedback({detail,draft,returned,restore,agent,connectionHint,latest}:Props){
  const {state,id}=detail.session;
  const shown=(requestId?:string)=>!!requestId&&detail.items.some(item=>item.role==='user'&&item.clientRequestId===requestId&&
    !item.receiptPending?.historyConfirmed&&['failed','confirming'].includes(item.receiptPending?.state??''));
  const occupied=draft.pending||!!draft.text.trim()||!!draft.images.length||!!draft.files.length;
  const current=!!draft.error&&!draft.pending;
  const generic=['未发送，草稿已保留。','消息未发送，已退回草稿。','待送达'].includes(draft.error);
  const reason=generic?'':agentNotice(agent?draft.error:codexDraftNotice(draft));
  const notice=connectionHint&&(generic||draft.error===agent+' 未连接。')?connectionHint:reason;
  const duplicate=current&&shown(draft.attempt?.requestId);
  const title=draft.awaitingConfirmation?uiText('送达待确认'):draft.returned?uiText('已退回草稿'):uiText('未发送');
  const failed=state==='failed'||state==='permission-required'||state==='model-required'||state==='delivery_unknown';
  const issue=agent&&!current&&!draft.pending&&failed&&latest?.threadId===id&&latest.turnId&&
    (latest.status==='failed'||latest.status==='delivery_unknown')?latest.error:null;
  return <>
    {returned.map(item=><details className="send-status-detail" key={item.requestId}>
      <summary>{item.awaitingConfirmation?uiText('有一条消息送达待确认'):uiText('有一条消息已退回')}</summary>
      <p>{item.text||uiText('带附件的消息')}</p>
      {item.error&&!shown(item.requestId)&&<p>{agentNotice(item.error)}</p>}
      <button type="button" className="button" disabled={occupied} onClick={()=>restore(item.requestId)}>{uiText('恢复到输入框')}</button>
      {occupied&&<p>{uiText('当前草稿保留，输入框空闲后可以恢复。')}</p>}
    </details>)}
    {current&&(!duplicate||draft.returned)&&<div className="session-delivery-feedback" role="status">
      <strong>{title}</strong>
      {!duplicate&&notice&&notice!==title&&<span>{notice}</span>}
    </div>}
    {agent&&!current&&!draft.pending&&(failed||state==='needs_attention')&&<p className="session-delivery-feedback" role="status">{
      issue?agentNotice(issue):state==='delivery_unknown'?uiText('未确认发送结果，请刷新会话后核对。'):
      state==='model-required'?uiText('此模型需要在 {0} 桌面版中验证。',agent):
      state==='failed'?uiText('{0} 未能完成任务，请重试。',agent):uiText('{0} 正在等待确认。',agent)
    }</p>}
  </>;
}
