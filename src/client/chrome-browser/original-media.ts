import type {DailyMediaPage} from '../../shared/daily-chrome-media';
type Part = DailyMediaPage['parts'][number];
type Track = {id:number; mime:string; active?:boolean};
type Append = {meta:Part; chunks:Uint8Array<ArrayBuffer>[]; size:number};
type Entry = {buffer:SourceBuffer; mime:string; active:boolean; quota?:boolean; retry?:ReturnType<typeof setTimeout>; queue:Append[]; partial?:Append; pump:()=>void; fail:()=>void};

/** Decode the original compressed tracks locally; no screen capture or re-encoding. */
export class OriginalMediaSink {
 private tracks = new Map<number,Entry>();
 private bytes = 0;
 private ended = false;
 private duration = 0;
 private closed = false;
 constructor(private source:MediaSource, tracks:Track[], private error:(error:unknown)=>void, private time:()=>number=()=>0) {
  if (!tracks.length) throw Error('视频轨道无效。');
  this.updateTracks(tracks);
 }
 private validMime(mime:string) {return typeof mime==='string'&&mime.length<=256&&/^(video|audio)\/(mp4|webm)(;|$)/i.test(mime);}
 updateTracks(tracks:Track[]) {
  if (this.closed) return;
  if (tracks.length>8) throw Error('视频轨道无效。');
  for (const track of tracks) {
   if (!Number.isSafeInteger(track.id)||track.id<0||!this.validMime(track.mime)) throw Error('视频格式无效。');
   const old=this.tracks.get(track.id);
   if (old) {old.active=track.active!==false;continue;}
   if (track.active===false) continue;
   const buffer=this.source.addSourceBuffer(track.mime);
   const entry:Entry={buffer,mime:track.mime,active:true,queue:[],pump:()=>this.pump(track.id),fail:()=>this.fail(Error('原始视频分段无法解码。'))};
   this.tracks.set(track.id,entry);
   buffer.addEventListener('updateend',entry.pump);
   buffer.addEventListener('error',entry.fail);
  }
  for (const id of this.tracks.keys()) this.pump(id);
 }
 get needsData(){return !this.closed&&![...this.tracks.values()].some(t=>t.quota)&&(this.bytes<8388608||[...this.tracks.values()].some(t=>t.partial&&!t.queue.length));}
 append(part:Part) {
  if(this.closed)return;
  const entry=this.tracks.get(part.track!);
  if(!entry||typeof part.data!=='string'||part.data.length>65536)throw Error('视频轨道或分段无效。');
  const bytes=Uint8Array.from(atob(part.data),c=>c.charCodeAt(0));
  if((this.bytes+=bytes.length)>33554432)throw Error('视频解码缓冲已满。');
  let group=entry.partial;
  if(!group)group=entry.partial={meta:part,chunks:[],size:0};
  if(group.meta.append!==part.append||group.meta.mime!==part.mime)throw Error('视频分段顺序无效。');
  group.chunks.push(bytes);group.size+=bytes.length;
  // Preserve the source append boundary: never change timestamp/mode halfway
  // through an ISO BMFF box merely because the transport split it into chunks.
  if(part.final!==false){entry.queue.push(group);entry.partial=undefined;}
  this.ended=false;
  this.pump(part.track!);
 }
 setDuration(value:number){if(Number.isFinite(value)&&value>0&&value<=604800){this.duration=value;this.finish();}}
 end(){this.ended=true;this.finish();}
 private finish(){
  if(!this.closed&&this.duration>0&&this.source.readyState==='open'&&[...this.tracks.values()].every(t=>!t.buffer.updating)){const duration=Math.max(Number.isFinite(this.source.duration)?this.source.duration:0,this.duration,...[...this.tracks.values()].flatMap(t=>[...Array(t.buffer.buffered.length)].map((_,i)=>t.buffer.buffered.end(i))));if(this.source.duration!==duration)this.source.duration=duration;}
  if(this.ended&&!this.closed&&this.source.readyState==='open'&&[...this.tracks.values()].every(t=>!t.buffer.updating&&!t.queue.length&&!t.partial))this.source.endOfStream();
 }
 private fail(error:unknown){if(this.closed)return;this.dispose();this.error(error);}
 private pump(id:number){
  if(this.closed||this.source.readyState==='closed')return;
  const t=this.tracks.get(id);if(!t||t.buffer.updating)return;
  try{
   const b=t.buffer,cutoff=this.time()-30;
   if(b.buffered.length&&cutoff>b.buffered.start(0)+5){b.remove(b.buffered.start(0),cutoff);return;}
   const group=t.queue[0];
   if(!group){
    if(!t.active&&!t.partial){b.removeEventListener('updateend',t.pump);b.removeEventListener('error',t.fail);this.source.removeSourceBuffer(b);this.tracks.delete(id);}
    this.finish();return;
   }
   const part=group.meta;
   if(part.mime&&part.mime!==t.mime){if(!this.validMime(part.mime))throw Error('视频格式无效。');b.changeType(part.mime);t.mime=part.mime;}
   if(part.mode!==undefined&&part.mode!==b.mode){if(!['segments','sequence'].includes(part.mode))throw Error('视频模式无效。');b.mode=part.mode;}
   if(part.offset!==undefined){if(!Number.isFinite(part.offset)||Math.abs(part.offset)>604800)throw Error('视频时间无效。');if(b.timestampOffset!==part.offset)b.timestampOffset=part.offset;}
   const start=part.start??b.appendWindowStart,end=part.end===null?Infinity:part.end??b.appendWindowEnd;
   if(!Number.isFinite(start)||start<0||end<=start||!(end===Infinity||Number.isFinite(end)))throw Error('视频区间无效。');
   if(start!==b.appendWindowStart||end!==b.appendWindowEnd){b.appendWindowStart=0;b.appendWindowEnd=end;b.appendWindowStart=start;}
   const bytes=new Uint8Array(group.size);let offset=0;for(const chunk of group.chunks){bytes.set(chunk,offset);offset+=chunk.length;}
   b.appendBuffer(bytes);t.quota=false;
   t.queue.shift();this.bytes-=group.size;
  }catch(error){if((error as DOMException).name==='QuotaExceededError'&&t.buffer.buffered.length){t.quota=true;clearTimeout(t.retry);t.retry=setTimeout(()=>this.pump(id),250);}else this.fail(error);}
 }
 dispose(){this.closed=true;for(const t of this.tracks.values()){clearTimeout(t.retry);t.buffer.removeEventListener('updateend',t.pump);t.buffer.removeEventListener('error',t.fail);t.queue=[];t.partial=undefined;}this.tracks.clear();this.bytes=0;}
}
