import {interfaceLanguage, uiText} from './language';
import {useEffect, useId, useRef, useState} from 'react';
import {apiGet, apiPost, errorText, isLocalContentAccess, getAccessSignal} from './api';
import {fileIndexText,streamFileSearch} from './file-search-stream';
import {Icon} from './icons';
import type {FileSearchCoverage, FileSearchDecision, FileSearchFeedback, FileSearchSnapshot, SearchDetail, SearchHit, SearchKind, SearchResponse, SearchStatus} from '../shared/unified-search';
import './unified-search.css';

const endpoint = '/api/unified-search';
const names: Record<SearchKind,string> = {all:'全部',file:'文件',conversation:'对话',task:'任务'};
const states: Record<string,string> = {failed:'失败',running:'进行中',completed:'已完成',cancelled:'已取消',unknown:'待确认',ready:'待执行',waiting:'等待中',handoff:'已交接'};
const coverageLabels = {complete:'已完成', partial:'部分完成', unavailable:'不可用', disabled:'未启用'} as const;
const decisionLabels: Record<FileSearchDecision['reason'], string> = {
  specific_match:'有明确匹配', candidate_confirmation:'有签名候选待确认', weak_matches:'匹配较弱', no_matches:'未找到匹配', ambiguous:'结果有歧义', exhausted:'可用线索已用尽',
};
const stopLabels: Record<FileSearchFeedback['stop'], string> = {
  satisfied:'已有足够的匹配', candidate_confirmation:'请确认签名候选', leader_changed:'核验期间首位文件已变更', no_new_terms:'没有新的检索词', no_gain:'再次检索未带来改善', budget:'已用完检索预算',
  sources_unavailable:'本轮搜索来源不可用，保留已找到的候选',
  review_unavailable:'评估服务暂不可用', limit:'已达轮次上限', exhausted:'可用线索已用尽',
};
const coverageText = (coverage:FileSearchCoverage, sourceLabel:string) =>
  `${sourceLabel} ${coverageLabels[coverage.spotlight]} · 独立索引${coverageLabels[coverage.index]}`;
const date = (value?:number|null) => value ? new Date(value*1000).toLocaleString(interfaceLanguage()) : '尚未同步';

