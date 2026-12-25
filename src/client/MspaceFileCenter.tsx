import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {FILE_TYPES,fileManagerSettings,type FileCollection,type FileManagerSettings} from '../shared/file-manager';
import type {DraftResult,LibraryActionResult} from '../shared/host-library';
import type {UwDocument} from '../shared/uw-documents';
import {apiPost,captureAccessCheck,errorText,getAccessSignal} from './api';
import {subscribeSyncEvents} from './sync-events';
import {bytes} from './formatting';
import {Icon,type IconName} from './icons';
import {uiText,interfaceLanguage} from './language';
import {CenterPreview,Eye,FileMark,FileOrigin,itemPath,itemReason,resolveCenterItem,libraryItem,recordFileUse,type CenterItem} from './CenterFiles';
import {FileSessionFilter} from './FileSessionFilter';
import {RemoteDownload} from './RemoteDownload';
import {documentBase,validateDocument} from './uw-document-client';
import {startQuery,useMspaceCatalog,type SpaceQuery,type SpaceView} from './mspace-catalog';
import './mspace-file-center.css';

type Props={
 threadId:string;title:string;disabled:boolean;paused:boolean;close:()=>void;onDismiss?:()=>void;
 onUpload:()=>void;onAdded:(doc:UwDocument)=>void;navigate:(next:'host'|'manager')=>void;
};
type Layer='list'|'menu'|'preview'|'review'|'classify';
const tabs=[['current','当前会话'],['recent','最近使用'],['favorites','收藏']] as const;
const origins=[['','不限'],['project','本项目'],['sessions','会话'],['files','我的文件'],['office','文档空间']] as const;
const sources=[['sessions','会话文件','chat'],['files','我的文件','folder'],['office','文档空间','file']] as const;
const selectedKey=(item:CenterItem)=>item.file?.key??item.entry?.collectionKey;
const favorite=(item:CenterItem)=>!!(item.entry?.favorite??item.file?.favorite);
const inside=(item:CenterItem,thread:string)=>item.file?.threadId===thread&&!!item.file.inSpace;
const displayTime=(iso:string)=>{
 const d=new Date(iso);if(!Number.isFinite(d.valueOf()))return '';
 const today=new Date();today.setHours(0,0,0,0);
 return d>=today?d.toLocaleTimeString(interfaceLanguage(),{hour:'2-digit',minute:'2-digit'}):d.toLocaleDateString(interfaceLanguage(),{month:'short',day:'numeric'});
};

function Categories({settings,items,save,busy}:{settings:FileManagerSettings;items:CenterItem[];save:(settings:FileManagerSettings)=>void;busy:boolean}){
 const [name,setName]=useState(''),[creating,setCreating]=useState(false);
 const keys=items.map(selectedKey).filter((v):v is string=>!!v);
 const included=(c:FileCollection)=>keys.every(key=>c.included.includes(key));
 function choose(c:FileCollection){
  const remove=included(c);
  const value={...c,included:remove?c.included.filter(k=>!keys.includes(k)):[...new Set([...c.included,...keys])],
   excluded:remove&&c.mode==='rules'?[...new Set([...c.excluded,...keys])]:c.excluded.filter(k=>!keys.includes(k))};
  save({...settings,collections:[...settings.collections.filter(set=>set.id!==c.id),value]});
 }
 return <div className="ms-categories">
  <p>{uiText('已选 {0} 项，归类不会移动原文件。',items.length)}</p>
  <button type="button" disabled={busy} onClick={()=>setCreating(!creating)}><Icon name="plus"/>{uiText('新建分类')}</button>
  {creating&&<form onSubmit={e=>{e.preventDefault();if(!busy&&name.trim())choose({id:crypto.randomUUID(),name:name.trim(),mode:'manual',keywords:[],directory:'',app:'',type:'all',included:[],excluded:[]});}}>
   <input type="text" aria-label={uiText('分类名称')} placeholder={uiText('分类名称')} maxLength={80} value={name} onChange={e=>setName(e.target.value)}/>
   <button type="submit" className="ms-primary" disabled={!name.trim()||busy}>{uiText('新建并归类')}</button>
  </form>}
  {settings.collections.map(set=><button type="button" key={set.id} disabled={busy} onClick={()=>choose(set)}>
   <Icon name="folder"/><span>{set.name}</span>{included(set)&&<small>{uiText('移出分类')}</small>}
  </button>)}
 </div>;
}

