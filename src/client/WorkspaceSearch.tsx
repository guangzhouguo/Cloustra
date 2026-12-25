import {uiText} from './language';
import {FileFinderEntry} from './FileFinderEntry';
import type {LibraryEntry,LibraryPage} from '../shared/host-library';
import type {AgentTaskOverview,AgentTaskTarget} from '../shared/agent-task-center';
import {useEffect,useState} from 'react';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import {apiGet,errorText} from './api';
import {useSharedWorkspaceDirectory} from './workspace-directory-client';
import {filterWorkspaceDirectory,sessionInProject} from './app-workspace-client';
import {bytes} from './formatting';
import {Icon} from './icons';

import type {TownFunction} from './town/TownFunctionContext';
interface SearchProps {
 host?:string;phone?:boolean;withBottomNav?:boolean;actions?:TownFunction[];
 openProject?:(id:string)=>void;
 openTask?:(target:AgentTaskTarget)=>void;
 openFile?:(entry:LibraryEntry)=>void;
 open:(session:AppWorkspaceSession,projectId?:string)=>void;
}
type SearchGroup<T>={query:string;rows:T[];failed:boolean};

// A slow file listing must not hold up project, session or task results.
function useSearchGroup<T>(keyword:string,read:(query:string,signal:AbortSignal)=>Promise<T[]>){
 const [result,setResult]=useState<SearchGroup<T>>();
 useEffect(()=>{
  if(!keyword)return;
  const controller=new AbortController();
  const timer=setTimeout(async()=>{
   try{
    const rows=await read(keyword,controller.signal);
    if(!controller.signal.aborted)setResult({query:keyword,rows,failed:false});
   }catch{
    if(!controller.signal.aborted)setResult({query:keyword,rows:[],failed:true});
   }
  },220);
  return ()=>{clearTimeout(timer);controller.abort();};
 },[keyword,read]);
 return result?.query===keyword?result:undefined;
}
async function searchTasks(keyword:string,signal:AbortSignal){
 const {tasks}=await apiGet<AgentTaskOverview>('/api/orchestration/overview',signal);
 return tasks.filter(t=>t.title.toLocaleLowerCase().includes(keyword.toLocaleLowerCase()));
}
async function searchFiles(keyword:string,signal:AbortSignal){
 const {items}=await apiGet<LibraryPage>('/api/files?'+new URLSearchParams({view:'files',q:keyword}),signal);
 if(!Array.isArray(items))throw Error('主机文件列表不可用');
 return items;
}

