import type {DailyMediaItem,DailyMediaNativeAction} from '../../../shared/daily-chrome-media.js';
import type {DailyChromeSource} from './source.js';
import {browserError} from '../network.js';
/** Original small, complete movies use the ordinary bounded byte channel.
 * Long/MSE movies use a bounded live media relay, never DOM snapshots. */
export class DailyChromeMedia {
 readonly documentId:string;private nativeDocumentId:string|undefined;private assets=new Map<string,string>();
 constructor(private source:DailyChromeSource){this.documentId=source.state.documentId;this.nativeDocumentId=source.nativeDocumentId;}
 private check(){if(this.source.closed||this.source.state.documentId!==this.documentId||!this.nativeDocumentId||this.source.nativeDocumentId!==this.nativeDocumentId)throw browserError('视频所在网页已变化。',409);}
 async run(action:DailyMediaNativeAction,requestId?:string,guard:()=>void=()=>{}){guard();this.check();const value=await this.source.command({kind:'media',documentId:this.nativeDocumentId!,action},{requestId,beforeDispatch:()=>{guard();this.check();}});this.check();return value;}
 async list(guard:()=>void=()=>{}):Promise<DailyMediaItem[]>{const rows=await this.run({kind:'list'},undefined,guard) as Array<DailyMediaItem&{src?:string}>;this.assets.clear();return rows.slice(0,8).map(row=>{const {src,...item}=row,r=src?this.source.resources.byUrl(src):undefined;if(r?.complete&&r.size>0&&r.size<=4194304&&['video/mp4','audio/mp4'].includes(r.mime)&&(r.meta.status===200||r.meta.contentRange===`bytes 0-${r.size-1}/${r.size}`)){this.assets.set(item.id,r.id);return {...item,resourceId:r.id,mime:r.mime,size:r.size};}return item;});}
 asset(id:string,offset:number){this.check();const key=this.assets.get(id),r=key?this.source.resources.get(key):undefined;if(!r?.complete||r.size>4194304||offset%131072||offset<0||offset>=r.size)throw browserError('视频字节已失效。',404);const end=Math.min(r.size,offset+131072);return {id,mime:r.mime,size:r.size,offset,data:r.bytes.subarray(offset,end).toString('base64'),...(end<r.size?{nextOffset:end}:{})};}
}