export function MspaceFileCenter({threadId,title,disabled,paused,close,onAdded,navigate,onUpload,onDismiss}:Props){
 const [filters,setFilters]=useState(startQuery),[filterOpen,setFilterOpen]=useState(false);
 const [layer,setLayer]=useState<Layer>('list'),[multi,setMulti]=useState(false);
 const [chosen,setChosen]=useState<CenterItem[]>([]),[preview,setPreview]=useState<CenterItem>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const {data,loading,error:readError,refresh,more}=useMspaceCatalog(threadId,title,filters,paused||disabled);
 const {view,query,format,collection,process,origin}=filters;
 const lifetime=useRef<AbortController|null>(null);
 const locked=useRef(false),requests=useRef(new Map<string,string>()),list=useRef<HTMLDivElement>(null);
 const returnFromPreview=useRef<Layer>('list'),returnFromCategories=useRef<Layer>('list');
 const ready=!busy&&!disabled&&!paused;
 const selected=chosen.filter(item=>!inside(item,threadId));
 const copies=selected.filter(item=>item.file?.threadId!==threadId).length;
 const settings=data.settings;
 const canClassify=(rows:CenterItem[])=>!!settings&&rows.length>0&&rows.every(selectedKey);
 const items=layer==='review'?chosen:data.items;
 const source=sources.find(([key])=>key===view);
 const activeCategory=settings?.collections.find(c=>c.id===collection);
 const change=(value:Partial<SpaceQuery>)=>{setFilters(before=>({...before,...value}));setError('');setMessage('')};
 function switchView(view:SpaceView){
  setLayer('list');setFilterOpen(false);change(view==='search'?{...startQuery,view,query,format,collection,process}:{...startQuery,view});
 }
 function back(){
  if(busy)return;
  setError('');setMessage('');
  if(layer==='preview'){setLayer(returnFromPreview.current);setPreview(undefined)}
  else if(layer==='classify')setLayer(returnFromCategories.current);
  else if(layer!=='list')setLayer('list');
  else if(filterOpen)setFilterOpen(false);
  else if(multi){setMulti(false);setChosen([])}
  else if(filters.parent)change({parent:data.breadcrumbs.at(-2)?.id??''});
  else if(source||view==='search')switchView('current');
  else close();
 }
 useLayoutEffect(()=>{if(list.current)list.current.scrollTop=0},[filters]);
 useEffect(()=>{
  const controller=new AbortController();
  lifetime.current=controller;
  return ()=>controller.abort();
 },[]);
 useEffect(()=>{
  const access=getAccessSignal();
  const revoke=()=>{lifetime.current?.abort();close()};
  access.addEventListener('abort',revoke);
  const stop=subscribeSyncEvents('session-deleted','*',id=>{
   if(!id)return;
   if(id===threadId){revoke();return}
   setChosen(rows=>rows.filter(item=>item.file?.threadId!==id));
   setLayer('list');setPreview(undefined);refresh();
  });
  return ()=>{access.removeEventListener('abort',revoke);stop()};
 },[threadId,close,refresh]);
 useEffect(()=>subscribeSyncEvents('documents',threadId,refresh),[threadId,refresh]);
 useEffect(()=>{if(message){const timer=setTimeout(()=>setMessage(''),3200);return()=>clearTimeout(timer)}},[message]);
 const toggle=(item:CenterItem)=>{
  if(!ready)return;
  setError('');
  setChosen(rows=>rows.some(f=>f.key===item.key)?rows.filter(f=>f.key!==item.key):[...rows,item]);
 };
 function inspect(item:CenterItem){
  returnFromPreview.current=layer;setPreview(item);setLayer('preview');setError('');
  if(!data.legacy)recordFileUse(item.source.id);
 }
 async function write(run:(signal:AbortSignal,check:()=>void)=>Promise<void>){
  if(!ready||locked.current||!lifetime.current)return;
  locked.current=true;setBusy(true);setError('');setMessage('');
  const signal=lifetime.current.signal,check=captureAccessCheck(signal);
  try{check();await run(signal,check)}
  catch(e){if(!signal.aborted){setError(errorText(e));refresh()}}
  finally{locked.current=false;if(!signal.aborted)setBusy(false)}
 }
 function star(item:CenterItem){
  void write(async(signal,check)=>{
   const enabled=!favorite(item),requestId=crypto.randomUUID();
   let next:CenterItem;
   if(item.entry){
    const {id,revision,collectionKey}=item.entry;
    const result=await apiPost<LibraryActionResult>('/api/files/actions',{requestId,action:'favorite',items:[{id,revision}],enabled},30000,signal);
    check();next=libraryItem({...result.items[0],collectionKey});
   }else{
    await apiPost('/api/files/bookmark',{requestId,id:item.source.id,enabled},30000,signal);
    check();next={...item,file:{...item.file!,favorite:enabled}};
   }
   if(preview?.key===item.key)setPreview(next);
   setChosen(rows=>rows.map(row=>row.key===item.key?next:row));
   refresh();
  });
 }
 function add(rows:CenterItem[]){
  if(!rows.length||rows.some(item=>itemReason(item,threadId)))return;
  void write(async(signal,check)=>{
   for(const selected of rows){
    check();
    const item=await resolveCenterItem(selected,signal);check();
    const issue=itemReason(item,threadId);if(issue)throw Error(issue);
    const source=item.source,identity=JSON.stringify(source);
    const requestId=requests.current.get(identity)??crypto.randomUUID();
    requests.current.set(identity,requestId);check();
    const result=await apiPost<DraftResult>('/api/files/space',{requestId,threadId,source},120000,signal);check();
    if(result.threadId!==threadId||!('document' in result))throw Error(uiText('请核对当前会话后再添加。'));
    onAdded(validateDocument(result.document,threadId));
    setChosen(old=>old.filter(f=>f.key!==item.key));
   }
   close();
  });
 }
 function save(value:FileManagerSettings){
  void write(async(signal,check)=>{
   const parsed=fileManagerSettings.safeParse(value);
   if(!parsed.success)throw Error(uiText('请检查分类名称是否重复或超出数量限制。'));
   await apiPost(documentBase(threadId)+'/manager/settings',parsed.data,30000,signal);check();
   setLayer('list');setPreview(undefined);setMulti(false);setChosen([]);refresh();
   setMessage(uiText('分类已保存，原文件未移动。'));
  });
 }
 function classify(){
  returnFromCategories.current=layer;setLayer('classify');setError('');
 }
 const favoriteButton=(item:CenterItem)=><button type="button" className="ms-star" aria-label={uiText(favorite(item)?'取消收藏 {0}':'收藏 {0}',item.name)}
  aria-pressed={favorite(item)} disabled={!ready||item.file?.available===false} onClick={()=>star(item)}>
  <svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.65" fill={favorite(item)?'currentColor':'none'} strokeLinejoin="round" aria-hidden="true"><path d="m12 2.7 2.95 6.05 6.7.95-4.87 4.68 1.16 6.65L12 17.9l-5.94 3.13 1.16-6.65L2.35 9.7l6.7-.95Z"/></svg>
 </button>;
 const addButton=(item:CenterItem)=>{
  if(inside(item,threadId))return <span className="ms-added"><Icon name="check" size={15}/>{uiText(interfaceLanguage()==='en'?'已添加':'已加入')}</span>;
  const local=item.file?.threadId===threadId;
  return <button type="button" className="ms-add" disabled={!ready||!!itemReason(item,threadId)}
    aria-label={uiText(local?'加入 {0}':'复制加入 {0}',item.name)} onClick={()=>add([item])}>
   {local&&<Icon name="plus" size={14}/>}{uiText(local?(interfaceLanguage()==='en'?'添加':'加入'):'复制加入')}
  </button>;
 };
 function row(item:CenterItem){
  if(item.entry?.kind==='folder')return <button className="ms-folder" key={item.key} type="button" onClick={()=>{change({...startQuery,view:'files',parent:item.entry!.id});setFilterOpen(false)}}><Icon name="folder"/>{item.name}<Icon name="chevron"/></button>;
  const marked=chosen.some(f=>f.key===item.key),member=inside(item,threadId);
  const reason=member?'':itemReason(item,threadId);
  const origin=item.file?.processFile?uiText('过程文件'):item.file?.delivered?uiText('来自回复'):item.file?.inSpace?uiText('M 空间'):uiText('会话附件');
  const subtitle=[view==='current'&&layer!=='review'?origin:item.origin,displayTime(item.time),item.size?bytes(item.size):''].filter(Boolean).join(' · ');
  const label=<><FileMark name={item.name}/><span className="ms-name"><strong title={item.name}>{item.name}</strong><small title={reason||subtitle}>{reason||subtitle}</small></span></>;
  const previewLabel=uiText('预览文件 {0}',item.name);
  return <div key={item.key} className="ms-row" data-selected={multi&&marked}>
   {multi?<><label><input type="checkbox" checked={marked} aria-label={uiText('选择 {0}',item.name)} disabled={!ready||!marked&&!!reason} onChange={()=>toggle(item)}/>{label}</label>
    {member&&addButton(item)}<button type="button" className="ms-icon" aria-label={previewLabel} disabled={!ready||item.file?.available===false} onClick={()=>inspect(item)}><Eye/></button></>:
    <><button type="button" className="ms-file" aria-label={previewLabel} disabled={!ready||item.file?.available===false} onClick={()=>inspect(item)}>{label}</button>{favoriteButton(item)}{addButton(item)}</>}
  </div>;
 }
 const action=(text:string,icon:IconName,run:()=>void)=><button type="button" key={text} disabled={!ready} onClick={run}><Icon name={icon} size={19}/><span>{uiText(text)}</span><Icon name="chevron" size={15}/></button>;
 const heading=layer==='preview'?'文件预览':layer==='review'?'已选文件':layer==='menu'?'更多文件来源':layer==='classify'?'归类':'';
 const queryLabel=uiText(view==='current'?'搜索当前会话的文件':view==='recent'?'搜索最近使用的文件':view==='favorites'?'搜索收藏的文件':'搜索文件名或会话名');
 const showOrigin=view==='search'||view==='recent'||view==='favorites';
 const showProcess=!data.legacy&&view!=='favorites'&&view!=='office'&&view!=='files'&&origin!=='files'&&origin!=='office';
 const hiddenMatches=!!data.hidden&&!process;
 const hasFilters=!!(format||collection||origin);
 const organize=uiText('归类');
 const grouped=layer==='list'&&view!=='recent';
 const typeOptions=FILE_TYPES.filter(([key])=>key==='all'||format===key||!data.types.length||data.types.some(t=>t.id===key&&t.count>0));
 const chooseCategory=layer==='classify'&&returnFromCategories.current==='preview'&&preview?[preview]:chosen;
 const resetFilters=()=>{change({format:'',collection:'',process:false,origin:''});setFilterOpen(false)};
 return <section className="ms-center" aria-label={uiText('文件中心')} onKeyDown={e=>{
  if(e.key==='Escape'){e.stopPropagation();e.preventDefault();back()}
 }}>
  <header className="fc-space-head">
   <button type="button" className="ms-icon ms-back" aria-label={uiText(heading?'返回文件列表':'返回 M 空间')} disabled={busy} onClick={heading?back:close}><Icon name="chevron" size={20}/></button>
   <h2 title={title}>{heading?uiText(heading):<><Icon name="folder" size={20}/><span>{uiText('M 空间')} · {title||uiText('当前会话')}</span></>}</h2>
   {layer==='list'&&<>
    <button type="button" className="ms-link" aria-label={uiText(multi?'退出多选':'多选')} disabled={!ready} onClick={()=>{setMulti(!multi);setChosen([]);setFilterOpen(false);setError('')}}>{uiText(multi?'退出多选':interfaceLanguage()==='en'?'选择':'多选')}</button>
    {!multi&&<button type="button" className="ms-icon ms-more" aria-label={uiText('更多文件来源')} disabled={!ready} onClick={()=>{setLayer('menu');setError('')}}><Icon name="more" size={20}/></button>}
   </>}
   {layer==='preview'&&preview&&favoriteButton(preview)}
   {onDismiss&&<button type="button" className="ms-icon ms-dismiss" aria-label={uiText('关闭 Magic Space')} disabled={busy} onClick={onDismiss}><Icon name="close" size={18}/></button>}
  </header>
  {layer==='menu'&&<div className="ms-menu">
   {action('从此设备添加','arrow',onUpload)}
   {sources.map(([key,label,icon])=>action(label,icon,()=>switchView(key)))}
   {action('主机目录','computer',()=>{setLayer('list');navigate('host')})}
   {action('分类与集合','sliders',()=>{setLayer('list');navigate('manager')})}
  </div>}
  {layer==='classify'&&settings&&<Categories settings={settings} items={chooseCategory} busy={!ready} save={save}/>}
  {layer==='preview'&&preview&&<>
   <div className="ms-preview">
    <strong>{preview.name}</strong><FileOrigin item={preview}/><small>{bytes(preview.size)} · {displayTime(preview.time)}</small>
    <CenterPreview key={preview.key} item={preview}/>
    <RemoteDownload className="ms-link" path={itemPath(preview)} download={preview.name} disabled={!ready}>{uiText('下载原文件')}</RemoteDownload>
    {preview.file?.threadId!==threadId&&<p>{uiText('将创建独立副本，原文件保持不变。')}</p>}
   </div>
   <footer>
    {canClassify([preview])&&<button type="button" disabled={!ready} onClick={classify}>{organize}</button>}
    {multi?<button type="button" className="ms-primary" disabled={!ready||!!itemReason(preview,threadId)&&!inside(preview,threadId)} onClick={()=>{toggle(preview);back()}}>{uiText(chosen.some(f=>f.key===preview.key)?'取消选择':'选择')}</button>:addButton(preview)}
   </footer>
  </>}
  <div className="ms-browser" hidden={layer!=='list'&&layer!=='review'}>
   {layer==='list'&&<>
    <label className="ms-search"><Icon name="search" size={18}/>
     <input type="search" aria-label={queryLabel} placeholder={queryLabel} value={query} maxLength={200} disabled={busy} onChange={e=>!e.target.value&&view==='search'?switchView('current'):change({query:e.target.value})}/>
    </label>
    <nav aria-label={uiText('文件范围')}>
     {tabs.map(([key,label])=><button type="button" key={key} aria-pressed={view===key} disabled={busy} onClick={()=>switchView(key)}>{uiText(label)}</button>)}
     <button type="button" className="ms-filter-button" aria-label={uiText(filterOpen?'收起':'分类筛选')} disabled={busy} aria-expanded={filterOpen} onClick={()=>setFilterOpen(!filterOpen)}>
      <Icon name="sliders" size={16}/><span>{uiText(filterOpen?'收起':'分类筛选')}</span>
     </button>
    </nav>
   </>}
   <div className="ms-scroll" ref={list}>
    {layer==='list'&&<>
     {view==='sessions'?<div className="ms-owners">
      <FileSessionFilter labels={data.labels} value={filters.owner} mspace={filters.onlyM} project disabled={busy} onChange={owner=>change({owner})}/>
      <label><input type="checkbox" checked={filters.onlyM} onChange={e=>change({onlyM:e.target.checked})}/>{uiText('仅看 M 空间')}</label>
     </div>:source||view==='search'?<div className="ms-chips">
      <button type="button" onClick={()=>switchView('current')}>{uiText(source?.[1]??'所有来源')}<Icon name="close" size={14}/></button>
      {data.breadcrumbs.map(f=><button type="button" key={f.id} onClick={()=>change({parent:f.id,query:''})}>/ {f.name}</button>)}
      {filters.parent&&<button type="button" onClick={()=>change({parent:'',query:''})}>{uiText('返回根目录')}</button>}
     </div>:null}
     {filterOpen?<div className="ms-filters">
      <h3>{uiText('文件类型')}</h3>
      <div className="ms-chips">{typeOptions.map(([id,label])=>{
       const value=id==='all'?'':id;
       return <button key={id} type="button" aria-pressed={format===value} onClick={()=>change({format:value})}>
        {format===value&&<Icon name="check" size={14}/>}{uiText(value?label:'不限')}
       </button>
      })}</div>
      {!!settings?.collections.length&&<>
       <h3>{uiText('我的分类')}</h3>
       <div className="ms-chips">
        <button type="button" aria-pressed={!collection} onClick={()=>change({collection:''})}>{uiText('不限')}</button>
        {settings.collections.map(set=><button type="button" key={set.id} aria-pressed={collection===set.id} onClick={()=>change({collection:set.id})}>{set.name}</button>)}
       </div>
      </>}
      {showOrigin&&<>
       <h3>{uiText('来源')}</h3>
       <div className="ms-chips">{origins.filter(([id])=>!data.legacy||view==='search'||id!=='project').map(([id,label])=><button key={id} type="button" aria-pressed={origin===id}
        onClick={()=>change({origin:id,process:process&&id!=='office'&&id!=='files'})}>{uiText(label)}</button>)}</div>
      </>}
      {showProcess&&<button type="button" className="ms-process" role="switch" aria-label={uiText('显示过程文件')} aria-checked={process} onClick={()=>change({process:!process})}>
       <span>{uiText('显示过程文件')}<small>{uiText('包括临时文档、脚本和日志')}</small></span><i aria-hidden="true"/>
      </button>}
     </div>:(process||hasFilters)&&<div className="ms-chips">
      {format&&<button type="button" onClick={()=>change({format:''})}>{uiText(FILE_TYPES.find(([id])=>id===format)![1])}<Icon name="close" size={14}/></button>}
      {collection&&<button type="button" onClick={()=>change({collection:''})}>{activeCategory?.name??uiText('我的分类')}<Icon name="close" size={14}/></button>}
      {origin&&<button type="button" onClick={()=>change({origin:''})}>{uiText(origins.find(([id])=>id===origin)![1])}<Icon name="close" size={14}/></button>}
      {process&&<button type="button" onClick={()=>change({process:false})}>{uiText('含过程文件')}<Icon name="close" size={14}/></button>}
     </div>}
    </>}
    <div className="ms-results" aria-busy={loading}>
     {data.legacy&&layer==='list'&&<small className="ms-compat">{uiText('旧版主机未区分过程文件，最近使用记录可能不完整。')}</small>}
     {grouped?<>
      {items.filter(f=>!f.file?.processFile).map(row)}
      {items.some(f=>f.file?.processFile)&&<h3>{uiText('过程文件')}</h3>}
      {items.filter(f=>f.file?.processFile).map(row)}
     </>:items.map(row)}
     {layer==='list'&&<>
      {loading?<p role="status">{uiText('正在读取主机文件…')}</p>:!readError&&!items.length&&<div className="ms-empty">
       <Icon name="folder" size={32}/>
       <p>{hiddenMatches?(query.trim()||hasFilters?uiText('有 {0} 个匹配的过程文件',data.hidden):uiText('仅有过程文件，已默认收起')):uiText(query||hasFilters?'没有找到匹配文件':view==='recent'?'还没有最近使用的文件':view==='favorites'?'收藏的文件和文件夹会出现在这里。':view==='current'?'当前会话还没有文件':'这里还没有文件')}</p>
       {view==='current'&&!query&&!format&&!collection&&<button type="button" onClick={onUpload}>{uiText('从此设备添加')}</button>}
       {hasFilters&&<button type="button" onClick={resetFilters}>{uiText('清除筛选')}</button>}
      </div>}
      {!loading&&!readError&&data.more&&<button className="ms-link" type="button" onClick={more}>{uiText('加载更多')}</button>}
      {!loading&&!readError&&<>
       {hiddenMatches&&(query.trim()||!items.length)&&<button className="ms-link" type="button" onClick={()=>{change({process:true});setFilterOpen(false)}}>{uiText(query.trim()||hasFilters?'查看匹配的过程文件':'查看过程文件')}</button>}
       {(query.trim()||collection)&&view!=='search'&&<button className="ms-link" type="button" onClick={()=>switchView('search')}>{uiText('搜索所有来源')}</button>}
      </>}
     </>}
    </div>
   </div>
   {multi&&<>
    {!!copies&&<div className="ms-copy-note"><Icon name="copy" size={14}/>{uiText('其他来源的 {0} 个文件将创建独立副本。',copies)}</div>}
    <footer>
     <button type="button" className="ms-link" disabled={!ready||layer==='list'&&!chosen.length} onClick={()=>setLayer(layer==='review'?'list':'review')}>{layer==='review'?uiText('返回'):uiText('已选 {0} 项',chosen.length)}</button>
     {canClassify(chosen)&&<button type="button" disabled={!ready} onClick={classify}>{organize}</button>}
     <button type="button" className="ms-primary" disabled={!ready||!selected.length||selected.some(f=>!!itemReason(f,threadId))} aria-label={uiText('加入 M 空间（{0}）',selected.length)} onClick={()=>add(selected)}>{busy?uiText('正在添加…'):interfaceLanguage()==='en'?uiText('加入 {0}',selected.length):uiText('加入 M 空间（{0}）',selected.length)}</button>
    </footer>
   </>}
  </div>
  {(error||layer==='list'&&readError)&&<div className="ms-problem" role="alert">{error||readError}
   <button type="button" disabled={busy} onClick={()=>{setError('');setLayer('list');refresh()}}>{uiText('刷新')}</button>
  </div>}
  {message&&<div className="ms-message" role="status">{message}</div>}
 </section>;
}
