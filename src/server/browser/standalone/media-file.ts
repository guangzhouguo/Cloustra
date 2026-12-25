import {randomUUID} from 'node:crypto';
import {createFile, type MP4BoxBuffer} from 'mp4box';
import type {DailyMediaNativeAction,DailyMediaState,DailyMediaPage} from '../../../shared/daily-chrome-media.js';
import type {OriginalFileMedia} from '../../../shared/browser-source/media.js';
type Item=DailyMediaState&{src:string};
type Part=DailyMediaPage['parts'][number];
type Entry={id:string;requestId:string;src:string;handle:string;file:ReturnType<typeof createFile>;offset:number;eof:boolean;tracks:Array<{id:number;mime:string}>;queue:Part[];cursor:number;append:number;bytes:number;seq:number;error?:Error;pending:Part[];readBytes:number;endedTracks:Set<number>};

/** Remux ordinary MP4 into original compressed tracks on the Mac. The browser's
 * own network session supplies bytes/cookies; no media URL or cookie is exported.
 * mp4box changes the container only, never decodes or re-encodes the video. */
export class OriginalMp4Files implements OriginalFileMedia {
 private streams=new Map<string,Entry>();
 constructor(private command:(method:string,params?:Record<string,unknown>)=>Promise<any>){}
 private enqueue(e:Entry,track:number,buffer:ArrayBuffer){
  const mime=e.tracks.find(t=>t.id===track)!.mime,bytes=new Uint8Array(buffer),append=++e.append;
  if((e.bytes+=bytes.length)>33554432){e.error=Error('视频分段缓冲已满。');return;}
  for(let offset=0;offset<bytes.length;offset+=32768)e.queue.push({cursor:0,track,mime,append,final:offset+32768>=bytes.length,data:Buffer.from(bytes.subarray(offset,offset+32768)).toString('base64'),mode:'segments',offset:0,start:0,end:null});
 }
 private async release(id:string){const e=this.streams.get(id);if(!e)return;this.streams.delete(id);e.file.stop();e.queue=[];e.pending=[];await this.command('IO.close',{handle:e.handle}).catch(()=>{});}
 async refresh(items:Array<Item>){for(const [id,e]of this.streams)if(!items.some(i=>i.id===id&&i.src===e.src))await this.release(id);}
 private async read(e:Entry){
  if(e.error)throw e.error;if(e.eof)return;
  const result=await this.command('IO.read',{handle:e.handle,offset:e.offset,size:131072});
  const bytes=Buffer.from(result.data,result.base64Encoded?'base64':'utf8');e.readBytes+=bytes.length;
  if(!e.tracks.length&&e.readBytes>16777216)throw Error('视频索引过大，暂无法读取。');
  const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as MP4BoxBuffer;buffer.fileStart=e.offset;
  const next=e.file.appendBuffer(buffer,result.eof);
  const previous=e.offset;e.offset=Number.isSafeInteger(next)&&next!==previous?next:previous+bytes.length;
  if(result.eof&&e.offset>=previous+bytes.length||e.tracks.length>0&&e.endedTracks.size===e.tracks.length){e.eof=true;e.file.flush();}
  if(e.error)throw e.error;
 }
 async run(action:Exclude<DailyMediaNativeAction,{kind:'list'}>,item:Item,frameId:string){
  if(action.kind==='start'){
   let e=this.streams.get(item.id);
   if(e&&(e.requestId!==action.requestId||e.src!==item.src)){await this.release(item.id);e=undefined;}
   if(!e){
    const r=await this.command('Network.loadNetworkResource',{frameId,url:item.src,options:{includeCredentials:true,disableCache:false}});
    if(!r.resource?.success||!r.resource.stream)throw Error('无法读取源网页视频。');
    const file=createFile();
    e={id:randomUUID(),requestId:action.requestId,src:item.src,handle:r.resource.stream,file,offset:0,eof:false,tracks:[],queue:[],pending:[],cursor:0,append:0,bytes:0,seq:item.lastSeq??0,readBytes:0,endedTracks:new Set()};
    const entry=e;this.streams.set(item.id,e);
    file.onError=()=>{entry.error=Error('该视频容器暂不支持原始分段播放。');};
    file.onReady=info=>{
     const tracks=info.tracks.filter(t=>t.type==='video'||t.type==='audio');
     if(!tracks.length||tracks.length>8){entry.error=Error('视频轨道暂不支持。');return;}
     entry.tracks=tracks.map(t=>({id:t.id,mime:`${t.type}/mp4;codecs="${t.codec}"`}));
     for(const t of tracks)file.setSegmentOptions(t.id,null,{nbSamples:30,rapAlignement:true,sizePerSegment:262144});
     for(const init of file.initializeSegmentation('per-track'))this.enqueue(entry,init.id,init.buffer);
     file.start();
    };
    file.onSegment=(id,_user,buffer,next,last)=>{this.enqueue(entry,id,buffer);file.releaseUsedSamples(id,next);if(last)entry.endedTracks.add(id);};
    try{for(let i=0;!e.tracks.length&&!e.eof&&i<128;i++)await this.read(e);if(!e.tracks.length)throw Error('视频索引尚不可读取。');}catch(error){await this.release(item.id);throw error;}
   }
   return {streamId:e.id,mime:e.tracks[0].mime,original:true,tracks:e.tracks,state:item};
  }
  const e=this.streams.get(item.id);
  if(!e&&action.kind==='control')return {...item,lastSeq:action.seq,...(action.action.kind==='seek'?{time:action.action.time}:{paused:action.action.kind==='pause'})};
  if(!e||e.src!==item.src||('streamId'in action&&action.streamId!==e.id))throw Object.assign(Error('Media stream changed'),{code:'DOCUMENT_CHANGED'});
  if(action.kind==='stop'){await this.release(item.id);return {};}
  if(action.kind==='control'){
   if(action.seq>e.seq){e.seq=action.seq;if(action.action.kind==='seek'){
    const point=e.file.seek(action.action.time,true);e.offset=point.offset;e.eof=false;e.endedTracks.clear();
    // Already emitted packets remain immutable for retry; new samples follow.
    e.file.start();
   }}
   return {...item,lastSeq:e.seq,...(action.action.kind==='seek'?{time:action.action.time}:{paused:action.action.kind==='pause'})};
  }
  if(action.cursor>e.cursor||action.cursor<e.cursor-e.pending.length)throw Error('视频分段顺序已变化。');
  e.pending=e.pending.filter(p=>p.cursor>action.cursor);
  for(let i=0;e.queue.length<4&&!e.eof&&i<8;i++)await this.read(e);
  while(e.pending.length<4&&e.queue.length){const p=e.queue.shift()!;e.bytes-=Buffer.byteLength(p.data,'base64');e.pending.push({...p,cursor:++e.cursor});}
  return {streamId:e.id,cursor:e.pending.at(-1)?.cursor??action.cursor,parts:e.pending,tracks:e.tracks,ended:e.eof&&!e.queue.length,state:{...item,lastSeq:e.seq}};
 }
 async dispose(){for(const id of [...this.streams.keys()])await this.release(id);}
}
