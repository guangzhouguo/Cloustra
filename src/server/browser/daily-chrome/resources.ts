import {randomUUID,createHash} from 'node:crypto';
import type {DailyChromeEvent} from '../../../shared/daily-chrome.js';
export interface DailyResource {id:string;url:string;mime:string;meta:Extract<DailyChromeEvent,{kind:'network.response'}>;parts:Buffer[];size:number;complete:boolean;bytes:Buffer;buffer?:Buffer;sha256?:string}
/** Decoded response bytes scoped to one source generation. Replacement and
 * eviction release their accounting and buffers, not just the request lookup. */
export class DailyChromeResources {
 private requests=new Map<string,DailyResource>();private urls=new Map<string,DailyResource>();private ids=new Map<string,DailyResource>();private size=0;
 private drop(resource:DailyResource){for(const [id,value]of this.requests)if(value===resource)this.requests.delete(id);if(this.urls.get(resource.url)===resource)this.urls.delete(resource.url);if(this.ids.delete(resource.id))this.size-=resource.size;resource.parts=[];resource.buffer=undefined;resource.size=0;}
 accept(event:DailyChromeEvent){if(event.kind==='network.response'){const existing=this.requests.get(event.requestId);if(existing&&existing.url===event.url){existing.meta=event;return;}if(existing)this.drop(existing);const old=this.urls.get(event.url);if(old)this.drop(old);while(this.ids.size>=1024)this.drop([...this.ids.values()].find(r=>r.complete)??this.ids.values().next().value!);const r:DailyResource={id:randomUUID(),url:event.url,mime:event.mime,meta:event,parts:[],size:0,complete:false,get bytes(){return this.buffer??Buffer.concat(this.parts,this.size);}};this.requests.set(event.requestId,r);this.urls.set(r.url,r);this.ids.set(r.id,r);}
  else if(event.kind==='network.chunk'){const r=this.requests.get(event.requestId);if(!r)return;const bytes=Buffer.from(event.data,'base64'),limit=/^(video|audio)\//.test(r.mime)?4194304:16777216;if(r.size+bytes.length>limit){this.drop(r);return;}while(this.size+bytes.length>67108864){const old=[...this.ids.values()].find(value=>value!==r&&value.complete);if(!old){this.drop(r);return;}this.drop(old);}r.parts.push(bytes);r.size+=bytes.length;this.size+=bytes.length;}
  else if(event.kind==='network.end'){const r=this.requests.get(event.requestId);if(r&&!r.complete){r.buffer=Buffer.concat(r.parts,r.size);r.parts=[];r.sha256=createHash('sha256').update(r.buffer).digest('hex');r.complete=true;}}
  else if(event.kind==='network.failed'){const r=this.requests.get(event.requestId);if(r)this.drop(r);}
 }
 byUrl(url:string){return this.urls.get(url);}
 get(id:string){return this.ids.get(id);}
 list(){return [...this.ids.values()];}
 clear(){for(const r of this.ids.values()){r.parts=[];r.buffer=undefined;}this.requests.clear();this.urls.clear();this.ids.clear();this.size=0;}
}
