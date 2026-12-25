import {uiText, useInterfaceLanguage} from './language';
import {sessionFileTarget} from './session-file-target';
import {useContext} from 'react';
import {UwDocumentScope} from './uw-document-client';
import type {UwPdfPreview} from '../shared/uw';
import {FileReferenceLink} from './FileReferenceLink';
import {RemoteDownload} from './RemoteDownload';
import {CachedImage} from './CachedImage';
import type { ApplicationId, Attachment, ChatMessage, ModelId, SessionItem, SystemSnapshot, TaskRecord } from '../shared/types';
import { ApplicationMark, ButlerMark, Icon } from './icons';
import {isManagedSessionAgent,sessionAgents,type ManagedSessionAgent} from '../shared/agent-workspace';
import { bytes, dateTime, duration, isActive, modelName, taskNames, taskTone } from './formatting';
import { MessageContent } from './message-content';
import { prepareSyncedUserText, type PreparedSyncedUserText } from './synced-user-content';
import { GeneratedArtwork, ImageMessageScope, SyncedImages } from './SyncedImages';

export function ErrorNotice({ children }: { children: React.ReactNode }) {
  return <div className="inline-error" role="alert"><Icon name="warning" size={14}/><span>{children}</span></div>;
}

export function ModelSelect({ model, disabled, onChange, options }: { model: ModelId; disabled?: boolean; onChange: (model: ModelId) => void;options?:import('../shared/model-service').ModelChoice[] }) {
  const choices=options??[{id:'deepseek-v4-flash',label:'DeepSeek V4 Flash'},{id:'deepseek-v4-pro',label:'DeepSeek V4 Pro'}];
  return <select className="model-select" aria-label={uiText('选择云舱模型')} value={model} disabled={disabled} onChange={event => onChange(event.target.value as ModelId)}>{choices.map(choice=><option key={choice.id} value={choice.id}>{choice.label}</option>)}</select>;
}

function AttachmentLink({ attachment }: { attachment: Attachment }) {
  const threadId=useContext(UwDocumentScope);
  return <RemoteDownload {...sessionFileTarget(threadId,{url:attachment.url})} path={attachment.url} className="attachment-link" open>{attachment.mimeType.startsWith('image/') ? <CachedImage src={attachment.url} alt="" loading="lazy"/> : <Icon name="file" size={13}/>}<span>{attachment.name}<br/><small>{bytes(attachment.size)}</small></span></RemoteDownload>;
}

const recordLabels = new Map([
  ['mcpToolCall', '工具调用'], ['dynamicToolCall', '工具调用'],
  ['commandExecution', '命令执行'], ['fileChange', '文件修改'], ['webSearch', '网页检索'],
  ['subAgentActivity', '子助手活动'], ['collabAgentToolCall', '助手协作'],
  ['contextCompaction', '上下文整理'], ['functionCallOutput', '工具返回'],
  ['imageGeneration', '图片生成'], ['imageView', '图片查看'], ['sleep', '等待'],
]);

