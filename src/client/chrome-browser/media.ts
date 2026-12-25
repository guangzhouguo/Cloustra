import {OriginalMediaSink} from './original-media';
import {DAILY_MEDIA_MIMES,type DailyMediaItem,type DailyMediaState,type DailyMediaPage,type DailyMediaStart,type DailyMediaNativeAction} from '../../shared/daily-chrome-media';
type ReadAction=Extract<DailyMediaNativeAction,{kind:'list'|'read'}>|{kind:'asset';id:string;offset:number};
export interface DailyMediaChannel {read(command:ReadAction,signal:AbortSignal):Promise<unknown>;write(command:DailyMediaNativeAction,requestId:string,signal?:AbortSignal):Promise<unknown>;}
interface Options extends DailyMediaChannel {pauseOnDispose?:boolean;onState(value:DailyMediaState):void;onError(error:Error):void}
/** The website never runs here. Native media decoding and controls remain local. */
export class DailyMediaPlayer {
 private sourceUnavailableAt?:number;private original?:OriginalMediaSink;private abort=new AbortController();private item?:DailyMediaItem;private relay?:DailyMediaStart;private seq=0;private url?:string;private mse?:MediaSource;private closed=false;private native=false;private tail=Promise.resolve();private seekTarget?:number;private correctingSeek?:number;
 constructor(private video:HTMLVideoElement,private options:Options){video.playsInline=true;video.addEventListener('play',this.nativePlay);video.addEventListener('pause',this.nativePause);video.addEventListener('seeking',this.nativeSeek);video.addEventListener('seeked',this.nativeSeeked);}
 private following?:'play'|'pause';
 // Mirroring a decision already made on the website must not issue it again.
 async followPlayback(paused:boolean){
  if(this.closed||this.video.paused===paused)return;
  this.following=paused?'pause':'play';
  if(paused)this.video.pause();
  else try{await this.video.play();}catch(error){this.following=undefined;throw error;}
 }
 private nativePlay=()=>{if(this.following==='play'){this.following=undefined;return;}if(this.native)void this.control({kind:'play'}).catch(this.error);};
 // Finishing the local copy also emits pause. The host may be milliseconds
 // behind: pausing it here prevents its ended handler from selecting the next
 // resource. Only a user pause should interrupt host playback.
 private nativePause=()=>{if(this.following==='pause'){this.following=undefined;return;}if(this.native&&!this.closed&&!this.video.ended)void this.control({kind:'pause'}).catch(this.error);};
 private nativeSeek=()=>{
  if(!this.native)return;
  const time=this.video.currentTime,correction=this.correctingSeek;this.correctingSeek=undefined;
  if(correction!==undefined&&Math.abs(time-correction)<.001)return;
  this.seekTarget=time;void this.control({kind:'seek',time}).catch(this.error);
 };
 private nativeSeeked=()=>{
  // A newer seek may already be in flight when an older seeked event arrives.
  if(!this.native||this.video.seeking)return;
  const target=this.seekTarget;this.seekTarget=undefined;
  if(!this.original||target===undefined||Math.abs(this.video.currentTime-target)<.1)return;
  const ranges=this.video.buffered;
  if(!Array.from({length:ranges.length},(_,i)=>ranges.start(i)<=target&&target<ranges.end(i)).some(Boolean))return;
  // WebKit can finish a gap seek at the replayed segment's end. Once the
  // requested frame is buffered, repair it locally once without replaying again.
  this.correctingSeek=target;
  try{this.video.currentTime=target;}catch(error){this.correctingSeek=undefined;this.error(error);}
 };
 private error=(error:unknown)=>{if(!this.closed&&!this.abort.signal.aborted)this.options.onError(error instanceof Error?error:Error('视频连接已中断。'));};
 async open(item:DailyMediaItem){if(this.closed)throw Error('视频已关闭。');this.item=item;this.seq=Math.max(this.seq,item.lastSeq??0);this.options.onState(item);
  if(item.resourceId){const parts:Uint8Array<ArrayBuffer>[]=[];let offset=0,size=0;for(;;){const r=await this.options.read({kind:'asset',id:item.id,offset},this.abort.signal) as {id:string;mime:string;size:number;offset:number;data:string;nextOffset?:number};if(r.id!==item.id||r.mime!==item.mime||r.size!==item.size||r.size>4194304||r.offset!==offset||typeof r.data!=='string'||r.data.length>174764)throw Error('视频字节顺序或大小无效。');const bytes=Uint8Array.from(atob(r.data),c=>c.charCodeAt(0));if(!bytes.length||(size+=bytes.length)>r.size)throw Error('视频字节不完整。');parts.push(bytes);if(r.nextOffset===undefined){if(size!==r.size)throw Error('视频字节不完整。');break;}if(r.nextOffset!==size)throw Error('视频字节顺序无效。');offset=r.nextOffset;}
   this.abort.signal.throwIfAborted();this.url=URL.createObjectURL(new Blob(parts,{type:item.mime}));this.video.controls=true;this.video.src=this.url;this.native=true;return;
  }
  const Constructor=globalThis.MediaSource??(globalThis as any).ManagedMediaSource as typeof MediaSource|undefined,mime=Constructor&&DAILY_MEDIA_MIMES.find(m=>Constructor.isTypeSupported(m));if(!Constructor||!mime)throw Error('此浏览器暂不支持该视频流。');this.video.controls=false;this.video.disableRemotePlayback=true;const mse=this.mse=new Constructor();this.url=URL.createObjectURL(mse);this.video.src=this.url;
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('视频解码器未能启动。')),5000);mse.addEventListener('sourceopen',()=>{clearTimeout(timer);resolve();},{once:true});this.abort.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(this.abort.signal.reason);},{once:true});});this.abort.signal.throwIfAborted();const requestId=crypto.randomUUID();this.relay=await this.options.write({kind:'start',id:item.id,requestId,mime},requestId,this.abort.signal) as DailyMediaStart;
  if(!this.relay.original){const relay=this.relay;this.relay=undefined;await this.options.write({kind:'stop',id:item.id,streamId:relay.streamId},crypto.randomUUID(),this.abort.signal).catch(()=>{});throw Error('主机仍使用旧的视频转发方式，请更新后台。');}
  this.original=new OriginalMediaSink(mse,this.relay.tracks??[],this.error,()=>this.video.currentTime);this.original.setDuration(this.relay.state.duration);this.native=true;this.video.controls=true;if(this.relay.startTime)this.video.currentTime=this.relay.startTime;
  this.options.onState(this.relay.state);void this.readLoop().catch(this.error);
 }
 private async readPage(command:Extract<DailyMediaNativeAction,{kind:'read'}>){for(let attempt=0;;attempt++){try{return await this.options.read(command,this.abort.signal) as DailyMediaPage;}catch(error){this.abort.signal.throwIfAborted();const status=(error as {status?:number}).status;if(attempt>=4||status!==undefined&&![408,502,503,504].includes(status))throw error;await new Promise<void>((resolve,reject)=>{const finish=()=>{clearTimeout(timer);this.abort.signal.removeEventListener('abort',cancel);resolve();},cancel=()=>{finish();reject(this.abort.signal.reason);},timer=setTimeout(finish,250*2**attempt);this.abort.signal.addEventListener('abort',cancel,{once:true});});}}}
 private async readLoop(){const relay=this.relay!,id=this.item!.id;let cursor=0;while(!this.closed){const ranges=this.video.buffered,ahead=[...Array(ranges.length)].some((_,i)=>ranges.start(i)<=this.video.currentTime&&ranges.end(i)>this.video.currentTime+30);if(this.original&&!this.original.needsData||ahead&&!this.video.seeking){await new Promise(r=>setTimeout(r,100));continue;}const page=await this.readPage({kind:'read',id,streamId:relay.streamId,cursor});this.abort.signal.throwIfAborted();if(page.streamId!==relay.streamId||page.reset||!Array.isArray(page.parts)||page.parts.length>8)throw Error('视频流已变化，请重新播放。');if(this.original){this.original.setDuration(page.state.duration);if(page.tracks)this.original.updateTracks(page.tracks);}for(const part of page.parts){if(part.cursor!==++cursor||part.data.length>65536)throw Error('视频分段顺序无效。');this.original!.append(part);}if(page.cursor!==cursor)throw Error('视频分段不完整。');this.seq=Math.max(this.seq,page.state.lastSeq??0);this.options.onState(page.state);if(page.state.ready===0&&page.state.duration===0){this.sourceUnavailableAt??=Date.now();if(Date.now()-this.sourceUnavailableAt>8000)throw Error('源网站已停止提供这个视频，请刷新网页后重试。');}else this.sourceUnavailableAt=undefined;if(page.ended&&this.original)this.original.end();if(!page.parts.length)await new Promise<void>((resolve,reject)=>{const done=()=>{clearTimeout(timer);this.abort.signal.removeEventListener('abort',cancel);resolve();},cancel=()=>{done();reject(this.abort.signal.reason);},timer=setTimeout(done,100);this.abort.signal.addEventListener('abort',cancel,{once:true});});}}
 control(action:{kind:'play'|'pause'}|{kind:'seek';time:number}){if(!this.item||this.closed)return Promise.reject(Error('视频已关闭。'));if(!this.native&&action.kind==='play')void this.video.play().catch(()=>{});if(!this.native&&action.kind==='pause')this.video.pause();const command={kind:'control' as const,id:this.item.id,seq:++this.seq,action};const next=this.tail.catch(()=>{}).then(async()=>{this.abort.signal.throwIfAborted();const value=await this.options.write(command,crypto.randomUUID(),this.abort.signal) as DailyMediaState;this.options.onState(value);});this.tail=next;return next;}
 get usesNativeControls(){return this.native;}
 dispose(){if(this.closed)return;this.closed=true;this.abort.abort();this.native=false;this.video.removeEventListener('play',this.nativePlay);this.video.removeEventListener('pause',this.nativePause);this.video.removeEventListener('seeking',this.nativeSeek);this.video.removeEventListener('seeked',this.nativeSeeked);this.video.pause();if(this.item&&this.options.pauseOnDispose!==false)void this.options.write({kind:'control',id:this.item.id,seq:++this.seq,action:{kind:'pause'}},crypto.randomUUID()).catch(()=>{});if(this.relay&&this.item)void this.options.write({kind:'stop',id:this.item.id,streamId:this.relay.streamId},crypto.randomUUID()).catch(()=>{});this.original?.dispose();if(this.url)URL.revokeObjectURL(this.url);this.video.removeAttribute?.('src');this.video.load();}
}
