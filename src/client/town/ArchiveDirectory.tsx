import {useEffect,useId,useMemo,useRef,useState} from 'react';
import {UNGROUPED_PROJECT_ID,type AppWorkspaceDirectory,type AppWorkspaceSession as Session} from '../../shared/agent-workspace';
import {archiveReason,changeSessionArchive,sameArchiveBinding} from '../SessionArchive';
import {captureAccessCheck,errorText} from '../api';
import {interfaceLanguage,uiText,useInterfaceLanguage} from '../language';
import {Icon} from '../icons';
import {ArchivePreview,archiveAgent,archiveDate} from './ArchivePreview';
import {useTownBack} from './useTownBack';
import './archive-directory.css';

type Props={
 directory:AppWorkspaceDirectory;online:boolean;active?:boolean;title?:string;
 onSession:(session:Session)=>void;onTown:()=>void;onShowProjects:()=>void;
};
const initialView={query:'',project:'',oldest:false,page:0,selected:''};
const pageSize=6;
const hues=['lake','blue','iris','rose','sand','slate'];
const chatTitle=(s:Session)=>s.title||uiText('未命名会话');

function ArchiveDrawer(){
 return <svg className="ax-box" aria-hidden="true" viewBox="0 0 72 64">
  <ellipse cx="35" cy="55" rx="31" ry="4.6" fill="#9a6d36" opacity=".15"/>
  <g stroke="#704829" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round">
   <path fill="#d99345" d="M7 28l6-17h16l5 5h26l-3 29H9Z"/>
   <rect x="15" y="9" width="37" height="28" rx="2" fill="#8fc9f4" transform="rotate(-8 33 23)"/>
   <rect x="19" y="12" width="36" height="29" rx="2" fill="#fffdf6" transform="rotate(6 36 26)"/>
   <path d="M25 18l18 2m-19 3 12 1" stroke="#93a7be" strokeWidth="1.8"/>
   <path d="M9 28h49l-3 24q0 3-4 3H15q-4 0-4-3Z" fill="#f5b74f"/>
   <path d="M7 27h52v7H7a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2Z" fill="#ffdb91"/>
   <path d="M22 39h18v8H22Z" fill="#fff4cd"/>
   <path d="M27 43h8" strokeWidth="1.5"/>
  </g>
  <g stroke="#264a72" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
   <circle cx="55" cy="44" r="13" fill="#84bdee"/>
   <circle cx="55" cy="44" r="10" stroke="none" fill="#fcfdff"/>
   <path d="M55 37v7l5 3" fill="none"/>
  </g>
 </svg>;
}
function ChatIcon(){
 return <svg aria-hidden="true" viewBox="0 0 28 28">
  <path d="M21 9c3 1.7 4.2 4.3 4.2 7.3 0 2.2-.9 3.9-2 5.1l.9 3.8-4.6-1.6c-4.1 1.5-8.5-.2-10.3-3.6" fill="currentColor" fillOpacity=".17" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/>
  <path d="M12.5 3C7.1 3 3 6.4 3 11.6a8 8 0 0 0 2.2 5.5L4 21.6l5-2.1q1.6.4 3.5.4c5.2 0 9.5-3.3 9.5-8.4S17.7 3 12.5 3Z" fill="var(--archive-surface)" fillOpacity=".72" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/>
  <path d="M8.6 10h8m-8 3.6H14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
 </svg>;
}

function RestoreDialog({sessions,projectName,onCancel,onConfirm}:{
 sessions:Session[];projectName:(id:string)=>string;onCancel:()=>void;onConfirm:()=>void;
}){
 const dialog=useRef<HTMLDialogElement>(null),label=useId();
 useEffect(()=>{dialog.current?.showModal();},[]);
 const ungrouped=sessions.filter(s=>s.projectId===UNGROUPED_PROJECT_ID).length;
 const projects=[...new Set(sessions.map(s=>s.projectId))].filter(id=>id!==UNGROUPED_PROJECT_ID);
 const names=projects.map(id=>uiText('「{0}」',projectName(id))).join(interfaceLanguage()==='en'?', ':'、');
 return <dialog className="ax-dlg" ref={dialog} aria-labelledby={label} onCancel={onCancel}>
  <h2 id={label}>{uiText('恢复 {0} 条会话？',sessions.length)}</h2>
  {!!names&&<p>{uiText('会话将恢复到{0}。',names)}</p>}
  {!!ungrouped&&<p>{uiText('{0} 条未分组会话将保留在未分组中。',ungrouped)}</p>}
  {sessions.some(s=>s.agent==='antigravity')&&<p>{uiText('Antigravity 会话仅在云舱中恢复。')}</p>}
  <footer>
   <button type="button" className="ax-outline" onClick={onCancel}>{uiText('取消')}</button>
   <button type="button" className="ax-primary" onClick={onConfirm}>{uiText('确认恢复')}</button>
  </footer>
 </dialog>;
}

