import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {WorkspaceStore} from './agent-workspace.js';
import type {AppWorkspaceSession} from '../shared/agent-workspace.js';
import type {SessionDetail,SessionHistoryPage,SessionItem} from '../shared/types.js';
import {historySearchSnippet,searchableItemText,type NativeHistorySearchPage,type WorkspaceHistorySearchPage} from '../shared/history-search.js';
import {savedHistoryCursor,savedSourceItems,workspaceRevision} from './workspace-display.js';
const hex=z.string().regex(/^[a-f0-9]{64}$/),position=z.discriminatedUnion('mode',[
 z.object({mode:z.literal('native'),before:z.string().min(1).max(8192)}).strict(),
 z.object({mode:z.literal('saved'),index:z.number().int().min(0).max(1000000),end:z.number().int().nonnegative(),revision:hex}).strict(),
]);
const cursorSchema=z.object({version:z.literal(1),session:z.string().uuid(),native:z.string().uuid(),query:hex,position}).strict();
const fail=(message:string,status=400)=>Object.assign(Error(message),{status});
export interface HistorySearchInput {query:string;before?:string;limit?:number}
interface Options {record:AppWorkspaceSession;store:WorkspaceStore;searchNative?:(id:string,input:HistorySearchInput)=>Promise<NativeHistorySearchPage>;project:<T extends SessionDetail|SessionHistoryPage>(source:T)=>Promise<T>}
export async function searchWorkspaceHistory({record,store,searchNative,project}:Options,input:HistorySearchInput):Promise<WorkspaceHistorySearchPage>{
 const query=input.query.trim();if(!query||query.length>200)throw fail('请填写 1–200 字的搜索内容。');
 const limit=Math.max(1,Math.min(200,input.limit??200)),native=record.nativeThreadId,hash=createHash('sha256').update(query).digest('hex');
 const empty:Pick<WorkspaceHistorySearchPage,'sessionId'|'nativeThreadId'|'hits'|'nextCursor'|'scanned'|'partial'>={sessionId:record.id,nativeThreadId:native,hits:[],nextCursor:null,scanned:0,partial:true};
 if(!native)return {...empty,source:'unavailable',note:'此会话暂无可搜索的原生历史来源。'};
 let current:z.infer<typeof position>|undefined;
 if(input.before){try{if(input.before.length>16384)throw Error();const bytes=Buffer.from(input.before,'base64url');if(bytes.toString('base64url')!==input.before)throw Error();const parsed=cursorSchema.parse(JSON.parse(bytes.toString('utf8')));if(parsed.session!==record.id||parsed.native!==native||parsed.query!==hash)throw Error();current=parsed.position;}catch{throw fail('搜索位置与当前会话或搜索词不匹配，请重新搜索。');}}
 const encode=(next:z.infer<typeof position>)=>Buffer.from(JSON.stringify({version:1,session:record.id,native,query:hash,position:next})).toString('base64url');
 if(current?.mode!=='saved'&&searchNative){
  let page:NativeHistorySearchPage|undefined;
  try{page=await searchNative(native,{query,limit,before:current?.mode==='native'?current.before:undefined});}
  catch(error){if([400,401,403,409].includes((error as {status?:number}).status??0)||(error as Error).name==='AbortError')throw error;}
  if(page){if(page.threadId!==native)throw fail('搜索记录来源不匹配。',409);return {sessionId:record.id,nativeThreadId:native,hits:page.hits,scanned:page.scanned,partial:page.partial,source:'native',nextCursor:page.nextCursor?encode({mode:'native',before:page.nextCursor}):null,note:page.partial?'部分源记录无法读取，结果可能不完整。':''};}
 }
 let index=current?.mode==='saved'?current.index:0,source=store.savedSearchSource(native,index);
 if(!source&&index===0)source=store.savedSearchSource(native,++index);
 if(!source)return {...empty,source:'unavailable',note:'原生历史暂不可读取，主机也没有可搜索的保存记录。'};
 const value=await project(source.value),revision=workspaceRevision(value),items=savedSourceItems(value,true);
 if(current?.mode==='saved'&&current.revision!==revision)throw fail('保存记录已更新，请重新搜索。',409);
 const end=current?.mode==='saved'?current.end:items.length;if(end>items.length)throw fail('保存记录搜索位置无效。');
 const start=Math.max(0,end-limit),hits=items.slice(start,end).flatMap((recordItem,offset)=>{const snippet=historySearchSnippet(searchableItemText(recordItem),query);return snippet?[{itemId:recordItem.id,...(recordItem.turnId?{turnId:recordItem.turnId}:{}),role:recordItem.role,kind:recordItem.kind,timestamp:recordItem.timestamp,snippet,before:savedHistoryCursor(record,source!.key,value,start+offset+1,true)}]:[];});
 let nextCursor:string|null=null;
 if(start>0)nextCursor=encode({mode:'saved',index,end:start,revision});else{const next=store.savedSearchSource(native,index+1);if(next){const nextValue=await project(next.value);nextCursor=encode({mode:'saved',index:index+1,end:savedSourceItems(nextValue,true).length,revision:workspaceRevision(nextValue)});}}
 return {sessionId:record.id,nativeThreadId:native,hits,nextCursor,scanned:end-start,partial:true,source:'saved',note:'原生历史暂不可读取，仅搜索主机已保存的记录。'};
}
