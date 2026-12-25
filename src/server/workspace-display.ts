import {EMPTY_SESSION_USAGE} from '../shared/types.js';
import {collectionPage} from './remote/collection.js';
import type {AppWorkspaceDirectory} from '../shared/agent-workspace.js';
export function displayDirectoryProject(original:AppWorkspaceDirectory['projects'][number]){
 return Buffer.byteLength(JSON.stringify(original))<=256*1024?original:{...original,name:original.name.slice(0,2000),roots:original.roots.slice(0,1).map(root=>root.slice(0,4096)),nativeProjectId:null,recordUrl:`/api/workspace/projects/${original.id}/record?revision=${workspaceRevision(original)}`};
}
export function displayDirectorySession(original:AppWorkspaceSession,source=original){
 return Buffer.byteLength(JSON.stringify(original))<=256*1024?original:{...original,title:original.title.slice(0,2000),cwd:original.cwd.slice(0,4096),summary:null,recordUrl:`/api/workspace/sessions/${original.id}/record?source=catalog&revision=${workspaceRevision(source)}`};
}
export function workspaceDirectoryPage(directory:AppWorkspaceDirectory,query:{pages?:'true';cursor?:string}):AppWorkspaceDirectory {
 if(!query.pages){
  if(query.cursor)throw Object.assign(Error('目录分页需要 pages=true。'),{status:400});
  if(Buffer.byteLength(JSON.stringify(directory))>4*1024*1024)throw Object.assign(Error('项目目录较大，请更新界面以完整分批读取。'),{status:413});
  return directory;
 }
 const rows=[...directory.projects.map(project=>({id:project.id,kind:'project' as const,value:directory.liveCursor?project:displayDirectoryProject(project)})),
   ...directory.sessions.map(session=>({id:session.id,kind:'session' as const,value:directory.liveCursor?session:displayDirectorySession(session)}))];
 const page=collectionPage('app-workspace-directory',rows,query.cursor,{preserveOrder:true});
 return {liveCursor:directory.liveCursor,projects:page.items.flatMap(row=>row.kind==='project'?[row.value]:[]),sessions:page.items.flatMap(row=>row.kind==='session'?[row.value]:[]),capabilities:directory.capabilities,importState:directory.importState,projectOrderRevision:directory.projectOrderRevision,observedAt:directory.observedAt,sync:directory.sync,page:{nextCursor:page.nextCursor,totalProjects:directory.projects.length,totalSessions:directory.sessions.length}};
}

import {createHash} from 'node:crypto';
import type {AppWorkspaceSession} from '../shared/agent-workspace.js';
import type {SessionItem,SessionDetail,SessionHistoryPage} from '../shared/types.js';
export const workspaceRevision=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const failure=(status:number,message:string)=>Object.assign(Error(message),{status});
export const savedCursorPrefix='app-saved.';
type SavedSource=SessionDetail|SessionHistoryPage;
export function savedSourceItems(source:SavedSource,expanded=false):SessionItem[]{const leaves=(items:SessionItem[]):SessionItem[]=>items.flatMap(item=>item.activityItems?.length?leaves(item.activityItems):[item]);return expanded?leaves(source.items):source.items;}
/** Only fields already visible in conversation display are exported. In
 * particular adapter image locators and unknown native/internal keys are absent. */
