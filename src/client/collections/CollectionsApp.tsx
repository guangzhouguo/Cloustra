import {uiText} from '../language';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {apiGet,apiPost,ApiResponseError,captureAccessCheck,errorText} from '../api';
import {Icon} from '../icons';
import {TripDevices} from '../itinerary/TripDevices';
import {tripDestinations,type CollectionFilters,type CollectionItem,type CollectionResult,type CollectionsPage} from '../../shared/collections';
import type {Itinerary} from '../../shared/itinerary';
import {CollectionCard,type EditCollection} from './CollectionCard';
import {CollectionImport} from './CollectionImport';
import '../itinerary/itinerary.css';
import './collections.css';

const DouyinApp=lazy(()=>import('../douyin/DouyinApp'));
type StateFilter=NonNullable<CollectionFilters['state']>;
const states:[StateFilter,string][]=[['later','稍后看'],['unopened','尚未打开'],['seen','已看'],['want-to-go','想去'],['visited','去过'],['unknown-city','地点待确认']];
export default function CollectionsApp({ready,active,onBack,itinerary,onPlan}:{onPlan?:(item:CollectionItem)=>void;ready:boolean;active:boolean;onBack:()=>void;itinerary?:Itinerary}){
  const [query,setQuery]=useState(''),[search,setSearch]=useState(''),[topic,setTopic]=useState(''),[state,setState]=useState(''),[city,setCity]=useState(''),[sort,setSort]=useState('recent');
  const [offset,setOffset]=useState(0),[reload,setReload]=useState(0),[data,setData]=useState<CollectionsPage>();
  const [history,setHistory]=useState<Itinerary>(),[target,setTarget]=useState(''),[busy,setBusy]=useState(false);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(true);
  const mutation=useRef<AbortController|null>(null),archive=useRef<string|undefined>(undefined),modelRequest=useRef<{key:string;id:string}|undefined>(undefined);
  const trips=itinerary??history;
  const destinations=itinerary?[...new Set(itinerary.entries.flatMap(tripDestinations))].sort((a,b)=>a.localeCompare(b,'zh-CN')):[];
  const cities=onPlan?[...new Set([...destinations,...(data?.cities??[])])]:destinations;
  const selectedCity=itinerary?city||destinations[0]||'':city;
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries({q:search,topic,state,city:selectedCity,sort,offset:String(offset)}))if(value)params.set(key,value);
  const queryString=params.toString();
  const refresh=()=>setReload(v=>v+1);
  useEffect(()=>{
    const timer=setTimeout(()=>{setSearch(query.trim());setOffset(0);},220);
    return ()=>clearTimeout(timer);
  },[query]);
  useEffect(()=>{
    if(!active||!ready)return;
    const abort=new AbortController(),check=captureAccessCheck(abort.signal);
    let latest=0;
    async function read(){
      const request=++latest;setLoading(true);
      try{
        const fresh=await apiGet<CollectionsPage>('/api/collections?'+queryString,abort.signal);check();
        if(request!==latest)return;
        if(archive.current&&archive.current!==fresh.archive){mutation.current?.abort();mutation.current=null;modelRequest.current=undefined;setBusy(false);setNotice('');setTarget('');setQuery('');setTopic('');setState('');setCity('');setSort('recent');setOffset(0);}
        archive.current=fresh.archive;setData(fresh);setError('');
      }catch(reason){
        if(!abort.signal.aborted&&request===latest){
          setData(undefined);setError(reason instanceof ApiResponseError&&reason.status===404?'请更新所选主机后再打开我的收藏。':errorText(reason));
        }
      }finally{if(!abort.signal.aborted&&request===latest)setLoading(false);}
    }
    const focus=()=>{if(!document.hidden)void read();};
    void read();window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus);
    return ()=>{abort.abort();window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus);};
  },[queryString,reload,ready,active]);
  useEffect(()=>{
    if(itinerary||!ready||!active||!data)return;
    const abort=new AbortController(),check=captureAccessCheck(abort.signal);
    void apiGet<Itinerary>('/api/itinerary',abort.signal).then(value=>{check();setHistory(value);}).catch(()=>{if(!abort.signal.aborted)setHistory(undefined);});
    return ()=>abort.abort();
  },[itinerary,ready,active,data?.archive,data?.access]);
  useEffect(()=>{
    if(!ready||!active){setBusy(false);setData(undefined);setHistory(undefined);setNotice('');setError('');}
    return ()=>{mutation.current?.abort();mutation.current=null;};
  },[ready,active]);
  const sameTrips=!!data&&!!trips?.archive&&trips.archive===data.archive;
  const editable=!!data&&data.access!=='shared'&&(!itinerary||sameTrips);
  async function run(action:(signal:AbortSignal)=>Promise<void>){
    if(!data||!editable||mutation.current)return false;
    const abort=new AbortController(),check=captureAccessCheck(abort.signal),scope=data.archive;
    mutation.current=abort;setBusy(true);setError('');setNotice('');
    try{check();await action(abort.signal);check();if(archive.current!==scope)return false;refresh();return true;}
    catch(reason){if(!abort.signal.aborted)setError(errorText(reason));return false;}
    finally{if(mutation.current===abort){mutation.current=null;setBusy(false);}}
  }
  const edit=(change:EditCollection)=>run(async signal=>{
    await apiPost('/api/collections',{requestId:crypto.randomUUID(),archive:data!.archive,change},20000,signal);
  });
  function open(item:CollectionItem){
    if(!data)return;
    if(!data.canSync){window.open(item.url,'_blank','noopener,noreferrer');return;}
    if(editable)void edit({kind:'edit',id:item.id,opened:true});
    setTarget(item.url);
  }
  function organize(){
    if(!data)return;
    const ids=data.items.map(item=>item.id);
    void run(async signal=>{
      const check=captureAccessCheck(signal);let changed=0;
      for(let i=0;i<ids.length;i+=24){
        const group=ids.slice(i,i+24),key=JSON.stringify([data.archive,group]);
        if(modelRequest.current?.key!==key)modelRequest.current={key,id:crypto.randomUUID()};
        check();const result=await apiPost<CollectionResult>('/api/collections/assistant',{ids:group,archive:data.archive,requestId:modelRequest.current.id},105000,signal);check();
        changed+=result.updated;modelRequest.current=undefined;
      }
      setNotice(uiText('小舱已核对本页 {0} 个作品，更新 {1} 条分类或地点。',ids.length,changed));
    });
  }
  function switchDevice(){
    mutation.current?.abort();mutation.current=null;modelRequest.current=undefined;setBusy(false);setNotice('');setTarget('');setHistory(undefined);setData(undefined);refresh();
  }
  const title=itinerary?'城市收藏':'我的收藏';
  if(target&&active&&ready)return <Suspense fallback={<p role="status">{uiText('正在打开抖音原页…')}</p>}><DouyinApp key={target} ready={ready} active={active} target={target} backLabel={uiText('返回')+title} onBack={()=>{setTarget('');refresh();}}/></Suspense>;
  const allowedData=!!data&&(!itinerary||sameTrips&&(!!selectedCity||!!onPlan));
  return <main className="trip-app application-center cl-app" aria-label={title}><div className="trip-wrap">
    <header className="trip-header"><button className="trip-text trip-back" onClick={onBack}><Icon name="chevron" size={15}/>{itinerary?uiText('返回我的行程'):uiText('小镇集市')}</button><h1>{title}</h1></header>
    {itinerary&&<div className="cl-trip-heading"><button className="trip-text" onClick={onBack}>{uiText('返回行程记录')}</button><h2>{uiText('按行程目的地找收藏')}</h2>
      {cities.length>0?<label>{uiText('行程城市')}<select aria-label={uiText('行程城市')} value={selectedCity} onChange={e=>{setCity(e.target.value);setOffset(0);}}>{onPlan&&!destinations.length&&<option value="">{uiText('全部城市')}</option>}{cities.map(v=><option key={v}>{v}</option>)}</select></label>:<p>{uiText('当前行程还没有可识别的目的地。')}</p>}</div>}
    {!ready?<p role="status">{uiText('所选主机已离线。')}</p>:active&&<>
      {error&&<p role="alert" className="trip-feedback">{uiText(error)} <button className="trip-text" onClick={refresh}>{uiText('重新读取')}</button></p>}
      {notice&&<p role="status" className="trip-feedback">{uiText(notice)}</p>}
      {!data&&loading&&<p role="status">{uiText('正在读取收藏…')}</p>}
      {data&&<>{!itinerary&&data.canSync&&<CollectionImport key={data.archive} data={data} refresh={refresh} onOpen={setTarget}/>}
        {itinerary&&!sameTrips&&<p>{uiText('行程和收藏当前使用不同档案。可在下方单独授权查看这台主机的收藏。')}</p>}
        <TripDevices key={data.archive+data.access} collections data={{...data,entries:{length:data.total}}} refresh={switchDevice}/>
        {allowedData&&<section className="trip-paper cl-library" aria-label={uiText('收藏作品')}>
          <div className="cl-library-heading"><h2>{itinerary&&selectedCity?selectedCity+uiText('的收藏'):uiText('收藏作品')}</h2>
            {editable&&data.items.length>0&&<button className="button" disabled={busy||loading} onClick={organize}><Icon name="spark" size={15}/>{uiText('用小舱整理本页')}</button>}</div>
          <div className="trip-toolbar cl-filters">
            <label className="trip-search">{uiText('搜索收藏')}<input type="search" maxLength={160} value={query} onChange={e=>setQuery(e.target.value)} placeholder={uiText('作品、作者、城市或主题')}/></label>
            <label>{uiText('主题')}<select aria-label={uiText('主题')} value={topic} onChange={e=>{setTopic(e.target.value);setOffset(0);}}><option value="">{uiText('全部主题')}</option>{data.topics.map(v=><option key={v}>{v}</option>)}</select></label>
            {!itinerary&&<label>{uiText('城市')}<select aria-label={uiText('城市')} value={city} onChange={e=>{setCity(e.target.value);setOffset(0);}}><option value="">{uiText('全部城市')}</option>{data.cities.map(v=><option key={v}>{v}</option>)}</select></label>}
            <label>{uiText('状态')}<select aria-label={uiText('状态')} value={state} onChange={e=>{setState(e.target.value);setOffset(0);}}><option value="">{uiText('全部状态')}</option>{states.map(([v,label])=><option key={v} value={v}>{uiText(label)}</option>)}</select></label>
          </div>
          <div className="cl-result"><p className="cl-count">{data.matches}{uiText(' 个作品')}</p><label>{uiText('排序 ')}<select aria-label={uiText('排序')} value={sort} onChange={e=>{setSort(e.target.value);setOffset(0);}}><option value="recent">{uiText('最近入库')}</option><option value="earliest">{uiText('最早入库')}</option><option value="title">{uiText('作品标题')}</option></select></label></div>
          <div aria-busy={loading} className="cl-cards">{data.items.map(item=><CollectionCard key={data.archive+item.id} item={item} trips={sameTrips?trips!.entries:[]} editable={editable} busy={busy||loading} onEdit={edit} onPlan={onPlan&&editable?()=>onPlan(item):undefined} onOpen={()=>open(item)}/>)}</div>
          {!data.items.length&&<div className="trip-empty"><Icon name="book" size={27}/><h3>{data.total||itinerary?uiText('没有匹配的收藏'):uiText('还没有收藏作品')}</h3><p>{itinerary?uiText('原文提到或你确认属于这个城市的作品，会出现在这里。'):data.total?uiText('可以更换筛选条件再试。'):data.canSync?uiText('点「同步抖音收藏」导入第一批作品。'):uiText('主机所有者同步的作品会显示在已授权的档案中。')}</p></div>}
          {(offset>0||offset+data.items.length<data.matches)&&<div className="trip-actions cl-pages"><button className="button" disabled={loading||!offset} onClick={()=>setOffset(Math.max(0,offset-48))}>{uiText('上一页')}</button>
            <span>{Math.floor(offset/48)+1} / {Math.max(1,Math.ceil(data.matches/48))}</span><button className="button" disabled={loading||offset+48>=data.matches} onClick={()=>setOffset(offset+48)}>{uiText('下一页')}</button></div>}
        </section>}</>}
    </> }
  </div></main>;
}
