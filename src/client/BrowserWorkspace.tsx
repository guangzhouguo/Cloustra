import {uiText} from './language';
import {BackButton} from './BackButton';
import {modelIdSchema} from '../shared/model-service';
import {readPaged} from './paged-read';
import {mergeBrowserDisplay,prependBrowserDisplay} from './browser-display-pages';
import {RemoteDownload} from './RemoteDownload';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserCard, BrowserElement, BrowserJob, BrowserJobsView, BrowserRespond, BrowserSearchRound, BrowserStart, BrowserMessageInput } from '../shared/browser';
import type { ModelId } from '../shared/types';
import { apiGet as rawApiGet, apiPost as rawApiPost, errorText, ApiResponseError } from './api';
import { computerBasePath } from './computer-scope';
import { bytes, dateTime, modelName } from './formatting';
import { Icon } from './icons';
import { createSyncScheduler, reuseSyncValue } from './session-sync';
import { BrowserVerification, validBrowserVerification } from './BrowserVerification';
import './browser.css';
import {BrowserConversation} from './BrowserConversation';
import {useComposerAutosize} from './useComposerAutosize';
import {shouldSendOnEnter} from './mobile';
import {ChatGptBrowserConnection} from './ChatGptBrowserConnection';
import {BrowserPluginPanel} from './browser-plugin/BrowserPluginPanel';
import {ChromeBrowser} from './chrome-browser/ChromeBrowser';

const pagedBrowserPath=(path:string)=>/^\/api\/browser\/(?:jobs(?:\/[^/]+(?:\/(?:messages|respond|refresh|stop|verification\/continue))?)?|history)(?:\?|$)/.test(path)?path+(path.includes('?')?'&':'?')+'pages=true':path;
const apiGet:typeof rawApiGet=(path,...args)=>pagedBrowserPath(path)===path?rawApiGet(path,...args):readPaged(path,url=>rawApiGet(url,...args));
const apiPost:typeof rawApiPost=(path,...args)=>rawApiPost(pagedBrowserPath(path),...args);
const jobsPath = '/api/browser/jobs';
const jobPath = (id:string) => `${jobsPath}/${encodeURIComponent(id)}`;
const statuses = {queued:'排队中',running:'正在处理',waiting:'等待你的选择',completed:'已完成',failed:'未完成',cancelled:'已停止'};
const working = (job:BrowserJob) => job.status === 'queued' || job.status === 'running';
const canRespond = (job:BrowserJob) => !job.verification && (job.status === 'waiting' || job.status === 'completed');
type Post = (path:string, body:unknown) => Promise<unknown>;
type Read = (path:string, signal?:AbortSignal) => Promise<unknown>;
type CardResponse = Omit<BrowserRespond,'requestId'>;
type FormCard = Extract<BrowserCard,{kind:'form'}>;
const nonempty = (value:unknown):value is string => typeof value === 'string' && value.length > 0;
const strings = (value:unknown):value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
function invalid():never { throw Error('网页任务记录不完整或不匹配，请重新核对。'); }

export function safeBrowserUrl(value:string):string|null {
  if (!/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f]/u.test(value)) return null;
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}

