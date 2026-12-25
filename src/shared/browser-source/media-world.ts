/** Runs only in an isolated world belonging to an explicitly owned web frame.
 * No website code, SDP, cookies or other Chrome tabs enter this registry. */
export function installDailyMediaWorld(){
 const randomId=()=>{if(crypto.randomUUID)return crypto.randomUUID();const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=bytes[6]&15|64;bytes[8]=bytes[8]&63|128;const h=Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('');return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);};
 const captures=new WeakMap<HTMLMediaElement,{src:string;stream:MediaStream}>(),ids=new WeakMap<HTMLMediaElement,string>(),elements=new Map<string,HTMLMediaElement>();
 type Relay={id:string;requestId:string;recorder:MediaRecorder;stream:MediaStream;audio?:AudioContext;parts:Array<{cursor:number;data:string;size:number}>;bytes:number;cursor:number;pendingBytes:number;error?:string;tail:Promise<void>;timer:ReturnType<typeof setTimeout>;active:boolean;draw?:ReturnType<typeof setInterval>};
 let lastFailure:unknown;const relays=new Map<string,Relay>(),sequences=new Map<string,number>();
 const fail=(message:string):never=>{throw Error(message);};
 const element=(id:string)=>{const node=elements.get(id);return node?.isConnected?node:fail('Media element changed');};
 const state=(id:string)=>{const v=element(id);return {id,lastSeq:sequences.get(id)??0,kind:v instanceof HTMLVideoElement?'video':'audio',title:(v.getAttribute('aria-label')||v.title||document.title).slice(0,1024),time:Number.isFinite(v.currentTime)?v.currentTime:0,duration:Number.isFinite(v.duration)?v.duration:0,paused:v.paused,ready:v.readyState,width:v instanceof HTMLVideoElement?v.videoWidth:0,height:v instanceof HTMLVideoElement?v.videoHeight:0,src:v.currentSrc.slice(0,4096)};};
 const stop=(id:string)=>{const r=relays.get(id);if(!r)return;r.active=false;clearTimeout(r.timer);clearInterval(r.draw);if(r.recorder.state!=='inactive')r.recorder.stop();for(const track of r.stream.getTracks())track.stop();void r.audio?.close();r.parts=[];relays.delete(id);};
 const touch=(r:Relay)=>{clearTimeout(r.timer);r.timer=setTimeout(()=>stop([...relays].find(([,v])=>v===r)?.[0]??''),15000);};
 const run=async(input:{kind:string;id?:string;requestId?:string;streamId?:string;mime?:string;cursor?:number;seq?:number;action?:{kind:string;time?:number}}):Promise<any>=>{
  if(input.kind==='list'){
   for(const [id,v]of elements)if(!v.isConnected){stop(id);elements.delete(id);sequences.delete(id);}
   for(const v of [...document.querySelectorAll('video,audio')].slice(0,8) as HTMLMediaElement[]){let id=ids.get(v);if(!id){id=randomId();ids.set(v,id);elements.set(id,v);}if(v.getAttribute('data-butler-media')!==id)v.setAttribute('data-butler-media',id);}
   return [...elements.keys()].slice(0,8).map(state);
  }
  const id=input.id!,v=element(id);
  if(input.kind==='control'){
   if(!Number.isSafeInteger(input.seq)||input.seq!<1)fail('Invalid media sequence');if(input.seq!<=(sequences.get(id)??0))return state(id);sequences.set(id,input.seq!);
   if(input.action?.kind==='pause'){v.pause();const r=relays.get(id);if(r?.recorder.state==='recording')r.recorder.pause();}else if(input.action?.kind==='play'){const r=relays.get(id);if(r?.recorder.state==='paused')r.recorder.resume();void v.play().catch(()=>{});}else if(input.action?.kind==='seek'){if(!Number.isFinite(input.action.time)||input.action.time!<0||!Number.isFinite(v.duration)||input.action.time!>v.duration)fail('Media seek outside duration');v.currentTime=input.action.time!;}else fail('Invalid media action');return state(id);
  }
  if(input.kind==='start'){
   const previous=relays.get(id);if(previous&&previous.requestId===input.requestId)return {streamId:previous.id,mime:previous.recorder.mimeType,state:state(id)};stop(id);
   const mime=input.mime!;if(!['video/mp4;codecs="avc1.42001E,mp4a.40.2"','video/webm;codecs=vp8,opus'].includes(mime)||!MediaRecorder.isTypeSupported(mime))fail('Media encoding unavailable');
   void v.play().catch(()=>{});if(v.readyState<2)await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{v.removeEventListener('loadeddata',ready);reject(Error('Media data is not ready'));},4000),ready=()=>{clearTimeout(timer);resolve();};v.addEventListener('loadeddata',ready,{once:true});});
   let base=captures.get(v);if(!base||base.src!==v.currentSrc){base={src:v.currentSrc,stream:(v as HTMLMediaElement&{captureStream():MediaStream}).captureStream()};captures.set(v,base);}const captured=base.stream;if(!captured.getVideoTracks().length)fail('Source media has no capturable video track');
   // Normalize pacing/sample format for the fallback encoder. Movie byte reuse
   // remains first choice; this bounded 15fps relay handles MSE and loop/seek.
   const video=v as HTMLVideoElement,canvas=document.createElement('canvas'),factor=Math.min(1,1280/video.videoWidth,720/video.videoHeight);canvas.width=Math.max(2,Math.round(video.videoWidth*factor/2)*2);canvas.height=Math.max(2,Math.round(video.videoHeight*factor/2)*2);const context=canvas.getContext('2d')!,paint=()=>{if(!video.paused)context.drawImage(video,0,0,canvas.width,canvas.height);};paint();const draw=setInterval(paint,1000/15),stream=canvas.captureStream(15);let audio:AudioContext|undefined;
   if(captured.getAudioTracks().length){audio=new AudioContext({sampleRate:48000});await audio.resume();const output=audio.createMediaStreamDestination();audio.createMediaStreamSource(captured).connect(output);for(const track of output.stream.getAudioTracks())stream.addTrack(track);}
   let recorder:MediaRecorder;try{recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:1200000,audioBitsPerSecond:128000,videoKeyFrameIntervalDuration:500} as MediaRecorderOptions);}catch(error){clearInterval(draw);for(const track of stream.getTracks())track.stop();void audio?.close();throw error;}const r={} as Relay;
   Object.assign(r,{id:randomId(),requestId:input.requestId,recorder,stream,audio,draw,parts:[],bytes:0,cursor:0,pendingBytes:0,tail:Promise.resolve(),active:true});relays.set(id,r);touch(r);
   recorder.onerror=()=>{r.error='Source media encoder failed';};
   recorder.ondataavailable=event=>{if(!event.data.size||!r.active)return;if(event.data.size>1048576||r.pendingBytes+event.data.size>2097152){r.error='Media segment budget exceeded';lastFailure={reason:r.error,segmentBytes:event.data.size,pendingBytes:r.pendingBytes};stop(id);return;}r.pendingBytes+=event.data.size;r.tail=r.tail.then(async()=>{const data=new Uint8Array(await event.data.arrayBuffer());if(!r.active)return;for(let offset=0;offset<data.length;offset+=32768){const part=data.subarray(offset,offset+32768);let binary='';for(const b of part)binary+=String.fromCharCode(b);r.parts.push({cursor:++r.cursor,data:btoa(binary),size:part.length});r.bytes+=part.length;}while(r.bytes>2097152)r.bytes-=r.parts.shift()!.size;}).finally(()=>{r.pendingBytes-=event.data.size;});};
   try{recorder.start(150);}catch(error){stop(id);throw error;}return {streamId:r.id,mime:recorder.mimeType,state:state(id)};
  }
  const relay=relays.get(id);if(!relay||relay.id!==input.streamId)fail('Media stream changed');
  if(input.kind==='stop'){stop(id);return {};}
  if(input.kind==='read'){touch(relay!);await relay!.tail;if(relay!.error)fail(relay!.error);const cursor=input.cursor??0,reset=relay!.parts.length>0&&cursor<relay!.parts[0].cursor-1,parts=[];let bytes=0;for(const p of relay!.parts){if(p.cursor<=cursor)continue;if(bytes+p.size>131072)break;parts.push({cursor:p.cursor,data:p.data});bytes+=p.size;}return {streamId:relay!.id,cursor:parts.at(-1)?.cursor??cursor,parts,state:state(id),...(reset?{reset:true}:{})};}
  return fail('Invalid media operation');
 };
 return {run,diagnostics:()=>({lastFailure,active:[...relays].map(([id,r])=>({id,error:r.error,mime:r.recorder.mimeType,recorder:r.recorder.state,queued:r.bytes,pending:r.pendingBytes,cursor:r.cursor}))}),dispose:()=>{for(const id of [...relays.keys()])stop(id);elements.clear();}};
}
