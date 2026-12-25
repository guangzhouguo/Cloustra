import {createHash} from 'node:crypto';
import type {CollectionPage} from '../../shared/remote/collection.js';
const failure=(status:number,message:string)=>Object.assign(Error(message),{status});
/** Display pagination for registered collections only; never an arbitrary read.
 * A content revision detects additions, removals and source refreshes between
 * pages. Callers restart explicitly on 409 rather than silently skipping rows. */
export function collectionPage<T extends {id:string;updatedAt?:string}>(scope:string,input:T[],cursor?:string,options:{preserveOrder?:boolean;limit?:number}={}):CollectionPage<T>{
 const rows=options.preserveOrder?[...input]:[...input].sort((a,b)=>(b.updatedAt??'').localeCompare(a.updatedAt??'')||a.id.localeCompare(b.id));
 const revision=createHash('sha256').update(JSON.stringify(rows)).digest('base64url');let offset=0;
 if(cursor){
  let value:unknown;try{const raw=Buffer.from(cursor,'base64url');if(raw.toString('base64url')!==cursor)throw Error();value=JSON.parse(raw.toString('utf8'));}catch{throw failure(400,'列表分页位置无效。');}
  if(!Array.isArray(value)||value.length!==4||value[0]!==1||value[1]!==scope||typeof value[2]!=='string'||!Number.isSafeInteger(value[3])||value[3]<1)throw failure(400,'列表分页位置无效。');
  if(value[2]!==revision)throw failure(409,'文件列表已改变，请刷新后继续加载。');offset=value[3];if(offset>=rows.length)throw failure(400,'列表分页位置无效。');
 }
 const items:T[]=[];let bytes=1024;
 for(const row of rows.slice(offset,offset+(options.limit??100))){const size=Buffer.byteLength(JSON.stringify(row));if(bytes+size>4*1024*1024){if(!items.length)throw failure(413,'文件描述过大，请使用原文件。');break;}items.push(row);bytes+=size;}
 const end=offset+items.length;
 return {items,total:rows.length,nextCursor:end<rows.length?Buffer.from(JSON.stringify([1,scope,revision,end])).toString('base64url'):null};
}

/** Old pinned frontends cannot consume continuation metadata. Preserve their
 * complete legacy value or fail explicitly before returning a partial result. */
export function boundedLegacy<T>(value:T):T {
 const limit=4*1024*1024;let bytes=0;
 const tooLarge=()=>{throw failure(413,'内容较多，请更新界面以分页读取完整内容。');};
 // Stop during traversal: repeated source records can exceed V8's maximum
 // string length before a post-stringify check can issue the upgrade response.
 const encoded=JSON.stringify(value,(key,item)=>{
  bytes+=Buffer.byteLength(key)+4;
  if(typeof item==='string'){if(Buffer.byteLength(item)>limit)tooLarge();bytes+=Buffer.byteLength(JSON.stringify(item));}
  else if(item===null||typeof item!=='object')bytes+=String(item).length;
  if(bytes>limit)tooLarge();return item;
 });
 if(Buffer.byteLength(encoded)>limit)tooLarge();
 return value;
}
export function collectionResponse<T extends {id:string;updatedAt?:string}>(scope:string,items:T[],query:{pages?:string;cursor?:string},options:{preserveOrder?:boolean}={}) {
 if(query.pages==='true')return collectionPage(scope,items,query.cursor,options);
 if(query.cursor)throw failure(400,'列表分页需要 pages=true。');
 return boundedLegacy({items});
}
