import {importAgents,workspaceAgentName,type ImportAgent} from '../shared/agent-workspace';
import {agentNotice,uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import type {AppWorkspaceDirectory,WorkspaceImportCandidate,WorkspaceImportCatalog,WorkspaceImportResult} from '../shared/agent-workspace';
import {apiGet,errorText,getAccessMode} from './api';
import {workspaceMutation,checkWorkspaceMutation} from './app-workspace-mutations';
import {pendingRemoteMutations,RemoteUncertainError} from './remote-transport';
import {Icon} from './icons';
import type {TownBuildingId} from '../shared/town-buildings';
import './workspace-import.css';

type Project=Extract<WorkspaceImportCandidate,{kind:'project'}>;
type Session=Extract<WorkspaceImportCandidate,{kind:'session'}>;
export function WorkspaceImport({directory,online,onChanged,building,compact}:{directory:AppWorkspaceDirectory|null;online:boolean;onChanged:()=>void;building?:{id:TownBuildingId;name:string};compact?:boolean}){
 const sources=importAgents.filter(agent=>directory?.capabilities?.importAgents?.includes(agent)??agent==='codex');
 const [choice,setChoice]=useState<ImportAgent>('codex');
 const agent=sources.includes(choice)?choice:'codex';
 const [open,setOpen]=useState(false),[items,setItems]=useState<WorkspaceImportCandidate[]|null>(null),[search,setSearch]=useState(''),[note,setNote]=useState('');
 const [projects,setProjects]=useState(new Set<string>()),[sessions,setSessions]=useState(new Set<string>());
 const [loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[uncertain,setUncertain]=useState<string|null>(null),[journalReady,setJournalReady]=useState(false),[reload,setReload]=useState(0);
 const mounted=useRef(true),lock=useRef(false),dialog=useRef<HTMLDivElement>(null);
 const initial=!building&&directory?.importState?.completed===false,supported=directory?.capabilities?.selectiveImport===true&&(!building||directory.capabilities.townImport===true);
 useEffect(()=>{
  mounted.current=true;
  if(getAccessMode()!=='public')setJournalReady(true);
  else void pendingRemoteMutations().then(rows=>{if(mounted.current){setUncertain(rows.find(row=>row.operation==='workspace.importSelection')?.requestId??null);setJournalReady(true);}}).catch(cause=>{if(mounted.current)setError(errorText(cause));});
  return()=>{mounted.current=false;};
 },[]);
 useEffect(()=>{
  if(!open||!online||!supported)return;
  const controller=new AbortController();setLoading(true);setError('');setItems(null);setProjects(new Set());setSessions(new Set());
  void (async()=>{
   try{
    const rows:WorkspaceImportCandidate[]=[],seen=new Set<string>();let cursor:string|null=null,total:number|undefined,partial=false;
    do{
     const params=new URLSearchParams();
     if(agent!=='codex')params.set('agent',agent);
     if(cursor)params.set('cursor',cursor);
     const page:WorkspaceImportCatalog=await apiGet('/api/workspace/imports'+(params.size?'?'+params:''),controller.signal);
     if(!page||!Array.isArray(page.items)||!Number.isSafeInteger(page.total)||page.total<0||total!==undefined&&page.total!==total)throw Error('Agent 候选目录已改变，请刷新后重新选择。');
     total=page.total;partial ||= page.partial;rows.push(...page.items);cursor=page.nextCursor;
     if(cursor&&(typeof cursor!=='string'||seen.has(cursor)))throw Error('Agent 候选分页无效，请刷新重试。');
     if(cursor)seen.add(cursor);
    }while(cursor);
    if(rows.length!==total||new Set(rows.map(row=>row.id)).size!==rows.length)throw Error('Agent 候选尚未完整读取，请刷新重试。');
    if(!controller.signal.aborted){setItems(rows);setNote(partial?'当前只能读取部分 Agent 目录；只会导入这里列出且已勾选的内容。':'只导入本次选择；不会自动收进 Agent 以后新增的任务。');}
   }catch(cause){if(!controller.signal.aborted)setError(errorText(cause));}
   finally{if(!controller.signal.aborted)setLoading(false);}
  })();return()=>controller.abort();
 },[open,online,supported,reload,agent]);
 useEffect(()=>{
  // Reveal the inline panel within its sidebar, without moving keyboard focus.
  const tree=dialog.current?.closest<HTMLElement>('.codex-sidebar-tree');if(open&&tree&&dialog.current)tree.scrollTop+=dialog.current.getBoundingClientRect().top-tree.getBoundingClientRect().top;
 },[open]);
 const accept=(result:unknown)=>{
  const value=result as WorkspaceImportResult;
  if(!value||value.completed!==true||!Number.isSafeInteger(value.importedProjects)||!Number.isSafeInteger(value.importedSessions))throw Error('导入回执不完整，请核对原操作。');
  setUncertain(null);setOpen(false);setItems(null);setNotice(building?'已核对导入结果，正在更新房间目录。':value.importedSessions||value.importedProjects?uiText('已导入 {0} 个项目、{1} 条会话。',value.importedProjects,value.importedSessions):'已保存选择，可随时再导入。');onChanged();
 };
 const submit=async(skip=false,check=false)=>{
  if(lock.current||!online||!journalReady||!check&&uncertain)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const result=check?(await checkWorkspaceMutation(uncertain!)).body:await workspaceMutation<WorkspaceImportResult>('/api/workspace/imports',{...(agent==='codex'||skip?{}:{agent}),projectKeys:skip?[]:[...projects],sessionIds:skip?[]:[...sessions],...(building?{buildingId:building.id}:{})});
   if(mounted.current)accept(result);
  }catch(cause){if(mounted.current){if(cause instanceof RemoteUncertainError)setUncertain(cause.requestId);setError(errorText(cause));}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 if(!supported)return building?<p className="town-muted">{online?uiText('更新主机后，可在这里导入已有会话。'):uiText('连接主机后，可导入已有会话。')}</p>:null;
 const query=search.trim().toLocaleLowerCase(),matches=(text:string)=>text.toLocaleLowerCase().includes(query);
 const allSessions=(items??[]).filter((row):row is Session=>row.kind==='session'),allProjects=(items??[]).filter((row):row is Project=>row.kind==='project');
 const visible=(project:Project|null)=>allSessions.filter(row=>row.projectKey===(project?.id??null)&&(!query||matches(row.title)||!!project&&matches(project.name)));
 const toggle=(id:string,checked:boolean,set:typeof setProjects)=>set(before=>{const next=new Set(before);if(checked)next.add(id);else next.delete(id);return next;});
 const sessionRow=(row:Session)=><label className="workspace-import-session" key={row.id}><input type="checkbox" aria-label={uiText('会话 {0}', row.title||uiText('未命名会话'))} checked={!building&&row.imported||sessions.has(row.id)} disabled={busy||!building&&row.imported||!!uncertain} onChange={e=>toggle(row.id,e.target.checked,setSessions)}/><span>{row.title||uiText('未命名会话')}<small>{row.imported?building?uiText('已导入，可复用'):uiText('已导入'):row.archived?uiText('已归档'):row.cwd||uiText('无工作目录')}</small></span></label>;
 return <div className="workspace-import">
  {initial&&!open&&<p>{uiText('这是云舱自己的项目与会话。可选择导入 Agent 的已有任务，也可直接新建项目。')}</p>}
  <div className="workspace-import-entry"><button type="button" disabled={!online||busy} aria-label={compact?uiText('导入已有会话'):undefined} onClick={()=>{setOpen(value=>!value);setError('');setSearch('');}}><Icon name={compact?'inbox':'folder'} size={16}/>{compact?uiText('导入会话'):building?uiText('导入已有会话'):uiText('导入 Agent 项目／会话')}</button>{initial&&!open&&<button type="button" disabled={!online||busy||!!uncertain||!journalReady} onClick={()=>void submit(true)}>{uiText('暂不导入')}</button>}</div>
  {open&&<div ref={dialog} role="dialog" aria-label={uiText('选择导入 Agent 项目与会话')} className="workspace-import-dialog" onKeyDown={e=>{if(e.key==='Escape'&&!busy)setOpen(false);}}>
   <div className="workspace-import-heading"><strong>{uiText('选择导入')}</strong><button type="button" aria-label={uiText('关闭导入选择')} disabled={busy} onClick={()=>setOpen(false)}><Icon name="close" size={17}/></button></div>
   {sources.length>1&&<div className="workspace-import-sources" role="group" aria-label={uiText('会话来源')}>
    {sources.map(source=><button key={source} type="button" aria-pressed={agent===source} disabled={busy||!!uncertain}
     onClick={()=>{
      if(source===agent)return;
      setItems(null);setProjects(new Set());setSessions(new Set());setSearch('');setChoice(source);
     }}>{uiText(workspaceAgentName(source))}</button>)}
   </div>}
   <p>{uiText('选择要导入的 {0} 会话，保留原有历史。',workspaceAgentName(agent))}</p>
   {building&&<p>{uiText('所选会话所在的整个房间将移至「{0}」。',building.name)}</p>}
   <input type="search" aria-label={uiText('搜索 Agent 项目或会话')} placeholder={uiText('搜索项目或会话…')} value={search} onChange={e=>setSearch(e.target.value)}/>
   <div className="workspace-import-list" aria-busy={loading}>
    {loading?<p role="status">{uiText('正在读取 Agent 目录…')}</p>:items&&<>
     {allProjects.map(project=>{
      const children=visible(project);if(query&&!matches(project.name)&&!children.length)return null;
      const pending=children.filter(row=>building||!row.imported),selected=pending.filter(row=>sessions.has(row.id)).length,checked=pending.length>0?selected===pending.length:!building&&project.imported||projects.has(project.id);
      return <section key={project.id}><label className="workspace-import-project"><input type="checkbox" aria-label={uiText('项目 {0}', project.name)} checked={checked} ref={node=>{if(node)node.indeterminate=!checked&&(selected>0||projects.has(project.id));}} disabled={busy||!!uncertain||!building&&project.imported&&!pending.length} onChange={e=>{
       const check=e.target.checked;toggle(project.id,check,setProjects);setSessions(before=>{const next=new Set(before);for(const row of pending)if(check)next.add(row.id);else next.delete(row.id);return next;});
      }}/><span>{project.name}<small>{children.length}{uiText(' 条')}{project.imported?uiText(' · 项目已导入'):''}</small></span></label>{children.map(sessionRow)}</section>;
     })}
     {!!visible(null).length&&<section><strong>{uiText('未分组会话')}</strong>{visible(null).map(sessionRow)}</section>}
     {!items.length&&<p>{uiText('Agent 当前没有可读取的项目或会话。')}</p>}
    </>}
   </div>
   {items&&<small>{uiText(note)}</small>}
   <div className="workspace-import-actions"><span>{uiText('已选 ')}{sessions.size}{uiText(' 条会话')}</span><button type="button" disabled={!online||busy||loading} onClick={()=>setReload(n=>n+1)}>{uiText('刷新')}</button><button type="button" disabled={!online||busy||loading||!journalReady||!!uncertain||!items||!projects.size&&!sessions.size} onClick={()=>void submit()}>{busy?uiText('正在保存…'):uiText('导入所选')}</button>{initial&&<button type="button" disabled={!online||busy||!!uncertain||!journalReady} onClick={()=>void submit(true)}>{uiText('暂不导入')}</button>}</div>
  </div>}
  {uncertain&&<p role="status">{uiText('导入结果待核对，不会自动重发。')}<button type="button" disabled={!online||busy} onClick={()=>void submit(false,true)}>{uiText('核对导入结果')}</button></p>}
  {error&&<p role="alert" className="codex-create-error">{agentNotice(error)}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
 </div>;
}