function FeedbackRounds({feedback,sourceLabel}:{feedback:FileSearchFeedback;sourceLabel:string}) {
  const lastRound=feedback.rounds.at(-1);
  const finalRound=feedback.retained_round ?? (lastRound?.ranking==='current' ? lastRound.round : undefined);
  return <section className="unified-search-feedback" aria-label={uiText('自动评估记录')}>
    <h3>{uiText('自动评估 · ')}{stopLabels[feedback.stop]}</h3>
    {finalRound !== undefined && <p><strong>{uiText('最终结果采用第 ')}{finalRound}{uiText(' 轮排序')}</strong></p>}
    {feedback.rounds.map(round=><details key={round.round}>
      <summary>{uiText('第 ')}{round.round}{uiText(' 轮 · ')}{round.candidates}{uiText(' 个候选')}{round.decision && ' · '+decisionLabels[round.decision]}
        {round.ranking==='previous' && (round.comparison ? uiText(' · DSH 选择第 {0} 轮排序', round.comparison.previousRound) : uiText(' · DSH 选择沿用先前排序'))}
        {round.ranking==='current' && uiText(' · DSH 选择本轮排序')}
        {round.action==='retry' && uiText(' · DSH 决定继续查找')}{round.action==='stop' && uiText(' · DSH 决定停止查找')}
        {round.retained === false && !round.ranking && (feedback.stop==='no_gain' && round===lastRound
          ? uiText(' · 未发现更强匹配，本轮仅供参考') : uiText(' · 本机沿用已有排序，本轮仅供参考'))}</summary>
      {round.leader_checks?.map((check,i)=><p key={i}>{uiText('首位 PDF 正文核验 · ')}{check.term}
        {check.checkedFrom && check.checkedThrough && uiText(' · 第 {0}–{1} 页', check.checkedFrom, check.checkedThrough)}
        {check.status==='matched' ? (check.page ? uiText(' · 第 {0} 页已核实', check.page) : uiText(' · 已核实')) : check.status==='withdrawn' ? uiText(' · 文件已变更') : uiText(' · 尚未核实')}</p>)}
      <p>{uiText('检索词　')}{round.terms.join(' · ')}</p>
      <p>{coverageText(round.coverage,sourceLabel)}</p>
      {!!round.image_diagnostics?.aliasSearch?.terms.length && <p>{sourceLabel}{uiText('也按')}{round.image_diagnostics.aliasSearch.terms.join('、')}{uiText('查找了图片。')}</p>}
      {round.spotlight_reason && <p>{round.spotlight_reason}</p>}
      {round.comparison && <p>{round.comparison.previousTop.length
        ? uiText('对照第 {0} 轮前 {1} 项的匿名证据。', round.comparison.previousRound, round.comparison.previousTop.length)
        : uiText('第 {0} 轮没有可对照的匿名候选证据。', round.comparison.previousRound)}</p>}
      {round.progress && <p>{uiText('上轮靠前的 ')}{round.progress.compared}{uiText(' 项中，本轮仍有 ')}{round.progress.retained}{uiText(' 项在前列。')}{round.progress.strongerTitle?uiText('题名证据增强。'):uiText('题名证据未增强。')}{round.progress.coverageImproved?uiText('来源覆盖改善。'):uiText('来源覆盖未改善。')}</p>}
      {round.evidence?.top && (round.action || round.decision) && <p>{round.evidence.top.length
        ? uiText('DSH 复核了前 {0} 项的匿名证据，其中 {1} 项有完整题名命中。', round.evidence.top.length, round.evidence.top.filter(row=>row.whole?.length).length)
        : uiText('DSH 复核时没有候选。')}</p>}
      {!!round.names?.length && <><p>{uiText('本机候选文件（按匹配度排序）')}</p>
        <ol>{round.names.map((name,index)=><li key={index}>{name}</li>)}</ol></>}
    </details>)}
  </section>;
}

interface UnifiedSearchProps {
  onOpenCodex?:(id:string)=>void;
  onOpenButler?:(view:'chat'|'tasks'|'orchestration')=>void; filesOnly?:boolean; initialQuery?:string;
}

export function UnifiedSearch(props:UnifiedSearchProps) {
  if(!isLocalContentAccess())
    return <div className="unified-search"><h2>{uiText('统一搜索')}</h2><p>{uiText('请在运行管家的主机上使用，搜索已选文件夹、管家对话和任务。')}</p></div>;
  return <LocalSearch {...props}/>;
}

