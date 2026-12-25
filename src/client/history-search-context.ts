import type {HistorySearchTarget} from '../shared/history-search';
import type {SessionItem,SessionHistoryPage,SessionDetail} from '../shared/types';
export const containsHistoryTarget=(items:SessionItem[],target:HistorySearchTarget):boolean=>items.some(item=>item.id===target.itemId&&(item.turnId??'')===(target.turnId??'')||!!item.activityItems&&containsHistoryTarget(item.activityItems,target));
export async function readHistorySearchContext(target:HistorySearchTarget,read:(path:string,signal:AbortSignal)=>Promise<unknown>,signal:AbortSignal):Promise<SessionHistoryPage>{
 let before=target.before;const seen=new Set<string>();
 for(let scanned=0;scanned<400;scanned++){
  signal.throwIfAborted();const key=before??'';if(seen.has(key))throw Error('历史分页位置重复，请重新搜索。');seen.add(key);
  const base=`/api/workspace/sessions/${encodeURIComponent(target.sessionId)}`,params=new URLSearchParams({limit:'200',...(before?{before}:{})});
  const data=await read(`${base}/${before?'history':'sync'}?${params}`,signal) as any;signal.throwIfAborted();let page:SessionHistoryPage;
  if(before)page=data;else{const detail=data?.detail as SessionDetail;if(data?.type!=='snapshot'||detail?.session?.id!==target.nativeThreadId||detail.workspace&&detail.workspace.sessionId!==target.sessionId)throw Error('历史记录来源已变化，请重新搜索。');page={threadId:detail.session.id,items:detail.items,nextCursor:detail.historyPage?.before??null,hasMore:detail.historyPage?.hasMore??false,observedAt:detail.observedAt};}
  if(page?.threadId!==target.nativeThreadId||!Array.isArray(page.items)||typeof page.observedAt!=='string'||typeof page.hasMore!=='boolean'||page.nextCursor!==null&&typeof page.nextCursor!=='string')throw Error('历史记录来源或格式不匹配，请重新搜索。');
  if(containsHistoryTarget(page.items,target))return page;
  if(!page.hasMore||!page.nextCursor)throw Error('原消息已变化或不再可读取，请重新搜索。');before=page.nextCursor;
 }
 throw Error('历史位置过深或已变化，请重新搜索。');
}
