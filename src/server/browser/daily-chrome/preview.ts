import {ChromeCollectorModel} from '../chrome/collector-model.js';
import {dailyChromeEventSchema} from '../../../shared/daily-chrome.js';
import type {DailyStyleSheet} from '../../../shared/daily-chrome-preview.js';
import type {DailyChromeEvent} from '../../../shared/daily-chrome.js';
import type {DailyPreviewEvent,DailyPreviewData,DailyPreviewPage} from '../../../shared/daily-chrome-preview.js';
import {packDailyPreview} from '../../../shared/daily-chrome-preview-wire.js';
import type {DailyChromeResources} from './resources.js';
import {DailyHtmlStream} from './html-stream.js';
export class DailyChromePreview {
 private frames=new Map<string,{model:ChromeCollectorModel;styles:DailyStyleSheet[];styleBytes:number}>();private rejected=new Set<string>();
 private seedStart?:number;private replayResources:Array<{id:string;offset:number}>=[];private resources?:DailyChromeResources;private latestStyles?:Extract<DailyPreviewData,{kind:'inline-styles'}>;private items:Array<{cursor:number;event:DailyPreviewEvent;bytes:number;group:number}>=[];private cursor=0;private group=0;private bytes=0;private html?:DailyHtmlStream;private htmlBytes=0;private mainRequest?:string;private sent=new Set<string>();
 constructor(readonly documentId:string){}
 get styleSequence(){return this.latestStyles?.sequence;}
 private append(data:DailyPreviewData){const group=++this.group,value=data.kind==='inline-styles'||data.kind==='frame'?{...data,sequence:group}:data;for(const event of packDailyPreview(value)){const bytes=Buffer.byteLength(JSON.stringify(event));this.items.push({cursor:++this.cursor,event,bytes,group});this.bytes+=bytes;}while(this.bytes>16*1024*1024){const old=this.items[0].group;while(this.items[0]?.group===old)this.bytes-=this.items.shift()!.bytes;}}
 private frameBudget(id:string){const frame=this.frames.get(id)!;if(frame.model.byteSize+frame.styleBytes>3500000||[...this.frames.values()].reduce((n,f)=>n+f.model.byteSize+f.styleBytes,0)>8*1024*1024){this.frames.delete(id);this.rejected.add(id);this.append({kind:'frame',documentId:id,closed:true});return false;}return true;}