function LocalSearch({onOpenButler,onOpenCodex, filesOnly=false, initialQuery=''}:UnifiedSearchProps) {
  const queryId=useId();
  const [useDsh,setUseDsh]=useState(true), [useSpotlight,setUseSpotlight]=useState(true);
  const [useFeedback,setUseFeedback]=useState(true);
  const [lastQuery,setLastQuery]=useState(''),[previousQuery,setPreviousQuery]=useState('');
  const [status,setStatus]=useState<SearchStatus|null>(null), [error,setError]=useState(''), [notice,setNotice]=useState('');
  const [query,setQuery]=useState(initialQuery), [source,setSource]=useState<SearchKind>(filesOnly?'file':'all'), [taskStatus,setTaskStatus]=useState('');
  const [result,setResult]=useState<SearchResponse|null>(null), [busy,setBusy]=useState(false), [changing,setChanging]=useState(false);
  const [progress,setProgress]=useState<FileSearchSnapshot|null>(null);
  const [selected,setSelected]=useState<SearchHit|null>(null), [detail,setDetail]=useState<SearchDetail|null>(null), [previewError,setPreviewError]=useState('');
  const [includeCodex,setIncludeCodex]=useState(false);
  const request=useRef(0), previewRequest=useRef(0);
  const activeSearch=useRef<AbortController|null>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const includesFiles=source==='file'||source==='all';
  const fileOptions=includesFiles ? status?.file_search : undefined;
  const dshEnabled=!!fileOptions?.dsh && useDsh;
  const spotlightEnabled=!!fileOptions?.spotlight && useSpotlight;
  const feedbackAvailable=dshEnabled && fileOptions?.feedback===true;
  async function refresh() { const value=await apiGet<SearchStatus>(endpoint+'/status'); setStatus(value); return value; }
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    let first=true,loading=false;
    async function readStatus(){
      if(signal.aborted || document.hidden || loading) return;
      loading=true;
      try{
        const value=await apiGet<SearchStatus>(endpoint+'/status',signal);
        if(signal.aborted)return;
        setStatus(value);
        if(first){setIncludeCodex(value.knowledge.include_codex);first=false;}
      }catch(e){if(!signal.aborted && first)setError(errorText(e));}
      finally{loading=false;}
    }
    void readStatus();
    window.addEventListener('focus',readStatus);
    document.addEventListener('visibilitychange',readStatus);
    return ()=>{
      controller.abort();
      window.removeEventListener('focus',readStatus);
      document.removeEventListener('visibilitychange',readStatus);
      activeSearch.current?.abort();request.current++;previewRequest.current++;
    };
  },[]);
  useEffect(()=>{
    if(!status?.scan.running && !status?.knowledge.state.running)return;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const timer=setTimeout(()=>{
      if(!document.hidden && !signal.aborted)void apiGet<SearchStatus>(endpoint+'/status',signal)
        .then(value=>{if(!signal.aborted)setStatus(value);}).catch(()=>{});
    },5000);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[status]);
  function invalidateSearch() {
    request.current++;
    activeSearch.current?.abort();
    activeSearch.current=null;
    setBusy(false);setResult(null);setProgress(null);setError('');
  }
  useEffect(()=>{
    if (activeSearch.current) invalidateSearch();
  },[dshEnabled,spotlightEnabled,feedbackAvailable]);
  async function search() {
    if (!query.trim()) return;
    activeSearch.current?.abort();
    const controller=new AbortController();
    activeSearch.current=controller;
    const id=++request.current, access=getAccessSignal();
    setBusy(true);setError('');setResult(null);setProgress(null);
    const body={query:query.trim(),source,task_status:source==='task'?taskStatus:'',
      ...(fileOptions?{use_dsh:dshEnabled,use_spotlight:spotlightEnabled,previous_query:previousQuery||undefined}:{}),
      ...(feedbackAvailable?{use_feedback:useFeedback}:{}),
    };
    try {
      const value=fileOptions
        ? await streamFileSearch(body,controller.signal,snapshot=>{if(id===request.current)setProgress(snapshot);})
        : await apiPost<SearchResponse>(endpoint+'/query',body,120000,controller.signal);
      if(id===request.current){
        setResult(value);setProgress(null);setLastQuery([previousQuery,query.trim()].filter(Boolean).join('；').slice(-600));
      }
    }
    catch(e){if(id===request.current){if(access.aborted)setProgress(null);setError(errorText(e));}}
    finally{if(id===request.current){activeSearch.current=null;setBusy(false);}}
  }
  async function change(path:string, body:unknown, message:string) {
    setChanging(true);setError('');setNotice('');
    try {const value=await apiPost<{cancelled?:boolean}>(endpoint+path,body,130000);await refresh();if(!value.cancelled)setNotice(message);if(!path.startsWith('/files/'))invalidateSearch();}
    catch(e){setError(errorText(e));}finally{setChanging(false);}
  }
  async function preview(hit:SearchHit) {
    const id=++previewRequest.current;setSelected(hit);setDetail(null);setPreviewError('');dialog.current?.showModal();
    try {const value=await apiGet<SearchDetail>(`${endpoint}/${hit.kind==='file'?'files':'content'}/${encodeURIComponent(hit.id)}`);if(id===previewRequest.current)setDetail(value);}
    catch(e){if(id===previewRequest.current)setPreviewError(errorText(e));}
  }
  async function openOriginal() {
    if(!selected)return;
    if(selected.locator?.app==='codex'&&selected.locator.session_id){
      setPreviewError('');
      if(onOpenCodex){
        if(!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(selected.locator.session_id)){setPreviewError(uiText('原会话标识无效。'));return;}
        dialog.current?.close();onOpenCodex(selected.locator.session_id);return;
      }
      try {const value=await apiPost<{message:string}>('/api/apps/codex/open',{sessionId:selected.locator.session_id},30000);setNotice(value.message);dialog.current?.close();}
      catch(e){setPreviewError(errorText(e));}
    } else {dialog.current?.close();onOpenButler?.(selected.locator?.namespace==='smart-task'?'orchestration':selected.kind==='task'?'tasks':'chat');}
  }
  const indexOffline=status?.file_search?.index===false;
  const fileReport=result?.file_search;
  const sourceLabel=(fileReport?.backend ?? fileOptions?.backend)==='butler-index' ? uiText('云舱文件索引') : uiText('系统文件索引');
  const displayed=result?.results??progress?.results;
  const round=fileReport?.feedback?.retained_round??fileReport?.feedback?.rounds.at(-1)?.round??progress?.round;
  const clues=fileReport?.terms??fileReport?.variants;
  const syncing=!!status?.knowledge.state.running||!!status?.scan.running;
  return <section className="unified-search" aria-label={filesOnly?uiText('本机文件查找'):uiText('统一搜索')}>
    <div className="unified-search-heading"><span className="unified-search-mark"><Icon name="search" size={26}/></span><div><h2>{filesOnly?uiText('查找本机文件'):uiText('统一搜索')}</h2><p>{filesOnly?uiText('输入记得的题名、正文片段或作者，可混用中文、英文和符号。'):uiText('用一句话，查找文件、讨论过的内容和任务记录。')}</p></div></div>
    {previousQuery&&<div className="unified-search-context"><span>{uiText('已有线索：')}{previousQuery}</span><button type="button" className="button" onClick={()=>{invalidateSearch();setPreviousQuery('');}}>{uiText('重新查找')}</button></div>}
    {includesFiles&&status?.file_search&&<div className="unified-search-options">
      {status.file_search.dsh&&<label><input type="checkbox" checked={useDsh} onChange={e=>{invalidateSearch();setUseDsh(e.target.checked);}}/>{uiText(' DSH 扩展中英文线索（发送查询文字）')}</label>}
      {feedbackAvailable&&<label><input type="checkbox" checked={useFeedback} onChange={e=>{invalidateSearch();setUseFeedback(e.target.checked);}}/>{uiText(' 自动评估并再搜（发送查询、检索词和匿名命中情况）')}</label>}
      {status.file_search.spotlight&&<label><input type="checkbox" checked={useSpotlight} onChange={e=>{invalidateSearch();setUseSpotlight(e.target.checked);}}/> {sourceLabel}{uiText(' 搜索本机文稿、下载和桌面')}</label>}
    </div>}
    <form className="unified-search-form"  onSubmit={e=>{e.preventDefault();void search();}}>
      <label className="sr-only" htmlFor={queryId}>{uiText('描述要找的内容')}</label>
      <input id={queryId} maxLength={600} value={query} onChange={e=>{if(busy)invalidateSearch();setQuery(e.target.value);}} placeholder={previousQuery?uiText('补充一条线索'):filesOnly?uiText('描述要找的文件'):uiText('描述要找的文件、对话或任务')}/>
      <button className="button primary" disabled={busy||!query.trim()||!status}>{busy?uiText('正在查找…'):uiText('查找')}</button>
      {busy&&<button type="button" className="button" onClick={invalidateSearch}>{uiText('停止查找')}</button>}
    </form>
    {!filesOnly&&<div className="unified-search-filters" aria-label={uiText('来源筛选')}>{(Object.keys(names) as SearchKind[]).map(kind=><button key={kind} className="button" aria-pressed={source===kind} onClick={()=>{invalidateSearch();setSource(kind);setPreviousQuery('');}}>{names[kind]}</button>)}
      {source==='task'&&<select aria-label={uiText('任务状态')} value={taskStatus} onChange={e=>{invalidateSearch();setTaskStatus(e.target.value);}}><option value="">{uiText('全部状态')}</option>{Object.entries(states).filter(([key])=>key!=='handoff').map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>}
    </div>}
    {error&&<div className="inline-error" role="alert">{uiText(error)}<button className="button" onClick={()=>void refresh().then(()=>setError('')).catch(e=>setError(errorText(e)))}>{uiText('重试连接')}</button></div>}
    {notice&&<p role="status">{uiText(notice)}</p>}
    {indexOffline&&<p role="status">{uiText('独立索引服务未连接。可用来源将继续返回候选。')}</p>}
    <details className="unified-search-sources" open={!filesOnly&&!status?.knowledge.enabled}>
      <summary>{uiText('搜索范围 · ')}{status?(filesOnly?uiText('{0} 个独立索引文件', status.stats.files):uiText('{0} 个已索引文件 / {1} 个对话 / {2} 个任务', status.stats.files, status.knowledge.counts.conversation??0, status.knowledge.counts.task??0)):uiText('正在连接')}{syncing?uiText(' · 同步中'):''}</summary>
      <p>{filesOnly?uiText('独立文件索引覆盖下列文件夹。{0} 的范围由上方开关控制。', sourceLabel):uiText('文件和内容索引保存在本机。对话与任务采用接口快照，下方显示同步时间。')}</p>
      <div className="unified-search-actions"><button className="button" disabled={changing||syncing||!status||indexOffline} onClick={()=>void change('/choose-folder',{},'目录已加入，正在建立文件索引。')}>{uiText('选择文件夹')}</button><button className="button" disabled={changing||syncing||!status||indexOffline} onClick={()=>void change('/sync',{},'已请求刷新索引。')}>{syncing?uiText('正在同步…'):uiText('刷新索引')}</button></div>
      {status?.roots.map(root=><p className="unified-search-path" key={root.id}>{root.path}</p>)}
      {!filesOnly&&<><label className="unified-search-option"><input type="checkbox" checked={includeCodex} disabled={changing||syncing} onChange={e=>setIncludeCodex(e.target.checked)}/>{uiText(' 同时索引最近 20 个 Codex 会话的用户和助手消息')}</label>
      <div className="unified-search-actions"><button className="button" disabled={changing||syncing||!status||indexOffline} onClick={()=>void change('/connection',{enabled:true,include_codex:includeCodex},'已连接云舱，正在同步对话与任务。')}>{status?.knowledge.enabled?uiText('保存来源并同步'):uiText('连接云舱对话与任务')}</button>{status?.knowledge.enabled&&<button className="button" disabled={changing||syncing} onClick={()=>void change('/connection',{enabled:false,include_codex:false},'已断开并清除对话与任务的搜索索引。')}>{uiText('断开并清除内容索引')}</button>}</div>
      {status?.knowledge.sources.map(s=><p key={s.id}>{s.coverage}<br/><small>{date(s.last_sync)}{s.error?' · '+s.error:''}</small></p>)}
      {status?.knowledge.state.error&&<p role="alert">{uiText(status.knowledge.state.error)}</p>}
      <small>{status?.settings.share_content_snippets?uiText('独立索引已获准将候选对话片段交给 DeepSeek 复核。'):uiText('独立索引在本机处理对话和任务原文。')}</small></>}
    </details>
    {includesFiles&&status?.settings.deepseek_configured&&<p className="unified-search-warning">{uiText('独立索引也已配置 DeepSeek，会按其设置处理查询。')}</p>}
    <div aria-live="polite">{result&&<><p className="unified-search-count">{fileIndexText(result.message)} <small>{result.results.length}{uiText(' 个候选 · ')}{result.duration_ms} ms</small></p>{result.warnings.map(w=><p key={w} className="unified-search-warning">{fileIndexText(w)}</p>)}</>}
      {progress&&<p className="unified-search-count">{!busy?uiText('搜索中断'):progress.stage==='local'?uiText('按原始线索查找'):progress.stage==='round'?uiText('第 {0} 轮排序已返回', progress.round):uiText('第 {0} 轮正在核验候选', progress.round)} · {progress.results.length}{uiText(' 个候选')}</p>}
    </div>
    {fileReport&&<div className="unified-search-context">
      {fileReport.coverage&&<span>{coverageText(fileReport.coverage,sourceLabel)}</span>}
      {clues&&clues.length>0&&<span>{fileReport.planner==='dsh'?uiText('DSH 参与检索'):uiText('本机检索')} · {clues.join(' · ')}</span>}
      <button type="button" className="button" onClick={()=>{setPreviousQuery(lastQuery);setQuery('');}}>{uiText('补充线索')}</button>
    </div>}
    {fileReport?.feedback&&<FeedbackRounds feedback={fileReport.feedback} sourceLabel={sourceLabel}/>}
    <div className="unified-search-results" data-search-stage={result?'complete':progress?.stage} data-search-round={round}>{displayed?.map(hit=><article key={hit.id} className="unified-search-hit"><div className="unified-search-meta"><span>{names[hit.kind]}</span><span>{hit.source==='Spotlight' ? sourceLabel : hit.source}</span>{hit.kind==='task'&&<span>{states[hit.status]??hit.status}</span>}<time>{date(hit.mtime)}</time></div><h3><button onClick={()=>void preview(hit)}>{hit.name}</button></h3><p className="unified-search-snippet">{hit.snippet}</p>{hit.qualifier_verification&&<p>{hit.qualifier_verification.evidence}</p>}<small>{fileIndexText(hit.label)} · {Array.from(new Set(hit.reasons.map(fileIndexText))).join('；')}</small>{hit.path&&<p className="unified-search-path">{hit.path}</p>}<div className="unified-search-actions"><button className="button" onClick={()=>void preview(hit)}>{uiText('查看原文')}</button>{hit.kind==='file'&&<><button className="button" disabled={changing} onClick={()=>void change(`/files/${hit.id}/reveal`,{},'已请求在文件管理器中定位。')}>{uiText('在文件管理器中定位')}</button><button className="button" disabled={changing} onClick={()=>void change(`/files/${hit.id}/open`,{},'已请求打开文件。')}>{uiText('打开')}</button></>}</div></article>)}</div>
    {!displayed&&!busy&&<p className="unified-search-empty">{filesOnly?uiText('可以先输入主题，再用作者、文件名的一部分或正文原词缩小范围。'):uiText('试试描述一个主题、文件中的一句话，或任务目标。选择来源可以缩小范围。')}</p>}
    <dialog ref={dialog} className="unified-search-dialog" onClose={()=>{previewRequest.current++;setSelected(null);}}><div className="unified-search-dialog-head"><h2>{selected?.name}</h2><button className="icon-button" aria-label={uiText('关闭原文')} onClick={()=>dialog.current?.close()}><Icon name="close"/></button></div>{previewError?<p role="alert">{uiText(previewError)}</p>:!detail?<p>{uiText('正在读取原文…')}</p>:<><p className="unified-search-path">{detail.path??uiText('索引快照 · {0}', date(detail.last_sync))}</p>{detail.chunks.map((chunk,i)=><div key={i} className={`unified-search-chunk${chunk.ref&&chunk.ref===selected?.message_ref?' is-match':''}`}><small>{chunk.label}{chunk.timestamp?' · '+date(chunk.timestamp):''}{chunk.ref&&chunk.ref===selected?.message_ref?uiText(' · 命中消息'):''}</small><p>{chunk.text}</p></div>)}{detail.limited&&<p>{uiText('预览已截断，请打开原文查看完整内容。')}</p>}{selected?.kind!=='file'&&<button className="button" onClick={()=>void openOriginal()}>{selected?.locator?.app==='codex'?(onOpenCodex?uiText('在云舱中打开原会话'):uiText('在 Codex 中打开原会话')):uiText('打开管家记录')}</button>}</>}</dialog>
  </section>;
}