const phoneShortcuts=new Set(['全部项目','最近会话','文件中心','应用中心']);
const bottomNavLinks=new Set(['全部项目','最近会话','文件中心']);
const extraShortcuts=new Set(['应用中心','任务','邮箱','设置']);
export function WorkspaceSearch({host,phone,withBottomNav,open,openProject,openTask,openFile,actions}:SearchProps){
 const {directory,error:directoryError}=useSharedWorkspaceDirectory(true);
 const error=directoryError?errorText(directoryError):'';
 const [query,setQuery]=useState('');
 const keyword=query.trim();
 const tasks=useSearchGroup(openTask?keyword:'',searchTasks);
 const files=useSearchGroup(openFile?keyword:'',searchFiles);
 const pending=[openTask&&!tasks&&'任务',openFile&&!files&&'主机文件'].filter(Boolean);
 const result=directory&&filterWorkspaceDirectory(directory,query,'all');
 const shortcuts=withBottomNav?extraShortcuts:phoneShortcuts;
 const functions=actions?.filter(item=>(!!keyword||!withBottomNav||!bottomNavLinks.has(item.label))&&(item.label+' '+uiText(item.label)+' '+item.group+' '+uiText(item.group)+' '+(item.keywords??'')).toLocaleLowerCase().includes(keyword.toLocaleLowerCase()));
 const primary=functions?.filter((item,index)=>(phone?shortcuts.has(item.label):index<4)||item.group==='当前会话');
 const more=functions?.filter(item=>!primary?.includes(item));
 const cards=(items:TownFunction[])=><div className="function-actions" aria-label={uiText('功能')}>{items.map(item=><button key={item.label} aria-label={uiText(item.label)} aria-description={uiText(item.group)} onClick={item.run}><Icon name={item.group==='图书馆'?'folder':item.group==='应用'?'apps':'compass'} size={19}/><span>{uiText(item.label)}<small>{phone&&item.label==='浏览器扩展'?uiText('需桌面客户端安装'):uiText(item.group)}</small></span><Icon name="chevron" size={15}/></button>)}</div>;
 return <div className={'work-search'+(actions?' function-search':'')}><label>{actions&&<Icon name="search" size={18}/ >}{actions?<span className="sr-only">{uiText('找功能')}</span>:openFile?uiText('搜索当前设备'):uiText('项目或会话名称')}<input autoFocus type="search" value={query} placeholder={actions?(host?uiText('在{0}搜索',host):uiText('搜索功能、项目或文件')):openFile?uiText('搜索项目、会话、任务或文件'):uiText('搜索项目与会话')} onChange={event=>setQuery(event.target.value)}/></label>
   {!!functions?.length&&<section className="function-matches"><h3>{keyword?uiText('功能'):uiText('常用功能')}</h3>{cards(keyword?functions:primary??[])}</section>}
   {!keyword&&!!more?.length&&<details className="function-more"><summary>{uiText('全部功能')}</summary>{cards(more)}</details>}
   {openFile&&<FileFinderEntry query={keyword}/>}
   {error&&<p role="alert">{uiText(error)}</p>}{!directory&&!error&&<p role="status">{uiText('正在读取项目目录…')}</p>}
   {actions&&!!keyword&&!!result?.projects.length&&<h3 className="workspace-result-heading">{uiText('项目与会话')}</h3>}
   {(!actions||!!keyword)&&result?.projects.map(project=>{
    const sessions=result.sessions.filter(session=>sessionInProject(session,project.id));
    return <section key={project.id} className="find-results">
     {openProject&&!project.systemGroup&&!project.collaboration?
      <button type="button" className="find-project" aria-label={uiText('打开项目 ')+project.name} onClick={()=>openProject(project.id)}>
       <Icon name="folder" size={17}/><strong>{project.name}</strong><small>{uiText('进入项目')}</small><Icon name="chevron" size={15}/>
      </button>:<h3>{project.name}</h3>}
     {sessions.map(session=><button key={session.id} onClick={()=>open(session,project.id)}><Icon name="chat" size={17}/><span>{session.title||uiText('未命名会话')}{session.archived&&<small>{uiText('已归档')}</small>}</span><Icon name="chevron" size={15}/></button>)}
    </section>;
   })}
   {!!tasks?.rows.length&&<section><h3>{uiText('任务')}</h3>{tasks.rows.map(t=><button key={t.kind+t.id} onClick={()=>openTask?.(t)}>{t.title}</button>)}</section>}
   {tasks?.failed&&<p role="status">{uiText('任务搜索暂时不可用。')}</p>}
   {!!files?.rows.length&&<section className="find-results"><h3>{uiText('主机文件')}</h3>{files.rows.map(f=><button key={f.id} onClick={()=>openFile?.(f)}><Icon name={f.kind==='folder'?'folder':'file'} size={17}/><span>{f.name}<small>{f.kind==='folder'?uiText('文件夹'):bytes(f.size)}</small></span><Icon name="chevron" size={15}/></button>)}</section>}
   {files?.failed&&<p role="status">{uiText('主机文件搜索暂时不可用。')}</p>}
   {keyword&&pending.length>0&&<p role="status">{uiText('正在搜索')}{pending.map(label=>uiText(String(label))).join(uiText('和'))}…</p>}
   {(!actions||!!keyword)&&!functions?.length&&result&&!result.projects.length&&!error&&!pending.length&&!files?.failed&&!tasks?.failed&&!files?.rows.length&&!tasks?.rows.length&&<p>{uiText('没有匹配的结果。')}</p>}
 </div>;
}