function UserMessageContent({ message, application }: { message: ChatMessage | SessionItem; application?:ApplicationId|ManagedSessionAgent }) {
  const threadId=useContext(UwDocumentScope);
  const sourceText = 'kind' in message ? message.sourceText ?? message.text : message.text;
  const prepared: PreparedSyncedUserText = 'kind' in message ? prepareSyncedUserText(sourceText, message.readWarning === 'attachment',true) : { text: message.text, cleaned: false, hasAttachments: false };
  const document=prepared.document;
  const preview=threadId&&document?.previewPath
    ? <FileReferenceLink source={{path:document.previewPath}} location={document.path?{path:document.path}:undefined}>{document.label}</FileReferenceLink>
    : null;
  const images = 'kind' in message ? message.images : undefined;
  // The host tags confirmed Antigravity steps with the journal request ID.
  // Only those exact uploads may outlive the optimistic receipt in history.
  const uploaded = 'kind' in message && (!!message.receiptPending ||
    application==='antigravity' && !!message.clientRequestId && !!images?.every(image=>image.url==='/api/attachments/'+image.id));
  const hasImages = Boolean(images?.length);
  const imageCount = 'kind' in message ? message.receiptPending?.imageCount : 0;
  const otherAttachments = 'kind' in message && message.hasUnshownAttachments;
  const attachmentNotice = (otherAttachments || (prepared.hasAttachments && !hasImages && !prepared.document)) && <div className="synced-message-note"><Icon name="file" size={12}/>{hasImages ? uiText('其他附件') : uiText('含附件')}{uiText(' · 请在原应用查看')}</div>;
  return <>
    {images && !prepared.document && <SyncedImages images={images} uploaded={uploaded}/>}
    {prepared.questionReplies ? <dl className="synced-question-replies" aria-label={uiText('我的回答')}>
      {prepared.questionReplies.map(({question,answer},index)=><div key={index}>
        <dt><MessageContent text={question}/></dt>
        <dd>{answer.trim() && <Icon name="check" size={17}/>}<MessageContent text={answer}/></dd>
      </div>)}
    </dl> : (prepared.text || (!hasImages && !prepared.document)) && <MessageContent text={prepared.text || (imageCount ? uiText(imageCount===1?'1 张图片':'{0} 张图片',imageCount) : prepared.hasAttachments ? uiText('查看附件') : uiText('此消息没有可读取的文本。'))}/>}
    {preview&&<div className="attachment-links">{preview}</div>}
    {prepared.files?.length ? <div className="attachment-links" aria-label={uiText('含附件')}>{prepared.files.map((file,index)=><FileReferenceLink key={file.path+index} source={{path:file.path}}>{file.name}</FileReferenceLink>)}</div> : null}
    {!prepared.document && (otherAttachments || !prepared.files?.length) && attachmentNotice}
    {prepared.cleaned && <details className={`synced-message-source${prepared.document ? ' synced-document-source' : ''}`}><summary {...sessionFileTarget(threadId,!preview&&document?.path?{path:document.path}:null)}>{!preview&&document ? <><Icon name="file" size={12}/>{document.label}</> : uiText('原始消息')}</summary>{prepared.document && <>{images && <SyncedImages images={images} uploaded={uploaded}/ >}{attachmentNotice}</>}<pre>{sourceText}</pre></details>}
  </>;
}

function MessageReceipt({message}:{message:SessionItem}) {
  const pending=message.receiptPending;if(!pending||pending.historyConfirmed)return null;
  if(pending.state==='failed')return <details className="send-status-detail" open><summary>{uiText('未发送')}</summary><p>{pending.error||uiText('消息未发送。')}</p></details>;
  if(pending.state==='confirming')return <p className="codex-message-receipt" role="status">{uiText('送达待确认')}</p>;
  return null;
}

