import type {WorkspaceHistorySearchPage,HistorySearchHit} from '../../shared/history-search';
export interface SearchSession {id:string;nativeThreadId:string|null;title:string}
export interface OfficeSearchHit extends HistorySearchHit {sessionId:string;nativeThreadId:string}
interface Job {sessionId:string;before?:string}
export interface OfficeSearchState {key:string;hits:OfficeSearchHit[];remaining:Job[];seen:string[];completed:string[];scanned:number;notes:Record<string,string>;errors:Record<string,string>;partial:boolean}
type Read=(path:string,signal:AbortSignal)=>Promise<unknown>;
export const officeHistorySearchKey=(sessions:readonly SearchSession[],query:string)=>JSON.stringify([query,sessions.map(s=>[s.id,s.nativeThreadId])]);
export async function runOfficeHistorySearch(sessions:readonly SearchSession[],query:string,options:{read:Read;signal:AbortSignal;onProgress?:(state:OfficeSearchState)=>void;previous?:OfficeSearchState;batchHits?:number;batchPages?:number}):Promise<OfficeSearchState>{
 const key=officeHistorySearchKey(sessions,query),previous=options.previous?.key===key?options.previous:undefined;
 const state:OfficeSearchState=previous?{...previous,hits:[...previous.hits],remaining:[...previous.remaining],seen:[...previous.seen],completed:[...previous.completed],notes:{...previous.notes},errors:{...previous.errors}}:{key,hits:[],remaining:sessions.map(s=>({sessionId:s.id})),seen:[],completed:[],scanned:0,notes:{},errors:{},partial:false};
 let pages=0,lastUpdate=0,reportedHits=-1;
 const inFlight=new Set<Job>();
 const start=state.hits.length,records=new Map(sessions.map(s=>[s.id,s])),seen=new Set(state.seen),hits=new Set(state.hits.map(h=>JSON.stringify([h.sessionId,h.turnId??'',h.itemId])));
 // A progress snapshot can become the resume point when the user stops a long search.
 // Pending reads must remain queued, and only successfully checked cursors count as seen.
 const snapshot=()=>({...state,hits:[...state.hits],remaining:[...inFlight,...state.remaining],seen:[...seen],completed:[...state.completed],notes:{...state.notes},errors:{...state.errors}});
 const publish=()=>{
  options.signal.throwIfAborted();
  if(!options.onProgress)return;
  const now=Date.now();
  if(reportedHits===state.hits.length&&now-lastUpdate<250)return;
  reportedHits=state.hits.length;
  lastUpdate=now;
  options.onProgress(snapshot());
 };
 const pageLimit=options.batchPages??Infinity;
 const hitLimit=start+(options.batchHits??100);
 const canRead=()=>state.remaining.length>0&&pages<pageLimit&&state.hits.length<hitLimit;
 const worker=async(end:number)=>{while(pages<end&&canRead()){
  options.signal.throwIfAborted();
  const job=state.remaining.shift()!,record=records.get(job.sessionId);
  if(!record)continue;
  pages++;
  inFlight.add(job);
  try{
   const cursor=JSON.stringify([job.sessionId,job.before??'']);if(seen.has(cursor))throw Error('历史分页位置重复，请重新搜索。');
   const params=new URLSearchParams({query,limit:'200',...(job.before?{before:job.before}:{})});
   const page=await options.read(`/api/workspace/sessions/${encodeURIComponent(job.sessionId)}/search?${params}`,options.signal) as WorkspaceHistorySearchPage;options.signal.throwIfAborted();
   if(!page||page.sessionId!==job.sessionId||page.nativeThreadId!==record.nativeThreadId||!Array.isArray(page.hits)||page.hits.length>200||!Number.isSafeInteger(page.scanned)||page.scanned<0||page.scanned>200||!['native','saved','unavailable'].includes(page.source)||typeof page.note!=='string'||page.note.length>4096||typeof page.partial!=='boolean'||page.nextCursor!==null&&(typeof page.nextCursor!=='string'||!page.nextCursor||page.nextCursor.length>16384))throw Error('搜索记录来源或格式不匹配。');
   for(const hit of page.hits){if(!page.nativeThreadId||!hit||typeof hit.itemId!=='string'||!hit.itemId||hit.itemId.length>4096||hit.turnId!==undefined&&(typeof hit.turnId!=='string'||hit.turnId.length>4096)||typeof hit.snippet!=='string'||hit.snippet.length>1000||!['user','assistant','tool','system'].includes(hit.role)||typeof hit.kind!=='string'||hit.kind.length>100||hit.timestamp!==null&&(typeof hit.timestamp!=='string'||hit.timestamp.length>100)||hit.before!==null&&(typeof hit.before!=='string'||hit.before.length>8192))throw Error('搜索记录格式不匹配。');}
   if(page.nextCursor===job.before)throw Error('历史分页位置重复，请重新搜索。');
   seen.add(cursor);
   for(const hit of page.hits){const id=JSON.stringify([job.sessionId,hit.turnId??'',hit.itemId]);if(!hits.has(id)){hits.add(id);state.hits.push({...hit,sessionId:job.sessionId,nativeThreadId:page.nativeThreadId!});}}
   state.scanned+=page.scanned;state.partial||=page.partial||page.source!=='native';if(page.note)state.notes[job.sessionId]=page.note;
   if(page.nextCursor)state.remaining.push({sessionId:job.sessionId,before:page.nextCursor});else state.completed.push(job.sessionId);
  }catch(error){if(options.signal.aborted||(error as Error).name==='AbortError')throw error;state.partial=true;state.errors[job.sessionId]=error instanceof Error?error.message:'此会话历史暂不可搜索。';state.remaining=state.remaining.filter(item=>item.sessionId!==job.sessionId);}
  inFlight.delete(job);
  publish();
 }};
 // Yield between groups of requests without treating empty pages as a result limit.
 while(canRead()){
  const end=pages+20;
  await Promise.all([worker(end),worker(end)]);
  if(canRead())await new Promise<void>(resolve=>setTimeout(resolve,0));
 }
 options.signal.throwIfAborted();
 return snapshot();
}
