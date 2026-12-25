import {interfaceLanguage,uiText} from './language';
import type {FileManagerPage,FileSession} from '../shared/file-manager';
import {ApiResponseError} from './api';

export const oldCatalogNotice='主机尚不支持按会话查看 M 文件，已切回原文件目录。请更新主机后重试。';
export function checkSessionCatalog(page:FileManagerPage) {
 // Some older hosts ignore unknown filters. Never label their general catalog as M files.
 if(!Array.isArray(page.sessions))throw new ApiResponseError(uiText(oldCatalogNotice),400);
}
export function unsupportedSessionCatalog(error:unknown) {
 return error instanceof ApiResponseError&&(error.status===400||error.status===404);
}
export function shortSessionName(threadId:string) {
 return uiText('会话 {0}',threadId.slice(-8));
}

type SessionChoice={label:string;count:number};
export function fileSessionLabels(sessions?:FileSession[],current?:string,sessionTitle?:string){
 const labels=new Map<string,SessionChoice>(),seen=new Set<string>(),duplicates=new Set<string>();
 for(const session of sessions??[]){
  const id=session.threadId;
  const title=session.title?.trim()||(id===current?sessionTitle?.trim():'')||shortSessionName(id);
  const label=[id===current?uiText('当前会话'):'',title,session.projectName].filter(Boolean).join(' · ');
  if(seen.has(label))duplicates.add(label);
  seen.add(label);labels.set(id,{label,count:session.count});
 }
 for(const [id,choice] of labels)if(duplicates.has(choice.label))choice.label+=' · '+id.slice(-8);
 return new Map([...labels].sort(([a,left],[b,right])=>Number(b===current)-Number(a===current)||left.label.localeCompare(right.label,interfaceLanguage())));
}

export function FileSessionFilter({labels,value,onChange,disabled,mspace=true,project=false,sourceProject}:{
 mspace?:boolean;project?:boolean;sourceProject?:{threadId:string;name?:string};
 labels:Map<string,SessionChoice>;value:string;onChange:(id:string)=>void;disabled:boolean;
}){
 return <select aria-label={mspace?uiText('按会话筛选 M 文件'):uiText('按来源会话筛选')} disabled={disabled} value={value} onChange={e=>onChange(e.target.value)}>
  <option value="">{uiText('全部会话')}{labels.size?`（${labels.size}）`:''}</option>
  {project&&<option value="project">{uiText('当前项目')}</option>}
  {sourceProject&&<option value={'project:'+sourceProject.threadId}>{uiText('所属项目')}{sourceProject.name?' · '+sourceProject.name:''}</option>}
  {value&&!value.startsWith('project')&&!labels.has(value)&&<option value={value}>{shortSessionName(value)}</option>}
  {[...labels].map(([id,{label,count}])=><option key={id} value={id}>{uiText(label)} · {count}{uiText(' 项')}</option>)}
 </select>;
}
