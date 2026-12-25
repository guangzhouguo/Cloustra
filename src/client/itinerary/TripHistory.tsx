import {uiText,interfaceLanguage} from '../language';
import {useState} from 'react';
import {Icon} from '../icons';
import {tripCategories,type Itinerary,type TripEntry} from '../../shared/itinerary';
import {allHistory,groupableTrip,cancelledTrip,categoryOf,matchesHistory,orderedTrips,type HistoryQuery} from '../../shared/trip-history';

const dateLabel=()=>new Intl.DateTimeFormat(interfaceLanguage(),{year:'numeric',month:'long',day:'numeric',weekday:'short',timeZone:'UTC'});
export function localDate(){
  const d=new Date();
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
export function EntryEvidence({entry,source}:{entry:TripEntry;source:string}){
  return <details className="trip-evidence"><summary>{uiText('查看来源记录')}</summary>
    {entry.booking?.webTitle&&<p>{source}{uiText('网页 · ')}{entry.booking.webTitle} · {entry.booking.webPeriod||uiText('来源未提供日期')} · {entry.booking.webStatus}</p>}
    {entry.booking?.sourceTitle&&<p>{source}{uiText('导出表 · ')}{entry.booking.sourceTitle} · {entry.booking.sourcePeriod||uiText('来源未提供日期')} · {entry.booking.fileStatus}</p>}
    {!entry.booking?.sourceTitle&&!entry.booking?.webTitle&&<p>{source} · {entry.title} · {[entry.start,entry.time,entry.end,entry.booking?.endTime,entry.booking?.status].filter(Boolean).join(' · ')||uiText('来源未提供日期')}</p>}
    {entry.booking?.extra&&<p>{entry.booking.extra}</p>}
  </details>;
}
type Props={data:Itinerary;loaded:boolean;ready:boolean;disabled:boolean;query:HistoryQuery;onQuery:(query:HistoryQuery)=>void;onPlan?:(entry:TripEntry)=>void;onRemove?:(entry:TripEntry)=>void;onRefresh?:()=>void};
export function TripHistory({data,loaded,ready,disabled,query,onQuery,onPlan,onRemove,onRefresh}:Props){
  const [upcoming,setUpcoming]=useState(false),[sort,setSort]=useState<'asc'|'desc'>('desc'),[status,setStatus]=useState('');
  const years=[...new Set(data.entries.map(e=>e.start.slice(0,4)).filter(Boolean))].sort().reverse();
  const statuses=[...new Set(data.entries.map(e=>e.booking?.status).filter((v):v is string=>!!v))].sort();
  const today=localDate();
  const entries=orderedTrips(data.entries.filter(e=>matchesHistory(e,query)&&(!status||e.booking?.status===status)
    &&(!upcoming||((e.end||e.start)>=today&&!cancelledTrip(e)&&!e.booking?.validity&&categoryOf(e)!=='保险'))),sort);
  const groups=new Map<string,TripEntry[]>();
  for(const entry of entries){const items=groups.get(entry.start)??[];items.push(entry);groups.set(entry.start,items);}
  const tripNames=new Map(data.groups?.flatMap(g=>g.entryIds.map(id=>[id,g.title] as const)));
  const narrowed=upcoming||status||query.year||query.category||query.term||query.status!=='all';
  function reset(){onQuery({...allHistory});setUpcoming(false);setStatus('');}
  return <section className="trip-list trip-paper" aria-label={uiText('行程时间线')}>
    <header className="trip-section-heading"><h2>{uiText('历史记录')}</h2><div role="group" aria-label={uiText('筛选行程')} className="trip-filter">
      <button aria-pressed={!upcoming} onClick={()=>setUpcoming(false)}>{uiText('全部')}</button><button aria-pressed={upcoming} onClick={()=>setUpcoming(true)}>{uiText('待出行')}</button></div></header>
    <div className="trip-toolbar">
      <label className="trip-search">{uiText('地点或关键词')}<input type="search" value={query.term} placeholder={uiText('搜索城市、酒店、车次或航班')} onChange={e=>onQuery({...query,term:e.target.value})}/></label>
      <label>{uiText('年份')}<select aria-label={uiText('年份')} value={query.year} onChange={e=>onQuery({...query,year:e.target.value})}><option value="">{uiText('全部年份')}</option>
        {query.year&&query.year!=='待核对'&&!years.includes(query.year)&&<option>{query.year}</option>}{years.map(y=><option key={y}>{y}</option>)}<option value="待核对">{uiText('待核对')}</option></select></label>
      <label>{uiText('类型')}<select aria-label={uiText('类型')} value={query.category} onChange={e=>onQuery({...query,category:e.target.value as HistoryQuery['category']})}><option value="">{uiText('全部类型')}</option>
        {tripCategories.map(c=><option key={c} value={c}>{uiText(c)}</option>)}</select></label>
      <label>{uiText('状态')}<select aria-label={uiText('状态')} value={status?'raw:'+status:query.status} onChange={e=>{const v=e.target.value;setStatus(v.startsWith('raw:')?v.slice(4):'');onQuery({...query,status:v.startsWith('raw:')?'all':v as HistoryQuery['status']});}}>
        <option value="all">{uiText('全部状态')}</option><option value="cancelled">{uiText('取消或退款')}</option><option value="other">{uiText('排除取消及退款')}</option>
        {statuses.map(s=><option value={'raw:'+s} key={s}>{s}</option>)}</select></label>
      <label>{uiText('排列')}<select aria-label={uiText('排列')} value={sort} onChange={e=>setSort(e.target.value as 'asc'|'desc')}><option value="desc">{uiText('日期从近到远')}</option><option value="asc">{uiText('日期从远到近')}</option></select></label>
    </div>
    {loaded&&<p className="trip-result">{entries.length}{uiText(' 条记录')}{onRefresh&&<button className="trip-text" disabled={!ready} onClick={onRefresh}>{uiText('刷新历史')}</button>}{narrowed&&<button className="trip-text" onClick={reset}>{uiText('清除筛选')}</button>}</p>}
    {entries.length?<div className="trip-timeline">{Array.from(groups,([date,items])=><section key={date} className="trip-day">
      <h3>{date?<time dateTime={date}>{dateLabel().format(new Date(date+'T12:00:00Z'))}</time>:uiText('日期待核对')}</h3>
      {items.map(entry=><article key={entry.id} className="trip-ticket">
        <div className="trip-ticket-time">{entry.booking?.validity?uiText('有效期'):entry.time||uiText('时间未提供')}</div>
        <div className="trip-ticket-body"><h4>{entry.title}</h4><small>{[uiText(categoryOf(entry)),entry.booking?.service,entry.booking?.status,tripNames.get(entry.id)].filter(Boolean).join(' · ')}</small>
          {entry.location&&<p>{entry.location}</p>}{(entry.end||entry.booking?.endTime)&&<p>{uiText('至 ')}{[entry.end,entry.booking?.endTime].filter(Boolean).join(' ')}</p>}
          {onPlan&&groupableTrip(entry)&&<button className="trip-text" disabled={disabled} onClick={()=>onPlan(entry)}>{uiText('据此规划')}</button>}
          <EntryEvidence entry={entry} source={data.sources.find(s=>s.id===entry.sourceId)?.name??uiText('已归档来源')}/></div>
        {onRemove&&<button className="trip-text" disabled={disabled} aria-label={uiText('移除行程 ')+entry.title} onClick={()=>onRemove(entry)}>{uiText('移除')}</button>}
      </article>)}</section>)}</div>:<div className="trip-empty"><Icon name="itinerary" size={29}/>
      <h3>{!loaded?(ready?uiText('正在读取行程'):uiText('行程暂不可用')):narrowed?uiText('没有符合条件的记录'):uiText('还没有行程')}</h3>
      {loaded&&!narrowed&&onRemove&&<p>{uiText('点「同步携程」导入网页订单或官方历史导出表。')}</p>}</div>}
  </section>;
}
