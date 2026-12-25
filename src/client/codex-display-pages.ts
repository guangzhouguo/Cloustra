import {pagedReader} from './paged-read';
import type {CodexDelivery} from '../shared/codex-sync';
import {directDeliveriesQuerySchema} from '../shared/remote/codex';
import type {CodexSidebar} from '../shared/codex-sidebar';
type Read=(path:string)=>Promise<unknown>;
export async function readDeliveryPages(path:string,read:Read):Promise<CodexDelivery[]>{
 const url=path+(path.includes('?')?'&':'?')+'pages=true';let value:any;
 try{value=await read(url);}catch(error){
  // Only the first locally valid opt-in read's strict-query 400 permits legacy
  // same-transport reads. Authentication and network errors are never retried.
  const parsed=new URL(path,'https://fixture.invalid');
  if((error as {status?:number}).status!==400||!(error instanceof Error)||error.message!=='请求参数不正确。'||!directDeliveriesQuerySchema.safeParse(Object.fromEntries(parsed.searchParams)).success)throw error;
  const ids=parsed.searchParams.get('requestIds')?.split(',')??[];
  if(!ids.length)value=await read(path);else{const legacy:CodexDelivery[]=[];for(let n=0;n<ids.length;n+=5){parsed.searchParams.set('requestIds',ids.slice(n,n+5).join(','));const rows=await read(parsed.pathname+'?'+parsed.searchParams);if(!Array.isArray(rows))throw Error('旧主机回执格式无效。');legacy.push(...rows);}return [...new Map(legacy.map(row=>[row.requestId,row])).values()];}
 }
 const result:CodexDelivery[]=[];let count=0;
 for(;;){if(Array.isArray(value))return [...result,...value];if(!value||!Array.isArray(value.items))throw Error('回执分页无效。');result.push(...value.items);if(!value.nextCursor)return result;if(typeof value.nextCursor!=='string'||value.nextCursor.length>1024||!/^[A-Za-z0-9_-]+$/.test(value.nextCursor)||++count>200)throw Error('回执分页位置无效。');value=await read(url+'&cursor='+value.nextCursor);}
}
export async function readSidebarPages(path:string,pages:number,read:Read):Promise<CodexSidebar>{
 const readPage=pagedReader(read);
 const result=structuredClone(await readPage(path)) as CodexSidebar;if(!Array.isArray(result?.sections))throw Error('会话目录无效。');
 for(let n=1;n<pages&&result.nextCursor;n++){
  const cursor=result.nextCursor;if(typeof cursor!=='string'||cursor.length>1024||!/^[A-Za-z0-9_-]+$/.test(cursor))throw Error('会话分页位置无效。');
  const page=await readPage(path+(path.includes('?')?'&':'?')+'cursor='+cursor) as CodexSidebar;
  if(!Array.isArray(page?.sections))throw Error('会话目录无效。');
  for(const part of page.sections){const existing=result.sections.find(row=>row.id===part.id);if(!existing){result.sections.push(part);continue;}existing.threads.push(...part.threads);for(const project of part.projects){const old=existing.projects.find(row=>row.id===project.id);if(old)old.threads.push(...project.threads);else existing.projects.push(project);}}
  result.loaded+=page.loaded;result.nextCursor=page.nextCursor;result.partial=page.partial;result.note=page.note;
 }
 return result;
}