 accept(event:DailyChromeEvent,resources:DailyChromeResources){
  this.resources=resources;if(event.kind==='source.frame'){
   const id=event.frameDocumentId;if(event.event==='closed'){this.frames.delete(id);this.rejected.delete(id);this.append({kind:'frame',documentId:id,closed:true});return;}
   if(this.rejected.has(id)){if(event.event!=='initial')return;this.rejected.delete(id);}let frame=this.frames.get(id);if(!frame){if(this.frames.size+this.rejected.size>=16)return;frame={model:new ChromeCollectorModel(id),styles:[],styleBytes:0};this.frames.set(id,frame);}
   if(event.event==='styles'){const value=dailyChromeEventSchema.parse({kind:'source.styles',documentId:id,manifest:true,styles:JSON.parse(event.data)});if(value.kind!=='source.styles')return;frame.styles=value.styles;frame.styleBytes=Buffer.byteLength(event.data);if(!this.frameBudget(id))return;this.append({kind:'frame',documentId:id,styles:frame.styles});}
   else if(event.event==='initial'){frame.model.install(event.data);if(!this.frameBudget(id))return;this.append({kind:'frame',documentId:id,snapshot:{...frame.model.snapshot(),projection:{localScroll:true,canonical:true}},styles:frame.styles});}
   else {const revision=frame.model.revision;frame.model.receive(event.data);if(!this.frameBudget(id))return;const changes=frame.model.changes(revision);if(frame.model.revision>revision&&changes[0]?.revision!==revision+1)this.append({kind:'frame',documentId:id,snapshot:{...frame.model.snapshot(),projection:{localScroll:true,canonical:true}},styles:frame.styles});else for(const delta of changes)this.append({kind:'frame',documentId:id,delta});}return;
  }if(event.kind==='source.styles'){this.latestStyles={kind:'inline-styles',sequence:this.group+1,...(event.manifest?{manifest:true as const}:{}),styles:event.styles};this.append(this.latestStyles);return;}
  if(event.kind==='network.response'&&event.mainDocument&&(this.mainRequest!==event.requestId||!this.htmlBytes)){this.mainRequest=event.requestId;this.html?.dispose();if(event.mime==='text/html')this.html=new DailyHtmlStream(event.url,tokens=>this.append({kind:'html',tokens}),event.charset);}
  else if(event.kind==='network.chunk'&&event.requestId===this.mainRequest){const bytes=Buffer.from(event.data,'base64');this.htmlBytes+=bytes.length;this.html?.write(bytes);}
  else if(event.kind==='network.end'){
   if(event.requestId===this.mainRequest)this.html?.end();
   for(const r of resources.list())if(r.complete&&!r.meta.mainDocument&&!this.sent.has(r.id)&&r.size<=4194304&&/^(text\/css|image\/|font\/|application\/font)/.test(r.mime)){
    this.sent.add(r.id);while(this.sent.size>2048)this.sent.delete(this.sent.values().next().value!);const data=r.bytes;for(let offset=0;offset<data.length;offset+=65536)this.append({kind:'resource',id:r.id,url:r.url,mime:r.mime,...(r.sha256?{sha256:r.sha256}:{}),...(r.meta.charset?{charset:r.meta.charset}:{}),offset,size:data.length,data:data.subarray(offset,offset+65536).toString('base64')});
   }
  }
 }
 private seed(){
  this.items=[];this.bytes=0;
  for(const documentId of this.rejected)this.append({kind:'frame',documentId,closed:true});
  for(const [documentId,frame] of this.frames)if(frame.model.version)this.append({kind:'frame',documentId,snapshot:{...frame.model.snapshot(),projection:{localScroll:true,canonical:true}},styles:frame.styles});
  this.append(this.latestStyles??{kind:'inline-styles',styles:[]});
  this.replayResources=(this.resources?.list()??[]).filter(r=>r.complete&&!r.meta.mainDocument&&r.size<=4194304&&/^(text\/css|image\/|font\/|application\/font)/.test(r.mime)).sort((a,b)=>Number(b.mime==='text/css')-Number(a.mime==='text/css')||Number(b.mime.startsWith('font/'))-Number(a.mime.startsWith('font/'))).map(r=>({id:r.id,offset:0}));
 }
 /** Refill only as the reader consumes complete history groups. Large retained
  * resource sets are paginated, never silently dropped to fit the reset page. */
 private refill(after:number){
  let freed=0;for(let i=0;i<this.items.length;){let bytes=0,end=0;const group=this.items[i].group;while(this.items[i]?.group===group){bytes+=this.items[i].bytes;end=this.items[i++].cursor;}if(end>after)break;freed+=bytes;}
  let capacity=16*1024*1024-this.bytes+freed;
  for(let count=0;count<4&&this.replayResources.length;){
   const next=this.replayResources[0],r=this.resources?.get(next.id);if(!r){this.replayResources.shift();continue;}
   const bytes=r.bytes.subarray(next.offset,next.offset+65536),data:DailyPreviewData={kind:'resource',id:r.id,url:r.url,mime:r.mime,...(r.sha256?{sha256:r.sha256}:{}),...(r.meta.charset?{charset:r.meta.charset}:{}),offset:next.offset,size:r.size,data:bytes.toString('base64')};
   const size=packDailyPreview(data).reduce((n,e)=>n+Buffer.byteLength(JSON.stringify(e)),0);if(size>capacity)break;
   this.append(data);capacity-=size;count++;next.offset+=bytes.length;if(next.offset>=r.size)this.replayResources.shift();
  }
 }
 read(after:number):DailyPreviewPage {const reset=this.items.length>0&&after<this.items[0].cursor-1;if(reset){if(this.seedStart===undefined||this.items[0].cursor>this.seedStart+1){this.seedStart=this.cursor;this.seed();}after=this.seedStart;}this.refill(after);const selected=[];let bytes=0,cursor=after;for(const item of this.items){if(item.cursor<=cursor)continue;if(bytes+item.bytes>240*1024)break;selected.push(item.event);cursor=item.cursor;bytes+=item.bytes;}return {version:1,documentId:this.documentId,cursor,events:selected,more:cursor<this.cursor||this.replayResources.length>0,...(reset?{reset:true}:{})};}
 dispose(){this.html?.dispose();this.items=[];this.replayResources=[];this.sent.clear();this.frames.clear();this.rejected.clear();}
}