type Receipt={view:typeof initialView;confirmed:Session[];undo:boolean;check:()=>void};
export function ArchiveDirectory({directory,online,active=true,title,onTown,onShowProjects,onSession}:Props){
 const language=useInterfaceLanguage();
 const anchor=useRef<HTMLDivElement>(null),back=useRef<HTMLButtonElement>(null),all=useRef<HTMLInputElement>(null);
 const [view,setView]=useState(initialView),[detail,setDetail]=useState(false);
 const [multi,setMulti]=useState(false),[chosen,setChosen]=useState(new Map<string,Session>());
 const [confirm,setConfirm]=useState<Session[]>();
 const [busy,setBusy]=useState(false),lock=useRef(false),enabled=useRef(false);
 const [receipt,setReceipt]=useState<Receipt>(),[error,setError]=useState<{count:number;message:string}>();
 const available=active&&online&&directory.capabilities?.sessionArchive===true;
 useEffect(()=>{
  enabled.current=available;
  if(!available){setConfirm(undefined);setMulti(false);setChosen(new Map());}
  return ()=>{enabled.current=false;};
 },[available]);
 useEffect(()=>{
  if(!receipt)return;
  const timer=setTimeout(()=>setReceipt(undefined),8500);
  return ()=>clearTimeout(timer);
 },[receipt]);

 const projects=useMemo(()=>new Map(directory.projects.map((p,i)=>[p.id,{
  name:p.systemGroup==='ungrouped'?uiText('未分组会话'):p.name,hue:hues[i%hues.length]
 }])),[directory.projects,language]);
 const projectName=(id:string)=>projects.get(id)?.name??uiText('未分组会话');
 const archive=useMemo(()=>directory.sessions.filter(s=>s.archived),[directory.sessions]);
 const projectIds=useMemo(()=>new Set(archive.map(s=>s.projectId)),[archive]);
 const term=view.query.trim().toLocaleLowerCase();
 const matching=useMemo(()=>{
  const filtered=archive.filter(s=>(!view.project||s.projectId===view.project)&&(!term||
    [chatTitle(s),projects.get(s.projectId)?.name].some(text=>text?.toLocaleLowerCase().includes(term))));
  return filtered.sort((a,b)=>((Date.parse(a.updatedAt)||0)-(Date.parse(b.updatedAt)||0))*(view.oldest?1:-1));
 },[archive,projects,term,view.project,view.oldest]);
 const page=Math.min(view.page,Math.max(0,Math.ceil(matching.length/pageSize)-1)),start=page*pageSize;
 const shown=matching.slice(start,start+pageSize);
 const current=shown.find(s=>s.id===view.selected)??shown[0];
 const reason=(s:Session)=>archiveReason(s,online,directory.capabilities?.sessionArchive===true);
 const eligible=shown.filter(s=>!reason(s));
 const picked=(s:Session)=>{const old=chosen.get(s.id);return !!old&&sameArchiveBinding(s,old)&&!reason(s);};
 const selected=multi?matching.filter(picked):[];
 const pickedHere=eligible.filter(picked).length;
 const filtered=!!(term||view.project);

 function toggle(rows:Session[],checked:boolean){
  const next=new Map(chosen);
  for(const s of rows)if(checked)next.set(s.id,s);else next.delete(s.id);
  setChosen(next);
 }
 function selectMany(value:boolean){setDetail(false);setMulti(value);setChosen(new Map());}
 function filter(patch:Partial<typeof view>){
  setView({...view,page:0,selected:'',...patch});selectMany(false);
 }
 useTownBack(back,active&&detail,()=>setDetail(false));
 useTownBack(anchor,active&&(multi||filtered),()=>multi?selectMany(false):filter({query:'',project:''}));
 useEffect(()=>{if(all.current)all.current.indeterminate=pickedHere>0&&pickedHere<eligible.length;},[multi,pickedHere,eligible.length]);
 async function change(rows:Session[],undo?:Receipt){
  if(lock.current||!available||!rows.length)return;
  const check=captureAccessCheck();
  lock.current=true;setBusy(true);setConfirm(undefined);setReceipt(undefined);setError(undefined);
  try{
   undo?.check();
   const result=await changeSessionArchive(rows,!!undo,()=>enabled.current);
   check();
   if(result.error)setError({count:rows.length-result.confirmed.length,message:result.error});
   if(result.confirmed.length){
    selectMany(false);
    if(undo)setView(undo.view);
    setReceipt({view,undo:!!undo,confirmed:result.confirmed,check});
   }
  }catch(cause){setError({count:rows.length,message:errorText(cause)});}
  finally{lock.current=false;setBusy(false);}
 }
 const recovered=receipt?.confirmed[0];
 return <div className="archive-directory" ref={anchor}>
  <header className="ax-head">
   <button type="button" className="ax-return ax-plain" onClick={onTown} aria-label={uiText('城镇总览')} title={uiText('返回城镇总览')}>
    <Icon name="chevron" size={20}/></button>
   <div className="ax-title">
    <ArchiveDrawer/><h1>{title||uiText('档案馆')}</h1>
    <span className="ax-total" aria-live="polite">{archive.length===1?uiText('1 条已归档会话'):uiText('{0} 条已归档会话',archive.length)}</span>
   </div>
   <button type="button" className="ax-outline" onClick={onShowProjects}><Icon name="folder" size={17}/>{uiText('馆内项目')}<Icon name="chevron" size={14}/></button>
  </header>
  {error&&<div role="alert" className="ax-error">
   <span>{error.count>1?uiText('{0} 条会话操作未确认。{1}',error.count,uiText(error.message)):uiText(error.message)}</span>
   <button type="button" className="ax-plain" aria-label={uiText('关闭')} onClick={()=>setError(undefined)}><Icon name="close"/></button>
  </div>}
  <div className="ax-desk" data-mode={detail&&current?.id===view.selected?'detail':'list'} aria-busy={busy}>
   <section className="ax-left" aria-label={uiText('已归档会话')}>
    <div className="ax-lefttop">
     <label className="ax-find"><Icon name="search" size={17}/>
      <input type="search" value={view.query} placeholder={uiText('搜索会话标题或项目')} aria-label={uiText('搜索会话标题或项目')}
       autoComplete="off" onChange={event=>filter({query:event.target.value})}/>
     </label>
     <div className="ax-tools">
      <label className="ax-filter"><span>{view.project?projectName(view.project):uiText('全部项目')}</span>
       <Icon name="chevron" size={14} style={{transform:'rotate(90deg)'}}/>
       <select aria-label={uiText('按所属项目筛选')} value={view.project} onChange={event=>filter({project:event.target.value})}>
        <option value="">{uiText('全部项目')}</option>
        {[...projects].map(([id,p])=>(projectIds.has(id)||view.project===id)&&<option key={id} value={id}>{p.name}</option>)}
       </select>
      </label>
      <button type="button" className="ax-sort" onClick={()=>filter({oldest:!view.oldest})}>
       <svg width="15" height="15" aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none" style={{transform:view.oldest?'scaleY(-1)':''}}>
        <path d="M3 5h10M3 11h7M3 17h4M17 6v14m-4-4 4 4 4-4"/></svg>
       {view.oldest?uiText('最早更新'):uiText('最近更新')}
      </button>
      <button type="button" className="ax-multi" onClick={()=>selectMany(!multi)} disabled={busy||!multi&&(!available||!shown.length)}>
       {multi?uiText('取消'):uiText('多选')}</button>
     </div>
    </div>
    <div className="ax-list">
     {shown.map(s=><div key={s.id} className={'ax-row'+(current.id===s.id?' is-active':'')+(multi&&picked(s)?' chosen':'')}>
      {multi&&<label className="ax-pick"><input type="checkbox" aria-label={uiText('选择「{0}」',chatTitle(s))}
       checked={picked(s)} disabled={busy||!!reason(s)} onChange={event=>toggle([s],event.target.checked)}/></label>}
      <button type="button" className="ax-open" aria-current={s.id===current.id} title={chatTitle(s)}
       onClick={()=>{setView({...view,selected:s.id});setDetail(true);}}>
       <span className="ax-chat" data-hue={projects.get(s.projectId)?.hue}><ChatIcon/></span>
       <span className="ax-labels"><span className="ax-name">{chatTitle(s)}</span>
        <span className="ax-sub">{projectName(s.projectId)} · {multi&&reason(s)?uiText('暂不可恢复'):archiveAgent(s)}</span></span>
       <time className="ax-time" dateTime={s.updatedAt}>{archiveDate(s.updatedAt,'date')}</time>
      </button>
     </div>)}
     {!shown.length&&<div className="ax-empty">
      <Icon name={filtered?'search':'inbox'} size={32}/>
      <strong>{filtered?uiText('没有匹配的会话'):uiText('暂无已归档会话')}</strong>
      {filtered?<button type="button" onClick={()=>filter({query:'',project:''})}>{uiText('清除筛选')}</button>:uiText('归档后的会话会显示在这里。')}
     </div>}
    </div>
    <footer className="ax-pagebar">
     <span className="ax-count" role="status">{shown.length?uiText('{0} – {1} / {2} 条会话',start+1,start+shown.length,matching.length):uiText('0 条会话')}</span>
     <button type="button" className="ax-plain ax-prev" disabled={!page} aria-label={uiText('上一页')}
      onClick={()=>setView({...view,page:page-1,selected:''})}><Icon name="chevron" size={17}/></button>
     <button type="button" className="ax-plain" disabled={start+shown.length>=matching.length} aria-label={uiText('下一页')}
      onClick={()=>setView({...view,page:page+1,selected:''})}><Icon name="chevron" size={17}/></button>
    </footer>
    {multi&&<div className="ax-batch">
     <label className="ax-selectall"><input ref={all} type="checkbox" disabled={busy||!eligible.length}
      checked={!!pickedHere&&pickedHere===eligible.length} onChange={event=>toggle(eligible,event.target.checked)}/>{uiText('全选本页')}</label>
     <button type="button" className="ax-primary" disabled={busy||!selected.length} onClick={()=>setConfirm(selected)}>
      {busy?uiText('正在保存…'):selected.length?uiText('恢复所选（{0}）',selected.length):uiText('恢复所选')}</button>
    </div>}
   </section>
   <section className="ax-right" aria-label={uiText('会话只读预览')}>
    {current?<><div className="ax-detailhead">
     <button type="button" ref={back} className="ax-mobileback ax-outline" onClick={()=>setDetail(false)}>
      <Icon name="chevron" size={15} style={{transform:'rotate(180deg)'}}/>{uiText('返回列表')}</button>
     <div className="ax-heading"><h2>{chatTitle(current)}</h2>
      <div className="ax-meta"><span className="ax-project"><Icon name="folder" size={15}/>{projectName(current.projectId)}</span>
       <span>{uiText('{0} 更新',archiveDate(current.updatedAt,'long'))}</span></div></div>
     {!multi&&<button type="button" className="ax-recover ax-primary" disabled={busy||!!reason(current)} onClick={()=>void change([current])}>
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
       <path d="M9 4 3 10l6 6M4 10h9a7 7 0 0 1 7 7v3"/></svg>
      {busy?uiText('正在保存…'):current.agent==='antigravity'?uiText('仅在云舱恢复'):uiText('恢复会话')}</button>}
    </div>
    {!!reason(current)&&<p className="ax-note">{uiText(reason(current))}</p>}
    <ArchivePreview key={[current.id,current.projectId,current.agent,current.nativeThreadId,current.executionDriver].join(':')}
     session={current} online={online} active={active&&!busy}/>
    <footer className="ax-foot">
     <span className="ax-source"><Icon name="lock" size={15}/>{uiText('只读预览')}</span>
     <button type="button" disabled={busy} onClick={()=>onSession(current)}>{uiText('查看完整会话')}<Icon name="external" size={14}/></button>
    </footer></>:<div className="ax-empty"><ArchiveDrawer/>{uiText('暂无会话可预览')}</div>}
   </section>
  </div>
  {receipt&&recovered&&<div className="ax-toast" role="status">
   <span>{receipt.undo?uiText('已撤销恢复'):receipt.confirmed.length>1?uiText('已恢复 {0} 条会话',receipt.confirmed.length):
    recovered.projectId===UNGROUPED_PROJECT_ID?uiText('已恢复至未分组会话'):uiText('已恢复至「{0}」',projectName(recovered.projectId))}</span>
   {!receipt.undo&&<button type="button" disabled={busy||!available} onClick={()=>void change(receipt.confirmed,receipt)}>{uiText('撤销')}</button>}
  </div>}
  {confirm&&available&&<RestoreDialog sessions={confirm} projectName={projectName} onCancel={()=>setConfirm(undefined)} onConfirm={()=>void change(confirm)}/>}
 </div>;
}