export function publicSavedItem(item:SessionItem):SessionItem {
 const keys=['id','turnId','clientRequestId','assistantPhase','asyncQuestions','turnStatus','turnStartedAt','turnCompletedAt','turnDurationMs','revision','role','text','sourceText','images','hasUnshownAttachments','kind','timestamp','activityStatus','activityLabel','activitySteps','exitCode','readWarning'] as const;
 const value=Object.fromEntries(keys.filter(key=>item[key]!==undefined).map(key=>[key,item[key]])) as unknown as SessionItem;
 if(item.activityItems)value.activityItems=item.activityItems.map(publicSavedItem);
 return value;
}
export function publicSavedSource<T extends SavedSource>(source:T):T {
 // Source roots are existing public SessionDetail/HistoryPage shapes. Construct
 // them explicitly so DB/schema extensions can never become an export surface.
 if('session' in source){const {id,sourceId,provider,title,cwd,model,updatedAt,archived,state,stateSource,latestTurn,capabilities}=source.session;
  return {session:{id,sourceId,provider,title,cwd,model,updatedAt,archived,state,stateSource,latestTurn,capabilities},items:source.items.map(publicSavedItem),historyPage:source.historyPage,latestTurn:source.latestTurn,coverage:source.coverage,coverageNote:source.coverageNote,totalItems:source.totalItems,usage:EMPTY_SESSION_USAGE,observedAt:source.observedAt,nativeActivity:null} as T;
 }
 return {threadId:source.threadId,items:source.items.map(publicSavedItem),nextCursor:source.nextCursor,hasMore:source.hasMore,observedAt:source.observedAt} as T;
}
export function savedCursor(value:string,record:AppWorkspaceSession):{source:string;revision:string;end:number;expanded:boolean}{
 let data:unknown;try{data=JSON.parse(Buffer.from(value.slice(savedCursorPrefix.length),'base64url').toString());}catch{throw failure(400,'保存历史分页位置无效。');}
 if(!Array.isArray(data)||![6,7].includes(data.length)||data.length===7&&data[6]!==true||data[0]!==1||typeof data[3]!=='string'||! /^(snapshot|[a-f0-9]{64})$/.test(data[3])||typeof data[4]!=='string'||! /^[a-f0-9]{64}$/.test(data[4])||!Number.isSafeInteger(data[5])||data[5]<1)throw failure(400,'保存历史分页位置无效。');
 if(data[1]!==record.id||data[2]!==record.projectId)throw failure(404,'保存历史不属于当前会话。');
 return {source:data[3],revision:data[4],end:data[5],expanded:data[6]===true};
}
export function savedHistoryCursor(record:AppWorkspaceSession,sourceKey:string,source:SavedSource,end:number,expanded=false):string {
 if(!Number.isSafeInteger(end)||end<1||end>savedSourceItems(source,expanded).length)throw failure(400,'保存历史分页位置无效。');
 return savedCursorPrefix+Buffer.from(JSON.stringify([1,record.id,record.projectId,sourceKey,workspaceRevision(source),end,...(expanded?[true]:[])])).toString('base64url');
}
export function savedDisplayPage(record:AppWorkspaceSession,sourceKey:string,source:SavedSource,limit:number,end=source.items.length,expanded=false){
 const sourceItems=savedSourceItems(source,expanded);
 if(end>savedSourceItems(source,expanded).length)throw failure(400,'保存历史分页位置无效。');
 const revision=workspaceRevision(source),recordUrl=`/api/workspace/sessions/${record.id}/record?source=${sourceKey}&revision=${revision}`;
 const items:SessionItem[]=[];let start=end,bytes=0;
 while(start>0&&items.length<limit){
  const original=sourceItems[start-1],size=Buffer.byteLength(JSON.stringify(original));
  const item:SessionItem=size>256*1024?{id:original.id,turnId:original.turnId,role:original.role,kind:original.kind==='activityGroup'?'savedRecord':original.kind,text:original.text.slice(0,16000),timestamp:original.timestamp,recordUrl}:original;
  const length=Buffer.byteLength(JSON.stringify(item));if(items.length&&bytes+length>2*1024*1024)break;
  items.unshift(item);bytes+=length;start--;
 }
 const next=start>0?savedCursorPrefix+Buffer.from(JSON.stringify([1,record.id,record.projectId,sourceKey,revision,start,...(expanded?[true]:[])])).toString('base64url'):'session'in source?source.historyPage?.before??null:source.nextCursor;
 const hasMore=start>0||('session'in source?source.historyPage?.hasMore===true:source.hasMore);
 return {items,nextCursor:next,hasMore};
}