function validField(field:BrowserElement):boolean {
  return !!field && nonempty(field.id) && typeof field.label === 'string' && ['input','select'].includes(field.kind)
    && (field.inputType === undefined || typeof field.inputType === 'string')
    && (field.group === undefined || nonempty(field.group))
    && (field.required === undefined || typeof field.required === 'boolean')
    && (field.kind !== 'select' || Array.isArray(field.options) && field.options.every(option => typeof option.value === 'string' && typeof option.label === 'string'));
}
function validSearch(search:BrowserSearchRound):boolean {
  const provider=(value:unknown)=>value==='google'||value==='bing';
  return !!search && typeof search.query==='string' && typeof search.createdAt==='string'
    && Array.isArray(search.attempts) && search.attempts.length<=2
    && search.attempts.every(attempt=>!!attempt && provider(attempt.provider) && ['read','unavailable','verification'].includes(attempt.status) && typeof attempt.message==='string' && (attempt.sourceId===undefined||nonempty(attempt.sourceId)))
    && new Set(search.attempts.map(attempt=>attempt.provider)).size===search.attempts.length
    && Array.isArray(search.results) && search.results.length<=20
    && search.results.every(result=>!!result && typeof result.title==='string' && typeof result.url==='string' && Array.isArray(result.providers) && result.providers.length>0 && result.providers.every(provider));
}
function validCard(card:BrowserCard):boolean {
  if (!card || !nonempty(card.id) || typeof card.title !== 'string') return false;
  switch (card.kind) {
    case 'facts': return strings(card.items);
    case 'table': return strings(card.columns) && Array.isArray(card.rows) && card.rows.every(strings);
    case 'choice': return Array.isArray(card.options) && card.options.every(option => nonempty(option.id) && typeof option.label === 'string' && typeof option.prompt === 'string') && new Set(card.options.map(option => option.id)).size === card.options.length;
    case 'form': return typeof card.description === 'string' && nonempty(card.snapshotId) && Array.isArray(card.fields) && card.fields.every(validField) && new Set(card.fields.map(field => field.id)).size === card.fields.length && (card.submitId === undefined || nonempty(card.submitId)) && (card.submitLabel === undefined || typeof card.submitLabel === 'string');
    case 'links': return Array.isArray(card.items) && card.items.every(item => typeof item.label === 'string' && typeof item.url === 'string');
    case 'download': return nonempty(card.snapshotId) && nonempty(card.elementId) && typeof card.label === 'string';
    default: return false;
  }
}
export function validateBrowserJob(id:string,value:unknown):BrowserJob {
  const job = value as BrowserJob;
  if (!job || !nonempty(job.id) || job.id !== id || !nonempty(job.requestId) || typeof job.request !== 'string'
    || !modelIdSchema.safeParse(job.model).success || !Object.hasOwn(statuses,job.status)
    || !Number.isInteger(job.step) || job.step < 0 || typeof job.progress !== 'string'
    || !nonempty(job.createdAt) || !nonempty(job.updatedAt) || !(job.error === null || typeof job.error === 'string')
    || !Array.isArray(job.sources) || !job.sources.every(source => nonempty(source.id) && typeof source.title === 'string' && typeof source.url === 'string' && typeof source.observedAt === 'string')
    || !Array.isArray(job.artifacts) || !job.artifacts.every(file => nonempty(file.id) && typeof file.name === 'string' && Number.isFinite(file.size) && file.size >= 0)) invalid();
  if (job.view !== null && (!job.view || typeof job.view.title !== 'string' || typeof job.view.summary !== 'string' || !Array.isArray(job.view.cards) || !job.view.cards.every(validCard) || new Set(job.view.cards.map(card => card.id)).size !== job.view.cards.length)) invalid();
  if(job.searches!==undefined && (!Array.isArray(job.searches)||job.searches.length>4||!job.searches.every(validSearch))) invalid();
  if(job.verification!==undefined && (!['waiting','queued','running'].includes(job.status) || !validBrowserVerification(job.verification))) invalid();
  if(job.messages!==undefined && (!Array.isArray(job.messages)||job.messages.some(message=>!message||!nonempty(message.id)||!nonempty(message.turnId)||!['user','assistant'].includes(message.role)||typeof message.text!=='string'||!nonempty(message.createdAt)||(message.view!==undefined&&(!message.view||typeof message.view.title!=='string'||typeof message.view.summary!=='string'||!Array.isArray(message.view.cards)||!message.view.cards.every(validCard))))||new Set(job.messages.map(m=>m.id)).size!==job.messages.length))invalid();
  return job;
}
export async function dispatchBrowserMessage(id:string,body:BrowserMessageInput,post:Post=(path,value)=>apiPost(path,value,20000),read:Read=apiGet):Promise<BrowserJob>{
  const matches=(job:BrowserJob)=>job.messages?.some(message=>message.role==='user'&&message.id===body.requestId&&message.text===body.text)||job.messageReceipt?.id===body.requestId&&job.messageReceipt.text===body.text;
  try{const result=validateBrowserJob(id,await post(`${jobPath(id)}/messages`,body));if(!matches(result))invalid();return result;}
  catch(error){try{const result=validateBrowserJob(id,await read(jobPath(id)+'?requestId='+encodeURIComponent(body.requestId)));if(matches(result))return result;}catch{}throw error;}
}
function validateJobs(value:unknown):BrowserJobsView {
  const view = value as BrowserJobsView;
  if (!view || typeof view.configured !== 'boolean' || !Array.isArray(view.jobs)) invalid();
  view.jobs.forEach(job => validateBrowserJob(job?.id,job));
  if (new Set(view.jobs.map(job => job.id)).size !== view.jobs.length) invalid();
  return view;
}

export function createBrowserJobsReader(read:Read = (path,signal) => apiGet(path,signal,10000)) {
  let generation = 0;
  return {invalidate:() => { generation++; },read:async(signal:AbortSignal):Promise<BrowserJobsView> => {
    const current = ++generation;
    const result = await read(jobsPath,signal);
    signal.throwIfAborted();
    if (current !== generation) throw new DOMException('Browser read superseded','AbortError');
    return validateJobs(result);
  }};
}

export function browserStartAttempt(previous:BrowserStart|null,text:string,model:ModelId,requestId:string):BrowserStart {
  const normalized = text.trim();
  return previous?.text === normalized && previous.model === model ? previous : {requestId,text:normalized,model};
}
export async function dispatchBrowserStart(body:BrowserStart,post:Post = (path,value) => apiPost(path,value,20000),read:Read = apiGet):Promise<BrowserJob> {
  const matches = (job:BrowserJob) => job.requestId === body.requestId && job.request === body.text && job.model === body.model;
  try {
    const result = await post(jobsPath,body) as BrowserJob;
    const job = validateBrowserJob(result?.id,result);
    if (!matches(job)) invalid();
    return job;
  } catch (error) {
    // A missing receipt is not evidence that the task was not created.
    try { const found = validateJobs(await read(jobsPath)).jobs.find(matches); if (found) return found; } catch { /* Keep the original error. */ }
    throw error;
  }
}

