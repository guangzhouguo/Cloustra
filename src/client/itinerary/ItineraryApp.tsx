import {uiText} from '../language';
import {lazy,Suspense,useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {apiGet,apiPost,ApiResponseError,captureAccessCheck,errorText} from '../api';
import {Icon} from '../icons';
import {tripSources,tripWebsite,type Itinerary,type ItineraryChange,type TripEntry,type TripSource} from '../../shared/itinerary';
import {TripImport} from './TripImport';
import {CtripReview} from './CtripReview';
import type {CtripImport} from './ctrip-orders';
import {canReadTripSite} from './web-pages';
import {allHistory,type HistoryQuery} from '../../shared/trip-history';
import {TripHistory,localDate} from './TripHistory';
import {TripDevices} from './TripDevices';
import {planTitle,schedulePlan,ticketMode,type TripPlan} from '../../shared/trip-plan';
import {blankPlan,fromOrder} from './planning';
import TripOverview,{TripBanner} from './TripOverview';
import {prepareSplitMarks} from './TripBooking';
import './itinerary.css';
import './trip-planning.css';

const TripPlanner=lazy(()=>import('./TripPlanner'));
const QuickQuotes=lazy(()=>import('./QuickQuotes'));
const TripQuotes=lazy(()=>import('./TripQuotes'));

const CityCollections=lazy(()=>import('../collections/CollectionsApp'));
const CtripSync=lazy(()=>import('./CtripSync').then(m=>({default:m.CtripSync})));
const TripOrganizer=lazy(()=>import('./TripOrganizer').then(m=>({default:m.TripOrganizer})));
const TripWebsite=lazy(()=>import('./TripWebsite'));
function firstQuote(p?:TripPlan){
  if(!p)return -1;
  const ready=p.legs.findIndex(l=>!l.entry&&(ticketMode(l.mode)||l.mode==='住宿'&&l.lodging));
  return ready>=0?ready:Math.max(0,p.legs.findIndex(l=>!l.entry&&!['步行','公交','自驾'].includes(l.mode)));
}
type Editor={source:TripSource;text?:string;title?:string};
const initialState:Itinerary={revision:0,sources:[...tripSources],entries:[]};
export default function ItineraryApp({ready,active,onBack}:{ready:boolean;active:boolean;onBack:()=>void}){
  const [data,setData]=useState(initialState),[loaded,setLoaded]=useState(false);
  const [page,setPage]=useState<'overview'|'plan'|'quotes'|'history'|'sync'|'organize'|'cities'>('overview'),[query,setQuery]=useState<HistoryQuery>({...allHistory});
  const [planId,setPlanId]=useState(''),[draft,setDraft]=useState<TripPlan>(),[quoteIndex,setQuoteIndex]=useState(0);
  const [favorite,setFavorite]=useState(''),[searchOnOpen,setSearchOnOpen]=useState(false);
  const [editor,setEditor]=useState<Editor|null>(null);
  const [batch,setBatch]=useState<CtripImport|null>(null);
  const [site,setSite]=useState<{source:TripSource;readFirst:boolean}|null>(null),[adding,setAdding]=useState(false);
  const [name,setName]=useState(''),[url,setUrl]=useState(''),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
  const root=useRef<HTMLElement>(null);
  useEffect(()=>{root.current?.scrollTo(0,0);},[page,quoteIndex,planId]);
  const lock=useRef(false),request=useRef<{signature:string;id:string}|null>(null);
  const read=useRef(0),currentArchive=useRef<string|undefined>(undefined);
  const resetArchive=useCallback(()=>{
    setPlanId('');setDraft(undefined);setQuoteIndex(0);setFavorite('');
    setQuery({...allHistory});setPage('overview');setEditor(null);setBatch(null);setSite(null);
    setAdding(false);setName('');setUrl('');setNotice('');request.current=null;
  },[]);
  const accept=useCallback((value:Itinerary)=>{
    if(currentArchive.current!==undefined&&currentArchive.current!==value.archive)resetArchive();
    currentArchive.current=value.archive;
    setData(old=>value.archive!==old.archive||value.revision>=old.revision?value:old);
  },[resetArchive]);
  useEffect(()=>{
    if(!active||!ready)return;
    const abort=new AbortController();
    function refresh(){
      const generation=++read.current;
      void apiGet<Itinerary>('/api/itinerary',abort.signal).then(value=>{
        if(!abort.signal.aborted&&read.current===generation){accept(value);setLoaded(true);setError('');}
      }).catch(reason=>{if(!abort.signal.aborted&&read.current===generation)setError(reason instanceof ApiResponseError&&reason.status===404?'请更新所选主机以保存和读取行程。':errorText(reason));});
    }
    const foreground=()=>{if(!document.hidden)refresh();};
    refresh();window.addEventListener('focus',foreground);document.addEventListener('visibilitychange',foreground);
    return ()=>{abort.abort();window.removeEventListener('focus',foreground);document.removeEventListener('visibilitychange',foreground);};
  },[active,ready,accept,reload]);
  const shared=data.access==='shared';
  function switchArchive(){
    ++read.current;resetArchive();setData(initialState);setLoaded(false);setReload(v=>v+1);
  }
  async function change(value:ItineraryChange){
    if(lock.current)throw Error('请等待本次保存完成。');
    const check=captureAccessCheck();
    const signature=JSON.stringify(value);
    if(request.current?.signature!==signature)request.current={signature,id:crypto.randomUUID()};
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      const state=await apiPost<Itinerary>('/api/itinerary',{requestId:request.current.id,change:value});
      check();++read.current;accept(state);request.current=null;return state;
    }finally{lock.current=false;setBusy(false);}
  }
  const available=ready&&loaded&&!busy&&!shared;
  function edit(source:TripSource,text?:string,title?:string){setEditor({source,text,title});setAdding(false);setNotice('');setError('');}
  function reviewCtrip(value:CtripImport){setBatch(value);setSite(null);setEditor(null);setError('');setNotice('');}
  async function add(event:FormEvent){
    event.preventDefault();
    const normalized=tripWebsite(url);
    if(!normalized){setError('请输入有效的 HTTP 或 HTTPS 网址。');return;}
    try{await change({kind:'source',name,url:normalized});setName('');setUrl('');setAdding(false);setNotice('来源已保存。');}
    catch(reason){setError(errorText(reason));}
  }
  async function remove(entry:TripEntry){
    if(!window.confirm(uiText('从我的行程移除「{0}」？',entry.title)))return;
    try{await change({kind:'remove',id:entry.id});setNotice('行程已移除。');}catch(reason){setError(errorText(reason));}
  }
  async function archive(source:TripSource){
    if(!window.confirm(uiText('移除来源「{0}」？已导入的行程会保留。',source.name)))return;
    try{await change({kind:'archive',sourceId:source.id});setNotice('来源已移除。');}catch(reason){setError(errorText(reason));}
  }
  const capable=!!data.archive&&!!data.plans&&!shared;
  const plan=data.plans?.find(p=>p.id===planId)??data.plans?.[0];
  const showHistory=shared||page==='history'||(page==='overview'&&!plan);
  const segment=plan?.legs[quoteIndex],row=plan&&schedulePlan(plan).rows[quoteIndex];
  function start(initial=blankPlan(localDate()),place='',lookup=false){
    setSearchOnOpen(lookup);
    setDraft(initial);setFavorite(place);setPage('plan');setNotice('');setError('');
  }
  function overview(){setPage('overview');setDraft(undefined);setFavorite('');setNotice('');}
  function orders(){setPage('history');setQuery({...allHistory});setNotice('');}
  useEffect(()=>{
    if(page==='quotes'&&quoteIndex!==-1&&(!segment||planId&&planId!==plan?.id)){
      setPage('overview');setNotice('这段行程已变更，请重新选择要比较的区间。');
    }
  },[page,segment,quoteIndex,planId,plan?.id]);
  function compare(i=0){
    setPlanId(plan?.id??'');setQuoteIndex(plan?i:-1);setPage('quotes');setNotice('');
  }
  async function persist(next:TripPlan){
    if(!data.archive||!capable)throw Error('请先连接自己的行程档案。');
    await change({kind:'save-plan',archive:data.archive,plan:next});
    setPlanId(next.id);
  }
  async function drop(){
    if(!plan||!data.archive||!window.confirm(uiText('删除「{0}」和这份计划的报价？已导入的订单会保留。',planTitle(plan))))return;
    try{await change({kind:'delete-plan',archive:data.archive,id:plan.id,version:plan.version});overview();setPlanId('');}
    catch(reason){setError(errorText(reason));}
  }
  if(page==='cities')return <Suspense fallback={<p role="status">{uiText('正在打开城市收藏…')}</p>}><CityCollections active={active} ready={ready} itinerary={data} onBack={()=>setPage(plan?'overview':'history')}
    onPlan={capable?item=>start(plan&&plan.legs.length<16?plan:blankPlan(localDate()),[item.city,item.title].filter(Boolean).join(' · ').slice(0,100)):undefined}/></Suspense>;
  if(site)return <Suspense fallback={<p role="status">{uiText('正在打开来源网页…')}</p>}><TripWebsite key={site.source.id} {...site} active={active} ready={ready} onBack={()=>setSite(null)} onCtrip={reviewCtrip} onImport={(text,title)=>{edit(site.source,text,title);setSite(null);}}/></Suspense>;
  return <main ref={root} className="trip-app application-center" aria-label={uiText('我的行程')}><div className="trip-wrap">
    <header className="trip-header"><button className="trip-text trip-back" onClick={onBack}><Icon name="chevron" size={14}/>{uiText('小镇集市')}</button>
      <h1>{uiText('我的行程')}</h1></header>
    {!shared&&!editor&&!batch&&page!=='plan'&&<>
      {capable&&<nav className="tp-nav" aria-label={uiText('我的行程功能')}>
        <button aria-pressed={page==='overview'} onClick={overview}>{uiText('行程总览')}</button>
        <button aria-pressed={page==='quotes'} disabled={!plan&&!available} onClick={()=>compare(page==='quotes'?quoteIndex:firstQuote(plan))}>{uiText('比价购票')}</button>
        <button aria-pressed={page==='history'||page==='sync'||page==='organize'} onClick={orders}>{uiText('我的订单')}</button>
        <button onClick={()=>setPage('cities')}>{uiText('城市收藏')}</button>
        <button className="button primary" disabled={!available} onClick={()=>start()}><Icon name="spark" size={16}/>{uiText('智能规划')}</button>
      </nav>}
      {loaded&&!capable&&<p role="status">{uiText('请更新所选主机以启用行程规划和比价购票。')}</p>}
      {capable&&page==='overview'&&<TripBanner plan={plan} start={()=>start()}/>}
      {plan&&capable&&(page==='overview'||page==='quotes')&&(data.plans!.length>1||page==='quotes')&&<div className="tp-pick">
        {data.plans!.length>1&&<label>{uiText('切换计划')}<select value={plan.id} disabled={busy} onChange={e=>{setPlanId(e.target.value);setQuoteIndex(firstQuote(data.plans?.find(p=>p.id===e.target.value)));}}>
          {data.plans!.map(p=><option key={p.id} value={p.id}>{p.date} · {planTitle(p)}</option>)}</select></label>}
        {page==='quotes'&&<label>{uiText('比价行程段')}<select value={quoteIndex} disabled={busy} onChange={e=>setQuoteIndex(Number(e.target.value))}>
          {plan.legs.map((l,i)=><option value={i} key={i}>{i+1} · {i?plan.legs[i-1].to:plan.origin} → {l.to} · {uiText(l.mode)}{l.entry?uiText(' · 已关联'):''}</option>)}
          <option value={-1}>{uiText('临时比价 · 其他路线')}</option>
        </select></label>}
      </div>}
      {(showHistory||page==='sync'||page==='organize')&&<nav className="trip-nav" aria-label={uiText('订单管理')}>
        <button className="button primary" disabled={!available} aria-pressed={page==='sync'} onClick={()=>setPage('sync')}>{uiText('同步携程')}</button>
        <button className="button" aria-pressed={showHistory} onClick={()=>setPage('history')}>{uiText('历史记录')}</button>
        <button className="button" disabled={!loaded} aria-pressed={page==='organize'} onClick={()=>setPage('organize')}>{uiText('小舱整理')}</button>
        {!capable&&<button className="button" disabled={!loaded} onClick={()=>setPage('cities')}>{uiText('城市收藏')}</button>}</nav>}
    </>}
    {shared&&<button className="button" disabled={!loaded} onClick={()=>setPage('cities')}>{uiText('城市收藏')}</button>}
    {!ready&&<p role="status">{uiText('主机已断开，重新连接后可以更新行程。')}</p>}
    {showHistory&&loaded&&active&&ready&&<TripDevices key={(data.archive??'')+data.access} data={data} refresh={switchArchive}/>}
    {error&&<p className="trip-feedback" role="alert">{uiText(error)} <button className="trip-text" onClick={()=>setReload(v=>v+1)}>{uiText('重新读取')}</button></p>}
    {notice&&<p className="trip-feedback" role="status">{uiText(notice)}</p>}
    {batch?<CtripReview batch={batch} ready={ready} onClose={()=>setBatch(null)} onSave={async items=>{await change({kind:'import-ctrip',items});}}
      onComplete={()=>{setNotice('已核对保存 '+batch.items.length+' 条携程记录。');setBatch(null);setPage('history');setQuery({...allHistory});}}/>:
    editor?<TripImport key={editor.source.id} source={editor.source} onCtrip={reviewCtrip} onCtripHistory={()=>setSite({source:editor.source,readFirst:false})} initialText={editor.text} initialTitle={editor.title} saving={busy} ready={ready}
      onClose={()=>setEditor(null)} onSave={async(fields,importKey)=>{await change({kind:'save',sourceId:editor.source.id,fields,importKey});setEditor(null);setPage('history');setQuery({...allHistory});setNotice('行程已保存。');}}/>:
    page==='plan'&&draft&&capable?<Suspense fallback={<p role="status">{uiText('正在打开规划…')}</p>}><TripPlanner key={draft.id} initial={draft} favorite={favorite} searchOnOpen={searchOnOpen}
      data={data} ready={available} active={active} close={overview} save={async next=>{await persist(next);overview();}}/></Suspense>:
    page==='quotes'&&capable&&quoteIndex===-1?<Suspense fallback={<p role="status">{uiText('正在打开比价…')}</p>}>
      <QuickQuotes key={data.archive} data={data} disabled={!available} active={active&&ready}/>
    </Suspense>:
    page==='quotes'&&plan&&capable&&segment&&row?<Suspense fallback={<p role="status">{uiText('正在打开比价…')}</p>}>
      {segment.entry?<div className="trip-paper">{uiText('本段已有订单，请在原站核对后再决定是否另购。 ')}<button className="trip-text" onClick={orders}>{uiText('查看我的订单')}</button></div>:
        <TripQuotes key={JSON.stringify([data.archive,plan.id,quoteIndex,plan.people,row.from,segment.to,row.depart,segment.mode,segment.lodging])} from={row.from} to={segment.to} date={row.depart.slice(0,10)}
          ticket={segment.ticket} plan={plan} index={quoteIndex} data={data} active={active&&ready}
          people={plan.people} mode={segment.mode} lodging={segment.lodging} bag={segment.bag} quotes={segment.quotes} sources={data.sources} disabled={!available}
          onSplit={async next=>{
            const updateMarks=prepareSplitMarks(data.archive,plan,quoteIndex,next);
            await persist(next);
            if(currentArchive.current!==data.archive)return;
            const warning=updateMarks?.();
            overview();
            setNotice('已将两张独立机票分别加入行程，尚未下单。'+(warning??''));
          }}
          onSave={(quotes,bag)=>persist({...plan,legs:plan.legs.map((leg,i)=>i===quoteIndex?{...leg,quotes,bag,
            ticket:leg.ticket&&{...leg.ticket,query:{...leg.ticket.query,bag}}}:leg)})} onBack={overview} onOrders={orders}/>}
    </Suspense>:
    page==='overview'&&plan&&capable?<TripOverview active={active} key={plan.id} plan={plan} data={data} edit={()=>start(plan)} search={()=>start(plan,'',true)} quote={compare} orders={orders} remove={()=>void drop()} disabled={!available}/>:
    page==='sync'?<Suspense fallback={<p role="status">{uiText('正在打开同步…')}</p>}><CtripSync ready={ready&&loaded} active={active} data={data} onClose={()=>setPage('history')} onSave={items=>change({kind:'import-ctrip',items})}/></Suspense>:
    page==='organize'?<Suspense fallback={<p role="status">{uiText('正在打开小舱整理…')}</p>}><TripOrganizer data={data} ready={ready&&loaded} active={active} change={change} onReview={(year,proposal)=>setData(old=>({...old,lastReview:{year,proposal}}))} search={value=>{setQuery(value);setPage('history');}}/></Suspense>:
    <div className="trip-layout">
      <TripHistory key={data.archive} data={data} loaded={loaded} ready={ready} disabled={!available} query={query} onQuery={setQuery} onRefresh={()=>setReload(v=>v+1)} onPlan={capable?entry=>start(fromOrder(entry)):undefined} onRemove={shared?undefined:entry=>void remove(entry)}/>
      {!shared&&<section className="trip-sources trip-paper" aria-label={uiText('行程来源')}><header className="trip-section-heading"><h2>{uiText('行程来源')}</h2></header>
        {data.sources.filter(source=>!source.archived).map(source=>{
          const preset=tripSources.some(item=>item.id===source.id);
          const webRead=canReadTripSite(source);
          return <article key={source.id} className="trip-source">
            <div className="trip-source-name"><span className="trip-source-icon" aria-hidden="true">{source.id==='rail12306'?uiText('铁'):source.id==='ctrip'?uiText('携'):<Icon name="compass" size={16}/>}</span><div><h3>{source.name}</h3><small>{new URL(source.url).host}</small></div></div>
            <div className="trip-actions">{(!webRead||source.id==='ctrip')?<a className="trip-text" href={source.url} target="_blank" rel="noopener noreferrer">{preset?uiText('打开官网'):uiText('打开网站')}</a>:
              <button className="trip-text" onClick={()=>setSite({source,readFirst:false})}>{preset?uiText('打开官网'):uiText('打开网站')}</button>}
              {webRead&&<button className="button" disabled={!available} onClick={()=>setSite({source,readFirst:true})} aria-label={uiText('读取云舱网页 · ')+source.name}>{uiText('读取云舱网页')}</button>}
              <button className="button" disabled={!available} aria-label={uiText('导入行程 · ')+source.name} onClick={()=>edit(source)}>{uiText('导入行程')}</button>
              {!preset&&<button className="trip-text" aria-label={uiText('移除来源 ')+source.name} disabled={!available} onClick={()=>void archive(source)}>{uiText('移除')}</button>}
            </div></article>;
        })}
        {adding?<form className="trip-form trip-source-form" onSubmit={add}>
          <label>{uiText('网站名称')}<input maxLength={80} value={name} placeholder={uiText('选填')} onChange={e=>setName(e.target.value)}/></label>
          <label>{uiText('来源网址')}<input type="text" inputMode="url" required maxLength={2048} value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://"/></label>
          <div className="trip-actions"><button className="button primary" disabled={!available}>{uiText('保存来源')}</button>
            <button className="trip-text" type="button" disabled={busy} onClick={()=>setAdding(false)}>{uiText('取消')}</button></div>
        </form>:<button className="trip-text trip-add" disabled={!available} onClick={()=>{setAdding(true);setNotice('');}}><Icon name="plus" size={15}/>{uiText('添加行程来源')}</button>}
      </section>}
    </div>}
  </div></main>;
}
