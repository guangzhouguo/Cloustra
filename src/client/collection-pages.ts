import {pagedReader} from './paged-read';
import {apiGet} from './api';
import type {CollectionPage} from '../shared/remote/collection';
/** Re-read the number of pages the user opened. A revision conflict preserves
 * the caller's previous window; it never appends a page from another snapshot. */
export async function readCollectionWindow<T>(path:string,pages:number,signal?:AbortSignal,first?:unknown,read:(path:string,signal?:AbortSignal)=>Promise<unknown>=apiGet):Promise<CollectionPage<T>>{
 const readPage=pagedReader(url=>read(url,signal));
 let value=first??await readPage(path),items:T[]=[],total=0,nextCursor:string|null=null;
 for(let index=0;index<pages;index++){
  if(!value||typeof value!=='object'||!Array.isArray((value as any).items))throw Error('文件列表暂不可用。');
  const page=value as Partial<CollectionPage<T>>;items.push(...page.items!);total=typeof page.total==='number'?page.total:items.length;
  const cursor=page.nextCursor;if(cursor!==undefined&&cursor!==null&&(typeof cursor!=='string'||cursor.length>1024||!/^[A-Za-z0-9_-]+$/.test(cursor)))throw Error('列表分页位置无效。');
  nextCursor=cursor??null;if(!nextCursor||index+1>=pages)break;
  value=await readPage(path+(path.includes('?')?'&':'?')+'cursor='+encodeURIComponent(nextCursor));
 }
 return {items,total,nextCursor};
}