const supportedInputs = new Set(['text','email','password','search','tel','url','number','date','time','datetime-local','month','week','textarea','checkbox']);
function supportedField(field:BrowserElement):boolean { return field.kind === 'select' || field.inputType === 'radio' && nonempty(field.group) || supportedInputs.has(field.inputType || 'text'); }
export function browserFormValues(card:FormCard,values:Record<string,string>):Record<string,string> {
  if (!card.fields.every(supportedField)) throw Error('此表单需要在原网页中处理。');
  const result:Record<string,string> = Object.create(null) as Record<string,string>;
  const radioGroups = new Set(card.fields.filter(field => field.inputType === 'radio').map(field => field.group));
  for (const group of radioGroups) {
    const options = card.fields.filter(field => field.inputType === 'radio' && field.group === group);
    const selected = options.filter(field => values[field.id] === 'true');
    if (selected.length > 1 || options.some(field => field.required) && selected.length !== 1) throw Error(`请选择一项：${options.map(field => field.label).join(' / ')}。`);
  }
  for (const field of card.fields) {
    if (field.inputType === 'radio') {
      if (values[field.id] !== undefined && !['true','false',''].includes(values[field.id])) throw Error('单选内容与网页选项不匹配。');
      if (values[field.id] === 'true') result[field.id] = 'true';
      continue;
    }
    if (field.inputType === 'checkbox') {
      const value = Object.hasOwn(values,field.id) ? values[field.id] : 'false';
      if (!['true','false'].includes(value) || field.required && value !== 'true') throw Error(`请确认${field.label || '必选项目'}。`);
      result[field.id] = value;continue;
    }
    const value = Object.hasOwn(values,field.id) ? values[field.id] : '';
    if (typeof value !== 'string' || field.required && !value) throw Error(`请填写${field.label || '必填项目'}。`);
    if (field.kind === 'select' && !field.options?.some(option => option.value === value)) throw Error(`请选择${field.label || '网页提供的选项'}。`);
    result[field.id] = value;
  }
  return result;
}
export async function dispatchBrowserResponse(job:BrowserJob,body:BrowserRespond,post:Post = (path,value) => apiPost(path,value,20000)):Promise<BrowserJob> {
  validateBrowserJob(job.id,job);
  const card = job.view?.cards.find(card => card.id === body.cardId);
  if (!canRespond(job) || !nonempty(body.requestId) || !card) throw Error('此卡片已不可操作，请重新读取任务。');
  let response:BrowserRespond;
  if (card.kind === 'choice' && card.options.some(option => option.id === body.optionId) && body.values === undefined && body.action === undefined) response = {requestId:body.requestId,cardId:card.id,optionId:body.optionId};
  else if (card.kind === 'download' && body.action === 'download' && body.values === undefined && body.optionId === undefined) response = {requestId:body.requestId,cardId:card.id,action:'download'};
  else if (card.kind === 'form' && body.values && body.action === undefined && body.optionId === undefined) response = {requestId:body.requestId,cardId:card.id,values:browserFormValues(card,body.values)};
  else throw Error('所选操作与网页卡片不匹配，请重新读取任务。');
  return validateBrowserJob(job.id,await post(`${jobPath(job.id)}/respond`,response));
}