export function Message({ message, application, filePreviews,assistantName,generated }: { generated?:SessionItem[];message: ChatMessage | SessionItem; application?: ApplicationId|ManagedSessionAgent; filePreviews?:UwPdfPreview[];assistantName?:string }) {
  useInterfaceLanguage();
  const fullText='recordUrl' in message&&message.recordUrl?<p>{uiText('此处显示部分已保存记录。')}<RemoteDownload path={message.recordUrl} download>{uiText('下载完整会话记录')}</RemoteDownload></p>:'textTruncated' in message&&message.textTruncated&&message.textUrl?<p>{uiText('此处显示部分内容。')}<RemoteDownload path={message.textUrl} download>{uiText('下载完整消息')}</RemoteDownload></p>:null;
  const time = 'createdAt' in message ? message.createdAt : message.timestamp;
  if (message.role === 'tool' || message.role === 'system') {
    const label = ('kind' in message ? recordLabels.get(message.kind) : undefined) ?? (message.role === 'tool' ? '工具记录' : '系统记录');
    return <details className="tool-message"><summary><Icon name="chevron" size={12}/><Icon name={message.role === 'tool' ? 'activity' : 'file'} size={13}/>{uiText(label)}</summary><pre>{message.text || uiText('此记录没有文本内容。')}</pre>{fullText}</details>;
  }
  const content=<>{message.role === 'assistant' ? <MessageContent filePreviews={filePreviews} text={message.text || ('kind' in message && message.images?.length ? '' : uiText('此消息没有可读取的文本。'))} images={'kind' in message ? message.images : undefined}/> : <UserMessageContent message={message} application={application}/>}{fullText}{'kind' in message&&<MessageReceipt message={message}/>}{'attachments' in message && message.attachments && message.attachments.length > 0 && <div className="attachment-links">{message.attachments.map(attachment => <AttachmentLink key={attachment.id} attachment={attachment}/>)}</div>}</>;
  const body='kind' in message&&message.images?.length?<ImageMessageScope.Provider value={message}>{content}</ImageMessageScope.Provider>:content;
  return <article className={`message ${message.role}${message.role==='user'?' has-message-bubble':''}`}>{message.role==='assistant'
    ? !application?<ButlerMark small/>:application!=='codex'&&!isManagedSessionAgent(application)&&<ApplicationMark app={application} small/>
    : <span className="user-avatar" aria-hidden="true">{uiText('我')}</span>}<div className="message-content"><div className="message-heading"><span>{message.role === 'assistant' ? (assistantName??(application ? isManagedSessionAgent(application)?sessionAgents[application].name:({ butler: uiText('云舱'), chatgpt: 'ChatGPT', codex: 'Codex', paint:'PS' }[application]) : 'createdAt' in message ? uiText('云舱') : uiText('助手'))) : uiText('你')}</span>{time && <time dateTime={time}>{dateTime(time)}</time>}</div>{message.role==='user'?<div className="message-bubble">{body}</div>:body}{generated&&<GeneratedArtwork items={generated}/>}</div></article>;
}

export function ComputerSummary({ system }: { system: SystemSnapshot }) {
  const usedMemory = Math.max(0, system.totalMemory - system.freeMemory);
  const fraction = system.totalMemory > 0 ? Math.max(0, Math.min(100, usedMemory / system.totalMemory * 100)) : 0;
  return <><div className="machine-card-head"><Icon name="computer" size={25}/><div><strong>{system.hostname}</strong><small>{system.platform} · {system.architecture}</small></div></div><div className="metric-list"><div className="metric"><span>{uiText('运行时间')}</span><span>{duration(system.uptimeSeconds)}</span></div><div className="metric"><span>{uiText('处理器')}</span><span>{system.cpuCount}{uiText(' 个逻辑核心')}</span></div><div className="metric"><span>{uiText('系统负载 · 1 分钟')}</span><span>{system.loadAverage[0]?.toFixed(2) ?? uiText('未提供')}</span></div><div><div className="metric"><span>{uiText('内存 · 非空闲 / 总量')}</span><span>{bytes(usedMemory)} / {bytes(system.totalMemory)}</span></div><div className="memory-track" role="img" aria-label={uiText('系统非空闲内存 {0}，总量 {1}', bytes(usedMemory), bytes(system.totalMemory))}><span style={{ width: `${fraction}%` }}/></div></div></div><p className="metric-detail">{uiText('含系统缓存，不代表内存压力。')}<br/>{uiText('采集于 ')}{dateTime(system.observedAt)}</p></>;
}

export function TaskCard({ task, stopping, onStop }: { task: TaskRecord; stopping: boolean; onStop: (id: string) => void }) {
  return <article className="task-card"><div className="task-card-top"><span className={`pill ${taskTone(task)}`}>{uiText(taskNames[task.status])}</span>{isActive(task) && <button className="button danger" disabled={stopping} onClick={() => onStop(task.id)}><Icon name="stop" size={12}/>{stopping ? uiText('正在停止…') : uiText('停止任务')}</button>}</div><p className="task-title">{task.title}</p><div className="task-meta"><span>{modelName(task.model)}</span><span>{uiText('创建 ')}{dateTime(task.createdAt)}</span><span>{uiText('更新 ')}{dateTime(task.updatedAt)}</span></div>{task.error && <p className="task-error">{uiText(task.error)}</p>}</article>;
}
