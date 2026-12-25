/** Installed before website scripts in the owned backend. Copies compressed MSE
 * input bytes, never pixels, decoded audio, captureStream or MediaRecorder. */
export function installMediaBytesWorld(){
 type Part={cursor:number;track:number;append:number;final:boolean;initial:boolean;generation:number;mime:string;bytes:Uint8Array;offset:number;mode:AppendMode;start:number;end:number;from?:number;to?:number};
 type Track={id:number;mime:string;seen:boolean;active:boolean;generation:number};
 type Record={tracks:Track[];parts:Part[];bytes:number;cursor:number;append:number;ended:boolean;error?:string};
 const records=new WeakMap<MediaSource,Record>(),urls=new Map<string,Record>(),elementKeys=new WeakMap<HTMLMediaElement,string>(),ids=new WeakMap<HTMLMediaElement,string>(),sourceUrls=new WeakMap<HTMLMediaElement,string>(),elements=new Map<string,HTMLMediaElement>(),sequences=new Map<string,number>(),streams=new Map<string,{id:string;requestId:string;record:Record;src:string;sent:number;sourceCursor:number;prefix:Part[];pending:Array<{cursor:number;part:Part}>}>();
 const uid=()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=b[6]&15|64;b[8]=b[8]&63|128;const h=Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);};
 const get=(m:MediaSource)=>{let r=records.get(m);if(!r){r={tracks:[],parts:[],bytes:0,cursor:0,append:0,ended:false};records.set(m,r);observe(m,r);}return r;};
 const create=URL.createObjectURL;URL.createObjectURL=function(object:Blob|MediaSource){const url=create.call(this,object);if(object instanceof MediaSource)urls.set(url,get(object));return url;};
 // A rolling byte cache retains initialization data and recent segments, not
 // the cumulative lifetime of playback. Consumed prefixes can be discarded.
 const trim=(r:Record)=>{while(r.bytes>33554432){let index=r.parts.findIndex(p=>!p.initial);if(index<0)index=r.parts.findIndex(p=>p.generation!==r.tracks[p.track].generation);if(index<0){r.error='媒体初始化数据过大，请重新打开视频。';break;}const append=r.parts[index].append;while(r.parts[index]?.append===append){r.bytes-=r.parts[index].bytes.length;r.parts.splice(index,1);}const generations=new Set(r.parts.filter(p=>!p.initial).map(p=>p.track+':'+p.generation));r.parts=r.parts.filter(p=>{if(p.initial&&p.generation!==r.tracks[p.track].generation&&!generations.has(p.track+':'+p.generation)){r.bytes-=p.bytes.length;return false;}return true;});}};
 const sweep=()=>{const live=new Set([...document.querySelectorAll<HTMLMediaElement>('video,audio')].flatMap(v=>[v.currentSrc,v.src]));for(const [url]of urls)if(!live.has(url)&&![...streams.values()].some(s=>s.src===url))urls.delete(url);};
 const revoke=URL.revokeObjectURL;URL.revokeObjectURL=function(url:string){revoke.call(this,url);setTimeout(sweep,1000);};
 const buffers=new WeakMap<SourceBuffer,Track>();
 // Instrument only the owned MediaSource instance. Sites inspect the native
 // prototypes and can reject playback if they are globally replaced.
 function observe(media:MediaSource,record:Record){
  media.addEventListener('sourceended',()=>{record.ended=true;});
  media.addEventListener('sourceopen',()=>{record.ended=false;});
  media.sourceBuffers.addEventListener('removesourcebuffer',()=>{const live=new Set([...Array(media.sourceBuffers.length)].map((_,i)=>buffers.get(media.sourceBuffers[i])));for(const t of record.tracks)t.active=live.has(t);});
  const add=media.addSourceBuffer;
  media.addSourceBuffer=function(mime:string){
  const buffer=add.call(this,mime),record=get(this),track={id:record.tracks.length,mime,seen:false,active:true,generation:0};record.tracks.push(track);buffers.set(buffer,track);
  const change=buffer.changeType;buffer.changeType=function(value:string){change.call(buffer,value);track.mime=value;track.seen=false;track.generation++;};
  const append=buffer.appendBuffer;buffer.appendBuffer=function(data:BufferSource){
   // Preserve native errors and website behavior. Capture failures only affect
   // the replica, never throw back into the site's appendBuffer call.
   const view=data instanceof ArrayBuffer?new Uint8Array(data):new Uint8Array(data.buffer,data.byteOffset,data.byteLength),offset=buffer.timestampOffset,mode=buffer.mode,start=buffer.appendWindowStart,end=buffer.appendWindowEnd;
   const before=[...Array(buffer.buffered.length)].map((_,i)=>[buffer.buffered.start(i),buffer.buffered.end(i)]);const result=append.call(buffer,data);
   try{if(record.tracks.length>8||view.byteLength>16777216){record.error='原始媒体缓冲已达到上限，请重新打开视频。';return result;}
    const initial=!track.seen,append=++record.append;track.seen=true;
    for(let p=0;p<view.length;p+=32768){const bytes=view.slice(p,p+32768);record.parts.push({cursor:++record.cursor,track:track.id,mime:track.mime,append,final:p+32768>=view.length,initial,generation:track.generation,bytes,offset,mode,start,end});record.bytes+=bytes.length;}record.ended=false;buffer.addEventListener('updateend',()=>{try{const after=[...Array(buffer.buffered.length)].map((_,i)=>[buffer.buffered.start(i),buffer.buffered.end(i)]),added=after.flatMap(([a,b])=>{let ranges=[[a,b]];for(const [c,d]of before)ranges=ranges.flatMap(([x,y])=>d<=x||c>=y?[[x,y]]:[...(x<c?[[x,c]]:[]),...(d<y?[[d,y]]:[])]);return ranges;});if(added.length){const from=Math.min(...added.map(r=>r[0])),to=Math.max(...added.map(r=>r[1]));for(const p of record.parts)if(p.append===append){p.from=from;p.to=to;}}}catch{}},{once:true});trim(record);
   }catch{record.error='无法读取原始媒体分段。';}return result;
  };return buffer;
 };
 }
 const element=(id:string)=>{const v=elements.get(id);if(!v?.isConnected||v.currentSrc!==sourceUrls.get(v))throw Error('Media element changed');return v;};
 const state=(id:string)=>{const v=element(id);return {id,elementId:elementKeys.get(v),lastSeq:sequences.get(id)??0,kind:v instanceof HTMLVideoElement?'video':'audio',title:(v.getAttribute('aria-label')||v.title||document.title).slice(0,1024),time:Number.isFinite(v.currentTime)?v.currentTime:0,duration:Number.isFinite(v.duration)?v.duration:0,paused:v.paused,ready:v.readyState,width:v instanceof HTMLVideoElement?v.videoWidth:0,height:v instanceof HTMLVideoElement?v.videoHeight:0,src:v.currentSrc.slice(0,4096)};};
 const run=async(input:any)=>{
  if(input.kind==='list'){for(const [id,v]of elements)if(!v.isConnected||v.currentSrc!==sourceUrls.get(v)){ids.delete(v);elements.delete(id);streams.delete(id);sequences.delete(id);}sweep();for(const v of [...document.querySelectorAll<HTMLMediaElement>('video,audio')].slice(0,8)){let id=ids.get(v);if(!id){id=uid();if(!elementKeys.has(v))elementKeys.set(v,uid());ids.set(v,id);sourceUrls.set(v,v.currentSrc);elements.set(id,v);}if(v.getAttribute('data-butler-media')!==id)v.setAttribute('data-butler-media',id);}return [...elements.keys()].slice(0,8).map(state);}
  const v=element(input.id);
  if(input.kind==='control'){if(!Number.isSafeInteger(input.seq)||input.seq<1)throw Error('Invalid media sequence');if(input.seq<=(sequences.get(input.id)??0))return state(input.id);sequences.set(input.id,input.seq);if(input.action.kind==='pause')v.pause();else if(input.action.kind==='play')void v.play().catch(()=>{});else if(input.action.kind==='seek'){if(!Number.isFinite(input.action.time)||input.action.time<0||input.action.time>v.duration)throw Error('Media seek outside duration');const stream=streams.get(input.id);if(stream){const last=stream.pending.at(-1)?.part,rest=last&&!last.final?[...new Map([...stream.prefix,...stream.record.parts].filter(p=>p.append===last.append&&p.cursor>last.cursor).map(p=>[p.cursor,p])).values()].sort((a,b)=>a.cursor-b.cursor):[];stream.prefix=[...rest,...stream.record.parts.filter(p=>p.initial||(p.to??Infinity)>=input.action.time-2)];stream.sourceCursor=stream.record.cursor;}v.currentTime=input.action.time;}return state(input.id);}
  if(input.kind==='start'){
   const record=urls.get(v.currentSrc);if(!record?.tracks.length)throw Error('该视频尚未提供可转发的原始媒体分段。');if(record.error)throw Error(record.error);
   let stream=streams.get(input.id);if(!stream||stream.requestId!==input.requestId){stream={id:uid(),requestId:input.requestId,record,src:v.currentSrc,sent:0,sourceCursor:record.cursor,prefix:[...record.parts],pending:[]};streams.set(input.id,stream);}
   return {streamId:stream.id,mime:record.tracks[0].mime,original:true,tracks:record.tracks.filter(t=>t.active||record.parts.some(p=>p.track===t.id)).map(t=>({id:t.id,mime:t.mime})),startTime:record.parts.some((p,i)=>i>0&&p.cursor>record.parts[i-1].cursor+1)?v.currentTime:0,state:state(input.id)};
  }
  const stream=streams.get(input.id);if(!stream||stream.id!==input.streamId||v.currentSrc!==stream.src||urls.get(v.currentSrc)!==stream.record)throw Error('Media stream changed');
  if(input.kind==='stop'){streams.delete(input.id);return {};}
  if(input.kind==='read'){
   const record=stream.record;if(record.error)throw Error(record.error);
   if(input.cursor>stream.sent||input.cursor<stream.sent-stream.pending.length)throw Error('Media stream changed');
   stream.pending=stream.pending.filter(p=>p.cursor>input.cursor);
   while(stream.pending.length<4){let part=stream.prefix.shift();if(!part){part=record.parts.find(p=>p.cursor>stream.sourceCursor);if(!part)break;if(part.cursor!==stream.sourceCursor+1)throw Error('视频读取落后于缓冲，请重新打开。');stream.sourceCursor=part.cursor;}stream.pending.push({cursor:++stream.sent,part});}
   const parts=stream.pending.map(({cursor,part:p})=>{let binary='';for(const b of p.bytes)binary+=String.fromCharCode(b);return {cursor,track:p.track,append:p.append,final:p.final,mime:p.mime,data:btoa(binary),offset:p.offset,mode:p.mode,start:p.start,end:Number.isFinite(p.end)?p.end:null};});
   return {streamId:stream.id,cursor:parts.at(-1)?.cursor??input.cursor,parts,tracks:record.tracks.map(t=>({id:t.id,mime:t.mime,active:t.active||stream.pending.some(p=>p.part.track===t.id)||stream.prefix.some(p=>p.track===t.id)||record.parts.some(p=>p.track===t.id&&p.cursor>stream.sourceCursor)})),state:state(input.id),ended:record.ended&&stream.sourceCursor===record.cursor&&!stream.prefix.length};
  }
  throw Error('Invalid media operation');
 };
 return {run,dispose:()=>{for(const v of elements.values())v.pause();elements.clear();streams.clear();urls.clear();}};
}