function BrowserForm({card,disabled,onRespond}:{card:FormCard;disabled:boolean;onRespond:(body:CardResponse)=>void}) {
  const [values,setValues] = useState<Record<string,string>>({});
  const [error,setError] = useState('');
  const supported = card.fields.every(supportedField);
  const submit = () => {
    try {
      const submitted = browserFormValues(card,values);
      setValues({});setError('');
      onRespond({cardId:card.id,values:submitted});
    } catch (cause) { setError(errorText(cause)); }
  };
  return <form className="browser-form" autoComplete="off" onSubmit={event => {event.preventDefault();if (!disabled && supported) submit();}}>
    {card.description && <p>{card.description}</p>}
    <fieldset disabled={disabled || !supported}>
      {card.fields.map(field => <label key={field.id} className={['checkbox','radio'].includes(field.inputType ?? '') ? 'browser-checkbox' : undefined}><span>{field.label}{field.required && <span className="browser-required" aria-label={uiText('必填')}> *</span>}</span>
        {field.inputType === 'radio' ? <input type="radio" name={`${card.id}:${field.group ?? field.id}`} required={field.required} checked={values[field.id] === 'true'} onChange={() => setValues(previous => {
          const next = {...previous};for (const sibling of card.fields) if (sibling.inputType === 'radio' && sibling.group === field.group) delete next[sibling.id];next[field.id] = 'true';return next;
        })}/> : field.inputType === 'checkbox' ? <input type="checkbox" name={field.id} required={field.required} checked={values[field.id] === 'true'} onChange={event => setValues(previous => ({...previous,[field.id]:String(event.target.checked)}))}/> : field.kind === 'select' ? <select name={field.id} required={field.required} value={values[field.id] ?? ''} onChange={event => setValues(previous => ({...previous,[field.id]:event.target.value}))}>
          {!field.options?.some(option => option.value === '') && <option value="" disabled>{uiText('请选择')}</option>}
          {field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select> : field.inputType === 'textarea' ? <textarea name={field.id} required={field.required} value={values[field.id] ?? ''} rows={3} onChange={event => setValues(previous => ({...previous,[field.id]:event.target.value}))}/> : <input name={field.id} type={supportedField(field) ? field.inputType || 'text' : 'text'} required={field.required} autoComplete="off" value={values[field.id] ?? ''} onChange={event => setValues(previous => ({...previous,[field.id]:event.target.value}))}/>}
      </label>)}
      <button type="submit" className="button primary">{card.submitId ? card.submitLabel || uiText('提交到网页') : uiText('填写到网页')}</button>
    </fieldset>
    {card.fields.some(field => field.inputType === 'password') && <p className="browser-privacy">{uiText('登录信息直接填入网站，不交给模型')}</p>}
    {!supported && <p role="status">{uiText('此表单包含暂不支持的控件，请通过来源链接在原网页处理。')}</p>}
    {error && <p className="browser-error" role="alert">{uiText(error)}</p>}
  </form>;
}

export function BrowserJobView({job,online,fresh,busy,lockedCardIds,onRespond,onStop,onRefresh,onJobUpdated=()=>{},conversation=false,historical=false}:{job:BrowserJob;online:boolean;fresh:boolean;busy:boolean;lockedCardIds:string[];onRespond:(body:CardResponse)=>void;onStop:()=>void;onRefresh:()=>void;onJobUpdated?:(job:BrowserJob)=>void;conversation?:boolean;historical?:boolean}) {
  const disabled = historical || !online || !fresh || busy || !canRespond(job);
  const search = job.searches?.at(-1);
  const formSnapshot=job.view?.cards.find(card=>card.kind==='form')?.snapshotId;
  const targetUrl = safeBrowserUrl(job.sources.find(source=>source.id===formSnapshot)?.url ?? job.sources.at(-1)?.url ?? '');
  return <article className="browser-job" aria-label={uiText('网页任务结果')}>
    {!conversation && <div className="browser-job-heading"><div><p className="browser-request">{job.request}</p><h2>{job.view?.title || uiText('正在了解你的任务')}</h2></div><span className={`browser-status ${job.status}`}>{uiText(statuses[job.status])}</span></div>}
    {conversation&&job.view?.title&&<h3 className="browser-answer-title">{job.view.title}</h3>}
    {!historical&&<div className="browser-progress" role="status" aria-live="polite"><span>{working(job) && <i className="pulse"/>}{job.progress || statuses[job.status]}{job.step > 0 && <small>{uiText(' · 第 ')}{job.step}{uiText(' 步')}</small>}</span>
      {working(job) ? <button className="button" disabled={!online || busy} onClick={onStop}>{uiText('停止任务')}</button> : <button className="button" disabled={!online || !fresh || busy || !!job.verification} onClick={onRefresh}>{uiText('更新网页信息')}</button>}
    </div>}
    {job.error && <p className="browser-error" role="alert">{uiText(job.error)}</p>}
    {job.verification && job.status==='waiting' && <BrowserVerification key={job.verification.id} job={job} disabled={!online || !fresh || busy} onJobUpdated={onJobUpdated} validateJob={value=>validateBrowserJob(job.id,value)}/>}
    {search && !historical && <div className="browser-search-status" aria-label={uiText('搜索来源状态')}>
      <div>{(['google','bing'] as const).map(provider=>{const attempt=search.attempts.find(item=>item.provider===provider);return <span key={provider} className={attempt?.status??'pending'}>{provider==='google'?'Google':'Bing'} {attempt?.status==='read'?uiText('已读取'):attempt?.status==='unavailable'?uiText('暂不可用'):attempt?.status==='verification'?uiText('等待你验证'):working(job)?uiText('等待读取'):uiText('未读取')}</span>;})}<small>{uiText('合并 ')}{search.results.length}{uiText(' 条')}</small></div>
      {search.attempts.filter(attempt=>attempt.status==='unavailable').map(attempt=><p key={attempt.provider}>{attempt.provider==='google'?'Google':'Bing'}：{attempt.message}</p>)}
    </div>}
    {job.view && <><p className="browser-summary">{job.view.summary}</p><div className="browser-cards">{job.view.cards.map(card => {
      const cardDisabled = disabled || lockedCardIds.includes(card.id);
      return <section className={`browser-card browser-card-${card.kind}`} key={card.id} aria-label={card.title}>
        <h3>{card.title}</h3>
        {card.kind === 'form' && targetUrl && <p className="browser-form-target">{uiText('目标网站：')}<a href={targetUrl} target="_blank" rel="noreferrer noopener">{new URL(targetUrl).origin}</a></p>}
        {card.kind === 'facts' && <ul>{card.items.map((item,index) => <li key={index}>{item}</li>)}</ul>}
        {card.kind === 'table' && <div className="browser-table-wrap"><table><thead><tr>{card.columns.map((column,index) => <th key={index} scope="col">{column}</th>)}</tr></thead><tbody>{card.rows.map((row,index) => <tr key={index}>{row.map((cell,column) => <td key={column}>{cell}</td>)}</tr>)}</tbody></table></div>}
        {card.kind === 'choice' && <div className="browser-choices">{card.options.map(option => <button className="button" key={option.id} disabled={cardDisabled} onClick={() => onRespond({cardId:card.id,optionId:option.id})}>{option.label}<Icon name="chevron" size={13}/></button>)}</div>}
        {card.kind === 'form' && <BrowserForm card={card} disabled={cardDisabled} onRespond={onRespond}/>}
        {card.kind === 'links' && <ul className="browser-links">{card.items.map((item,index) => {const href = safeBrowserUrl(item.url);return <li key={index}>{href ? <a href={href} target="_blank" rel="noreferrer noopener">{item.label}<Icon name="external" size={12}/></a> : <span>{item.label}{uiText('（链接不可用）')}</span>}</li>;})}</ul>}
        {card.kind === 'download' && <button className="button" disabled={cardDisabled} onClick={() => onRespond({cardId:card.id,action:'download'})}><Icon name="file" size={14}/>{card.label}</button>}
      </section>;
    })}</div></>}
    {job.artifacts.length > 0 && <section className="browser-artifacts" aria-label={uiText('已下载文件')}><h3>{uiText('已下载文件')}</h3>{job.artifacts.map(file => <RemoteDownload className="browser-file" path={`${jobPath(job.id)}/downloads/${encodeURIComponent(file.id)}`} download key={file.id}><Icon name="file" size={18}/><span>{file.name}<small>{bytes(file.size)}</small></span><Icon name="external" size={13}/></RemoteDownload>)}</section>}
    {(!conversation||job.sources.length>0)&&<details className="browser-sources" aria-label={uiText('网页来源')} open={conversation?undefined:true}><summary>{uiText('网页来源 ')}<span>{job.sources.length}</span></summary>{job.sources.length ? <ol>{job.sources.map(source => {const href = safeBrowserUrl(source.url);return <li key={source.id}><div>{href ? <a href={href} target="_blank" rel="noreferrer noopener">{source.title || new URL(href).hostname}<Icon name="external" size={12}/></a> : <span>{source.title}{uiText('（链接不可用）')}</span>}<small>{href && new URL(href).hostname}{uiText(' · 读取于 ')}{dateTime(source.observedAt)}</small></div></li>;})}</ol> : <p>{uiText('尚未读取到可引用的网页来源。')}</p>}</details>}
  </article>;
}

export function BrowserWorkspace(props:{active:boolean;online:boolean;model:ModelId;chatGptSessionId?:string;onOpenNavigation?:()=>void}) {
  return <BrowserWorkspaceModes key={computerBasePath()} {...props}/>;
}
function BrowserWorkspaceModes(props:{active:boolean;online:boolean;model:ModelId;chatGptSessionId?:string;onOpenNavigation?:()=>void}) {
 const [mode,setMode]=useState<'browser'|'interaction'|'research'>(props.chatGptSessionId?'research':'browser');
 useEffect(()=>{if(props.chatGptSessionId)setMode('research');},[props.chatGptSessionId]);
 return <div className="browser-mode-shell" hidden={!props.active}><nav className="browser-mode-switch" aria-label={uiText('浏览模式')}><button type="button" className="button" aria-pressed={mode==='browser'} onClick={()=>setMode('browser')}>{uiText('云舱浏览器')}</button><button type="button" className="button" aria-pressed={mode==='interaction'} onClick={()=>setMode('interaction')}>{uiText('主机网页交互')}</button><button type="button" className="button" aria-pressed={mode==='research'} onClick={()=>setMode('research')}>{uiText('网页研究')}</button></nav><div className="browser-mode-content" hidden={mode!=='browser'}><BrowserPluginPanel active={props.active&&mode==='browser'} online={props.online} onOpenNavigation={props.onOpenNavigation}/></div><div className="browser-mode-content" hidden={mode!=='interaction'}><ChromeBrowser interaction active={props.active&&mode==='interaction'} online={props.online} onOpenNavigation={props.onOpenNavigation}/></div><div className="browser-mode-content" hidden={mode!=='research'}><BrowserWorkspaceSession {...props} active={props.active&&mode==='research'}/></div></div>;
}
function BrowserWorkspaceSession({active,online,model,chatGptSessionId}:{active:boolean;online:boolean;model:ModelId;chatGptSessionId?:string}) {
  const [view,setView]=useState<BrowserJobsView|null>(null);
  const [selected,setSelected]=useState<string|null>(null);
  const [detail,setDetail]=useState<BrowserJob|null>(null);const [loadingOlder,setLoadingOlder]=useState(false);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const [fresh,setFresh]=useState(false);
  const [readError,setReadError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [locked,setLocked]=useState<Record<string,string[]>>({});
  const [archive,setArchive]=useState<BrowserJobsView|null>(null);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [historyBusy,setHistoryBusy]=useState(false);
  const [recentOpen,setRecentOpen]=useState(false);
  const mounted=useRef(true),busyRef=useRef(false),freshRef=useRef(false);
  const selectedRef=useRef(selected),detailRef=useRef(detail);selectedRef.current=selected;detailRef.current=detail;
  const generation=useRef(0),historyGeneration=useRef(0);
  const refresh=useRef(()=>{}),reader=useMemo(()=>createBrowserJobsReader(),[]);
  const attempts=useRef(new Map<string,BrowserStart|BrowserMessageInput>());
  const refreshAttempts=useRef(new Map<string,string>());
  const scroll=useRef<HTMLDivElement>(null),follow=useRef(true),composer=useRef<HTMLTextAreaElement>(null);
  const enabled=active&&online,draftKey=selected??'',draft=drafts[draftKey]??'';
  useComposerAutosize(composer,draft,active);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;generation.current++;historyGeneration.current++;reader.invalidate();};},[reader]);
  const invalidate=()=>{generation.current++;reader.invalidate();freshRef.current=false;setFresh(false);};
  useEffect(()=>{
    freshRef.current=false;setFresh(false);generation.current++;
    if(!enabled)return;
    let disposed=false;
    const foreground=()=>!document.hidden&&navigator.onLine!==false;
    const scheduler=createSyncScheduler({intervalMs:2000,active:foreground,run:async signal=>{
      if(busyRef.current)return;
      const current=++generation.current;
      try{
        const next=await reader.read(signal);
        if(disposed||current!==generation.current||busyRef.current||!foreground())return;
        const id=selectedRef.current??next.jobs[0]?.id??'';
        const summary=next.jobs.find(j=>j.id===id);
        const existing=detailRef.current;
        const result=id?(existing?.id===id&&Array.isArray(existing.messages)&&existing.updatedAt===summary?.updatedAt?existing:validateBrowserJob(id,await apiGet(jobPath(id),signal,10000))):null;
        if(disposed||current!==generation.current||busyRef.current||!foreground())return;
        setView(previous=>reuseSyncValue(previous,next));
        if(selectedRef.current===null){selectedRef.current=id;setSelected(id);}
        const merged=result?mergeBrowserDisplay(detailRef.current,result):null;detailRef.current=merged;setDetail(previous=>reuseSyncValue(previous,merged));
        freshRef.current=true;setFresh(true);setReadError('');
      }catch(error){if(!disposed&&current===generation.current&&!signal.aborted){freshRef.current=false;setFresh(false);setReadError(errorText(error));}}
    }});
    const foregroundChanged=()=>{generation.current++;reader.invalidate();freshRef.current=false;setFresh(false);if(foreground())scheduler.trigger(true);};
    refresh.current=()=>scheduler.trigger(true);
    document.addEventListener('visibilitychange',foregroundChanged);window.addEventListener('pageshow',foregroundChanged);window.addEventListener('online',foregroundChanged);window.addEventListener('offline',foregroundChanged);
    scheduler.trigger(true);
    return()=>{disposed=true;generation.current++;reader.invalidate();scheduler.stop();refresh.current=()=>{};document.removeEventListener('visibilitychange',foregroundChanged);window.removeEventListener('pageshow',foregroundChanged);window.removeEventListener('online',foregroundChanged);window.removeEventListener('offline',foregroundChanged);};
  },[enabled,reader]);
  useEffect(()=>{if(active&&follow.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;},[active,selected,detail?.messages?.length,detail?.progress,detail?.verification?.id]);
  const choose=(id:string)=>{invalidate();selectedRef.current=id;setSelected(id);detailRef.current=null;setDetail(null);setNotice('');setReadError('');setRecentOpen(false);setHistoryOpen(false);follow.current=true;refresh.current();};
  const observe=(job:BrowserJob)=>{
    if(selectedRef.current===job.id){const merged=mergeBrowserDisplay(detailRef.current,job);detailRef.current=merged;setDetail(merged);freshRef.current=true;setFresh(true);}
    setView(previous=>({configured:previous?.configured??true,total:previous?.total,jobs:[{...job,messages:undefined},...(previous?.jobs??[]).filter(old=>old.id!==job.id)].slice(0,10)}));
  };
  const begin=()=>{busyRef.current=true;setBusy(true);invalidate();setNotice('');};
  const finish=()=>{busyRef.current=false;if(mounted.current){setBusy(false);refresh.current();}};
  const send=async()=>{
    const id=selectedRef.current,current=detailRef.current;
    if(!enabled||!freshRef.current||busyRef.current||!view?.configured||!draft.trim()||(id&&(!current||working(current)||current.verification)))return;
    const key=id??'',submitted=draft.trim(),previous=attempts.current.get(key);
    const same=previous?.text===submitted&&previous.model===model;
    const body=id?{requestId:same?previous.requestId:crypto.randomUUID(),text:submitted,model,expectedTurnId:same&&'expectedTurnId' in previous?previous.expectedTurnId:current!.currentTurnId??current!.requestId}:browserStartAttempt(same?previous:null,submitted,model,crypto.randomUUID());
    attempts.current.set(key,body);begin();follow.current=true;
    try{
      const result=id?await dispatchBrowserMessage(id,body as BrowserMessageInput):await dispatchBrowserStart(body);
      if(!mounted.current)return;
      if(!id&&selectedRef.current===key){selectedRef.current=result.id;setSelected(result.id);}
      observe(result);attempts.current.delete(key);
      setDrafts(previous=>previous[key]?.trim()===submitted?{...previous,[key]:''}:previous);
    }catch(error){if(error instanceof ApiResponseError&&error.status===409)attempts.current.delete(key);if(mounted.current)setNotice(`${errorText(error)} 草稿已保留，请核对最新对话后再发送。`);}
    finally{finish();}
  };
  const respond=async(original:BrowserJob,body:CardResponse)=>{
    const current=detailRef.current;
    if(!enabled||!freshRef.current||busyRef.current||!current||current.id!==original.id||!canRespond(current)||!current.view?.cards.some(c=>c.id===body.cardId)||locked[current.id]?.includes(body.cardId))return;
    begin();setLocked(previous=>({...previous,[current.id]:[...previous[current.id]??[],body.cardId]}));follow.current=true;
    try{const result=await dispatchBrowserResponse(current,{...body,requestId:crypto.randomUUID()});if(mounted.current)observe(result);}
    catch(error){if(mounted.current)setNotice(`${errorText(error)} 请核对网页结果，此操作不会自动重发。`);}
    finally{finish();}
  };
  const control=async(job:BrowserJob,action:'stop'|'refresh')=>{
    if(!enabled||busyRef.current||(action==='refresh'&&(!freshRef.current||working(job)||job.verification)))return;
    let requestId=refreshAttempts.current.get(job.id);if(!requestId){requestId=crypto.randomUUID();refreshAttempts.current.set(job.id,requestId);}
    begin();
    try{const result=validateBrowserJob(job.id,await apiPost(`${jobPath(job.id)}/${action}`,action==='refresh'?{requestId,expectedTurnId:job.currentTurnId??job.requestId}:{expectedTurnId:job.currentTurnId??job.requestId},20000));if(mounted.current){observe(result);refreshAttempts.current.delete(job.id);}}
    catch(error){if(mounted.current)setNotice(errorText(error));}finally{finish();}
  };
  const history=async(more=false)=>{
    if(!enabled||historyBusy)return;
    const ticket=++historyGeneration.current;setRecentOpen(false);setHistoryOpen(true);setHistoryBusy(true);
    try{const result=validateJobs(await apiGet(`/api/browser/history?offset=${more?archive?.jobs.length??0:0}`,undefined,10000));if(mounted.current&&ticket===historyGeneration.current)setArchive(previous=>more?{...result,jobs:[...previous?.jobs??[],...result.jobs].filter((j,i,all)=>all.findIndex(x=>x.id===j.id)===i)}:result);}
    catch(error){if(mounted.current&&ticket===historyGeneration.current)setNotice(errorText(error));}finally{if(mounted.current&&ticket===historyGeneration.current)setHistoryBusy(false);}
  };
  const loadOlder=async()=>{
    const current=detailRef.current,before=current?.messagePage?.before;if(!current||!before||loadingOlder)return;
    setLoadingOlder(true);try{const page=validateBrowserJob(current.id,await apiGet(jobPath(current.id)+'?before='+encodeURIComponent(before)));if(selectedRef.current===current.id&&detailRef.current?.messagePage?.before===before){const next=prependBrowserDisplay(detailRef.current,page);detailRef.current=next;setDetail(next);}}catch(error){setReadError(errorText(error));}finally{setLoadingOlder(false);}
  };
  const renderJob=(job:BrowserJob,historical=false)=><BrowserJobView conversation historical={historical} job={job} online={enabled} fresh={fresh&&!historical} busy={busy} lockedCardIds={locked[job.id]??[]} onRespond={body=>void respond(job,body)} onStop={()=>void control(job,'stop')} onRefresh={()=>void control(job,'refresh')} onJobUpdated={next=>{invalidate();observe(next);refresh.current();}}/>;
  return <section className="browser-workspace browser-chat-workspace" hidden={!active} aria-label={uiText('网页助手')}>
    <aside className={`browser-session-rail ${recentOpen?'open':''}`} aria-label={uiText('最近网页会话')}><div className="browser-session-heading"><strong>{uiText('最近会话')}</strong><button className="icon-button" aria-label={uiText('新建网页会话')} onClick={()=>choose('')}><Icon name="plus" size={17}/></button></div>
      {(view?.jobs??[]).slice(0,10).map(job=><button className={`browser-session-item ${selected===job.id?'selected':''}`} key={job.id} onClick={()=>choose(job.id)}><strong>{job.request}</strong><small>{working(job)?uiText('正在研究'):job.status==='waiting'?uiText('等待回复'):dateTime(job.lastInteractedAt??job.updatedAt)}</small></button>)}
      <button className="button browser-all-history" onClick={()=>void history()} disabled={!enabled}><Icon name="sessions" size={14}/>{uiText('全部历史')}</button><p className="browser-retention-note">{uiText('主机本地保存 · 30 天')}</p>
    </aside>
    <div className="browser-chat-main"><div className="browser-chat-toolbar"><button className="button browser-recent-toggle" onClick={()=>setRecentOpen(value=>!value)} aria-expanded={recentOpen}><Icon name="sessions" size={15}/>{uiText('最近会话')}</button><span title={detail?.request}>{selected?detail?.request??uiText('读取会话中…'):uiText('新的网页研究')}</span><button className="button" onClick={()=>choose('')}><Icon name="plus" size={14}/>{uiText('新对话')}</button><button className="icon-button" aria-label={uiText('全部网页历史')} onClick={()=>void history()} disabled={!enabled}><Icon name="sessions" size={16}/></button></div>
      <ChatGptBrowserConnection key={computerBasePath()+':'+(chatGptSessionId??'')} active={active} online={online} appSessionId={chatGptSessionId}/>
      {!historyOpen&&detail?.messagePage?.hasMore&&<button type="button" disabled={!enabled||loadingOlder} onClick={()=>void loadOlder()}>{uiText('加载更早网页消息')}</button>}
      {!historyOpen&&detail?.displayLimited&&detail.recordUrl&&<p>{uiText('部分记录超过显示范围，原文已完整保留。')}<RemoteDownload path={detail.recordUrl} download>{uiText('下载完整网页会话记录')}</RemoteDownload></p>}
      <div className="browser-chat-scroll" ref={scroll} onScroll={()=>{const node=scroll.current;if(node)follow.current=node.scrollHeight-node.scrollTop-node.clientHeight<100;}}>
        {historyOpen?<section className="browser-history-panel" aria-label={uiText('网页会话历史')}><div><BackButton onClick={()=>setHistoryOpen(false)}>{uiText('返回对话')}</BackButton><h2>{uiText('历史对话')}</h2></div><p>{uiText('保存在这台主机，仅保留最近 30 天内交互的会话。')}</p>{archive?.jobs.map(job=><button key={job.id} onClick={()=>choose(job.id)}><strong>{job.request}</strong><small>{dateTime(job.lastInteractedAt??job.updatedAt)}</small><Icon name="chevron" size={14}/></button>)}{historyBusy?<p>{uiText('正在读取…')}</p>:archive&&archive.jobs.length<(archive.total??0)?<button className="button" onClick={()=>void history(true)}>{uiText('加载更多')}</button>:archive?.jobs.length===0?<p>{uiText('暂无历史对话')}</p>:null}</section>:detail?<BrowserConversation job={detail} renderAnswer={(message,current)=>renderJob({...detail,view:message.view??{title:'',summary:message.text,cards:[]},sources:message.sources??[],searches:message.searches,artifacts:message.artifacts??[],verification:undefined,error:null,status:current?detail.status:'completed'},!current)} renderPending={()=>renderJob({...detail,view:null})}/>:selected?<div className="browser-empty">{uiText('正在读取对话…')}</div>:<div className="browser-chat-welcome"><Icon name="search" size={30}/><h2>{uiText('从一个问题，查到有据可依')}</h2><p>{uiText('搜索网页、阅读来源、比较信息。')}<br/>{uiText('可以一直追问，我会沿着这段对话继续研究。')}</p><div>{['比较两款产品的评测与价格','查找一个主题的官方资料','打开网址，帮我读懂内容'].map(text=>uiText(text)).map(text=><button key={text} className="button" onClick={()=>{setDrafts(previous=>({...previous,'':text}));composer.current?.focus();}}>{text}<Icon name="chevron" size={12}/></button>)}</div></div>}
      </div>
      <div className="browser-composer-dock">
        {!online&&<p className="browser-error" role="status">{uiText('当前电脑未连接，草稿可继续编辑。')}</p>}
        {view?.configured===false&&<p className="browser-error">{uiText('请在「设置 → 云舱模型」中填写 API 密钥。同一账号只需填写一次。')}</p>}
        {(readError||notice)&&<div className="browser-notice" role="status"><span>{notice||readError}</span><button className="button" disabled={!enabled||busy} onClick={()=>{refresh.current();setNotice('');}}>{uiText('重新核对')}</button></div>}
        {detail?.verification&&<p className="browser-composer-hint">{uiText('当前网页等待你验证，可在对话中打开验证窗口。')}</p>}
        <form className="browser-composer" onSubmit={event=>{event.preventDefault();void send();}}><label className="sr-only" htmlFor="browser-task">{uiText('告诉我想从网页了解或完成什么')}</label><textarea ref={composer} id="browser-task" rows={1} maxLength={8000} value={draft} placeholder={selected?uiText('继续追问、补充条件，或让我换个方向查找…'):uiText('搜索、提问，或粘贴一个网址…')} onChange={event=>setDrafts(previous=>({...previous,[draftKey]:event.target.value}))} onKeyDown={event=>{if(shouldSendOnEnter(event.nativeEvent,window.matchMedia('(pointer:coarse)').matches)){event.preventDefault();void send();}}}/><div><span><Icon name="spark" size={12}/>{modelName(model)}<span className="browser-search-engines">Google + Bing</span></span>{detail&&working(detail)?<button type="button" className="button" disabled={!enabled||busy} onClick={()=>void control(detail,'stop')}>{uiText('停止')}</button>:<button className="button primary" type="submit" disabled={!enabled||!fresh||!view?.configured||!draft.trim()||busy||!!detail?.verification}>{busy?uiText('发送中…'):uiText('发送')}</button>}</div></form>
        <p className="browser-composer-hint">{detail&&working(detail)?uiText('正在研究，可以先写下补充问题'):uiText('回答附带网页来源，可在同一对话中继续追问')}</p>
      </div>
    </div>
  </section>;
}
