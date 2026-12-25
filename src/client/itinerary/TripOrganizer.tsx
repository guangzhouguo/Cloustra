import {uiText} from '../language';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {apiPost,captureAccessCheck,errorText,getAccessSignal} from '../api';
import type {Itinerary,ItineraryChange,TripEntry} from '../../shared/itinerary';
import {cancelledTrip,categoryOf,countOrders,matchesHistory,orderedTrips,type AssistantResult,type HistoryQuery} from '../../shared/trip-history';
import {EntryEvidence,localDate} from './TripHistory';

type Proposal=Extract<AssistantResult,{mode:'organize'}>;
export function TripOrganizer({data,ready,active,change,search,onReview}:{data:Itinerary;ready:boolean;active:boolean;change:(change:ItineraryChange)=>Promise<Itinerary>;search:(query:HistoryQuery)=>void;onReview:(year:string,result:Proposal)=>void}){
  const [year,setYear]=useState(data.lastReview?.year??''),[question,setQuestion]=useState(''),[result,setResult]=useState<Proposal|null>(data.lastReview?.proposal??null);
  const [query,setQuery]=useState<HistoryQuery|null>(null),[notice,setNotice]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [picked,setPicked]=useState<string[]>([]),[name,setName]=useState('');
  const request=useRef<AbortController|null>(null);
  useEffect(()=>{if(!active)request.current?.abort();return ()=>request.current?.abort();},[active]);
  const indexed=new Map(data.entries.map(e=>[e.id,e]));
  const assigned=new Set([...(data.independent??[]),...(data.groups?.flatMap(g=>g.entryIds)??[])]);
  const review=(result?.reviewIds??[]).filter(id=>!assigned.has(id)&&indexed.has(id));
  const suggestions=(result?.suggestions??[]).filter(group=>group.entries.every(e=>!assigned.has(e.id)&&indexed.get(e.id)?.updatedAt===e.updatedAt));
  const disabled=!ready||!active||busy;
  function rows(entries:TripEntry[]){
    return <ul className="trip-proof-list">{orderedTrips(entries,'asc').map(e=><li key={e.id}>
      <span>{e.start||uiText('日期待核对')}{e.end&&e.end!==e.start?uiText(' 至 ')+e.end:''} · {e.title}</span>
      <small>{[categoryOf(e),e.booking?.status].filter(Boolean).join(' · ')}</small>
      <EntryEvidence entry={e} source={data.sources.find(s=>s.id===e.sourceId)?.name??uiText('来源记录')}/>
    </li>)}</ul>;
  }
  const getRows=(ids:string[])=>ids.map(id=>indexed.get(id)).filter((e):e is TripEntry=>!!e);
  async function ask(mode:'organize'|'search',offset=0){
    if(disabled||request.current)return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]),check=captureAccessCheck(signal);
    request.current=controller;setBusy(true);setError('');setNotice('');
    try{
      const requestId=crypto.randomUUID();
      const value=await apiPost<AssistantResult>('/api/itinerary/assistant',mode==='search'?{mode,requestId,question,today:localDate()}:{mode,requestId,year,offset},105000,signal);
      check();
      if(value.mode==='search')setQuery(value.query);
      else if(value.mode==='organize'){setResult(value);onReview(year,value);setPicked([]);setName('');}
    }catch(reason){if(!signal.aborted)setError(errorText(reason));}
    finally{request.current=null;setBusy(false);}
  }
  async function save(edit:ItineraryChange,text:string){
    if(disabled)return;
    setBusy(true);setError('');setNotice('');
    try{await change(edit);setNotice(text);setPicked([]);}catch(reason){setError(errorText(reason));}
    finally{setBusy(false);}
  }
  function submit(e:FormEvent){e.preventDefault();if(question.trim())void ask('search');}
  const hits=query?data.entries.filter(e=>matchesHistory(e,query)):[];
  const independent=getRows(data.independent??[]);
  return <section className="trip-editor trip-paper trip-organizer" aria-label={uiText('小舱整理')}>
    <header className="trip-section-heading"><h2>{uiText('小舱整理')}</h2></header>
    <div className="trip-organizer-section"><h3>{uiText('把相关订单整理成旅行')}</h3>
      <p className="trip-hint">{uiText('小舱会核对所选范围的标题、地点、日期、类型和状态。你可以查看引用的原单，再决定是否归组。')}</p>
      <div className="trip-actions"><label>{uiText('整理年份 ')}<select aria-label={uiText('整理年份')} disabled={busy} value={year} onChange={e=>{setYear(e.target.value);setResult(null);setPicked([]);}}>
        <option value="">{uiText('全部年份')}</option>{[...new Set(data.entries.map(e=>e.start.slice(0,4)).filter(Boolean))].sort().reverse().map(y=><option key={y}>{y}</option>)}</select></label>
        <button className="button primary" disabled={disabled||!data.entries.length} onClick={()=>void ask('organize')}>{uiText('让小舱整理')}</button></div>
      {result&&<p className="trip-hint">{result.total?uiText('本批核对范围为可归组记录的第 ')+(result.offset+1)+uiText(' 至 ')+(result.offset+result.scanned)+uiText(' 条，共 ')+result.total+uiText(' 条。'):uiText('当前范围没有可归组的记录。')}
        {!suggestions.length&&!review.length&&uiText(' 本批没有新的归组建议。')}</p>}
      {suggestions.map(group=><article className="trip-proposal" key={group.entries.map(e=>e.id).join(',')}><h4>{group.title}</h4>
        {group.reason&&<p className="trip-hint">{uiText('小舱的归组依据 · ')}{uiText(group.reason)}</p>}
        {rows(getRows(group.entries.map(e=>e.id)))}
        <div className="trip-actions"><button className="button primary" disabled={disabled} onClick={()=>void save({kind:'group',title:group.title,entries:group.entries},'已采纳，可在「已归组旅行」中查看或撤销。')}>{uiText('采纳归组')}</button>
          <button className="trip-text" disabled={disabled} onClick={()=>void save({kind:'keep-separate',entries:group.entries},'已单独保留这些订单。')}>{uiText('单独保留')}</button></div>
      </article>)}
      {review.length>0&&<div className="trip-proposal"><h4>{uiText('归属待核对')}</h4>
        {getRows(review).map(e=><div key={e.id}><label><input type="checkbox" checked={picked.includes(e.id)} onChange={v=>setPicked(p=>v.target.checked?[...p,e.id]:p.filter(id=>id!==e.id))}/> {e.start} · {e.title} · {e.booking?.status}</label><EntryEvidence entry={e} source={data.sources.find(s=>s.id===e.sourceId)?.name??uiText('来源记录')}/></div>)}
        <label>{uiText('旅行名称 ')}<input value={name} maxLength={80} onChange={e=>setName(e.target.value)}/></label>
        <div className="trip-actions"><button className="button" disabled={disabled||picked.length<2||!name.trim()} onClick={()=>void save({kind:'group',title:name,entries:getRows(picked).map(({id,updatedAt})=>({id,updatedAt}))},'已按你的选择归组。')}>{uiText('归入同一趟旅行')}</button>
          <button className="trip-text" disabled={disabled||!picked.length} onClick={()=>void save({kind:'keep-separate',entries:getRows(picked).map(({id,updatedAt})=>({id,updatedAt}))},'已保存单独保留的选择。')}>{uiText('选中订单单独保留')}</button></div></div>}
      {result&&result.offset+result.scanned<result.total&&<button className="button" disabled={disabled} onClick={()=>void ask('organize',result.offset+result.scanned)}>{uiText('整理下一批')}</button>}
    </div>
    <div className="trip-organizer-section"><h3>{uiText('查我的历史')}</h3>
      <form className="trip-actions" onSubmit={submit}><label className="trip-ask">{uiText('用一句话查订单')}<input value={question} onChange={e=>{setQuestion(e.target.value);setQuery(null);}} maxLength={350} placeholder={uiText('去年有哪些成都酒店订单？哪些退了？')}/></label><button className="button" disabled={disabled||!question.trim()}>{uiText('查询')}</button></form>
      {query&&<div className="trip-proposal"><p>{[query.year,query.category,query.term,query.status==='cancelled'?'取消或退款':query.status==='other'?'排除取消及退款':''].filter(Boolean).join(' · ')||uiText('全部历史')}</p>
        <p>{hits.length}{uiText(' 条来源记录')}{hits.every(e=>!e.booking||!!e.booking.orderKey)&&uiText('，共 ')+countOrders(hits)+uiText(' 笔')}{uiText('，其中 ')}{hits.filter(cancelledTrip).length}{uiText(' 条为取消或退款。')}</p>
        {rows(hits.slice(0,5))}<button className="trip-text" onClick={()=>search(query)}>{uiText('在历史中查看全部结果')}</button></div>}
    </div>
    <div className="trip-organizer-section"><h3>{uiText('已归组旅行')}</h3>
      {!data.groups?.length&&<p className="trip-hint">{uiText('采纳的旅行会保存在这里。')}</p>}
      {data.groups?.map(group=><details className="trip-saved-group" key={group.id}><summary>{group.title} · {group.entryIds.length}{uiText(' 条记录')}</summary>{rows(getRows(group.entryIds))}
        <button className="trip-text" disabled={disabled} onClick={()=>void save({kind:'ungroup',id:group.id},'已撤销归组，原始订单均已保留。')}>{uiText('撤销归组')}</button></details>)}
      {!!independent.length&&<details className="trip-saved-group"><summary>{uiText('已单独保留 · ')}{independent.length}{uiText(' 条记录')}</summary>{independent.map(e=><p key={e.id}>{e.title} <button className="trip-text" disabled={disabled} onClick={()=>void save({kind:'reconsider',id:e.id},'此订单可以重新参与整理。')}>{uiText('重新参与整理')}</button></p>)}</details>}
    </div>
    {busy&&<p role="status">{uiText('正在处理…')}</p>}{notice&&<p role="status">{uiText(notice)}</p>}{error&&<p role="alert">{uiText(error)}</p>}
  </section>;
}
