import type {CodexSidebar,CodexSidebarSection,CodexSidebarProject} from '../../shared/codex-sidebar.js';
import type {SessionSummary} from '../../shared/types.js';
import {collectionPage} from './collection.js';
type Unit={id:string;section:Omit<CodexSidebarSection,'threads'|'projects'>;project?:Omit<CodexSidebarProject,'threads'>;thread?:SessionSummary};
/** Native group order is preserved. Empty sections/projects remain traversable. */
export function sidebarPage(sidebar:CodexSidebar,scope:string,cursor?:string):CodexSidebar {
 const units:Unit[]=[];let index=0;
 for(const {threads,projects,...section} of sidebar.sections){
  if(!threads.length&&!projects.length)units.push({id:String(index++),section});
  for(const thread of threads)units.push({id:String(index++),section,thread});
  for(const {threads,...project} of projects){if(!threads.length)units.push({id:String(index++),section,project});for(const thread of threads)units.push({id:String(index++),section,project,thread});}
 }
 const page=collectionPage(scope,units,cursor,{preserveOrder:true,limit:500}),sections:CodexSidebarSection[]=[];
 for(const unit of page.items){let section=sections.find(row=>row.id===unit.section.id);if(!section){section={...unit.section,threads:[],projects:[]};sections.push(section);}if(unit.project){let project=section.projects.find(row=>row.id===unit.project!.id);if(!project){project={...unit.project,threads:[]};section.projects.push(project);}if(unit.thread)project.threads.push(unit.thread);}else if(unit.thread)section.threads.push(unit.thread);}
 const loaded=page.items.filter(row=>row.thread).length;
 return {...sidebar,sections,loaded,nextCursor:page.nextCursor,partial:sidebar.partial||!!page.nextCursor,note:[sidebar.note,...(page.nextCursor?['还有会话未加载，请点击“更多会话”。']:[])].filter(Boolean).join(' ')};
}
