import type {LocalVideoTrack,Track,TrackProcessor} from 'livekit-client';

// The desktop compositor can include even a content-protected overlay. Keep
// the local corner marks out of the published track, before WebRTC creates layers.
// Chromium exposes these two APIs on the window in the desktop app.
type FrameIO={
 MediaStreamTrackProcessor:new(options:{track:MediaStreamTrack;maxBufferSize:number})=>{readable:ReadableStream<VideoFrame>};
 MediaStreamTrackGenerator:new(options:{kind:'video'})=>MediaStreamTrack&{writable:WritableStream<VideoFrame>};
};

type Mark={right:boolean;bottom:boolean;length:number;edge:number;horizontal:string;vertical:string};

// Read the four tips together. Some capturers already exclude the overlay.
// In that case even the pixels in the corners should pass through untouched.
function findMarks(probe:OffscreenCanvasRenderingContext2D,frame:VideoFrame){
 const w=frame.displayWidth,h=frame.displayHeight;
 const size=Math.min(Math.floor(Math.min(w,h)/2),Math.ceil(Math.min(w,h)*0.05)+4);
 const marks:Mark[]=[];
 if(size<6)return marks;
 if(probe.canvas.width!==2*size)probe.canvas.width=probe.canvas.height=2*size;
 for(const x of [0,1])for(const y of [0,1]){
  probe.drawImage(frame,x*(w-size),y*(h-size),size,size,x*size,y*size,size,size);
 }
 const pixels=probe.getImageData(0,0,2*size,2*size).data;
 for(const right of [false,true])for(const bottom of [false,true]){
  const offset=(x:number,y:number)=>4*((bottom?2*size-1-y:y)*2*size+(right?2*size-1-x:x));
  const green=(x:number,y:number)=>{
   const i=offset(x,y);
   const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
   return g>100&&g-r>65&&g-b>24&&b-r>8;
  };
  if(!green(0,0))continue;
  // Require two similarly long thin arms meeting at the very tip.
  // One green status icon or a filled green corner is not a sharing mark.
  let width=0,height=0;
  while(width<size&&green(width,0))width++;
  while(height<size&&green(0,height))height++;
  const length=Math.max(width,height);
  if(length<5||Math.min(width,height)<length*0.75)continue;
  const mid=Math.floor(length/2);
  let dx=0,dy=0;
  while(dx<mid&&green(dx,mid))dx++;
  while(dy<mid&&green(mid,dy))dy++;
  const edge=Math.max(dx,dy);
  if(!dx||!dy||edge*3>length)continue;
  // Allow for chroma subsampling on scaled tracks.
  const thickness=Math.min(mid,edge+1);
  // Use a typical nearby background color for each short stroke. Copying
  // neighbouring pixels would duplicate the tips of icons right beside it.
  const background=(horizontal:boolean)=>{
   const samples=[];
   for(let n=1;n<=7;n++){
    const along=thickness+Math.floor((length-thickness)*n/8);
    samples.push(horizontal?offset(along,thickness):offset(thickness,along));
   }
   const light=(i:number)=>pixels[i]*3+pixels[i+1]*6+pixels[i+2];
   samples.sort((a,b)=>light(a)-light(b));
   const i=samples[3];
   return 'rgb('+pixels[i]+','+pixels[i+1]+','+pixels[i+2]+')';
  };
  marks.push({right,bottom,length:Math.min(size,length+2),edge:thickness,
   horizontal:background(true),vertical:background(false)});
 }
 return marks;
}

function coverMark(ctx:OffscreenCanvasRenderingContext2D,frame:VideoFrame,mark:Mark){
 const {right,bottom,length,edge}=mark;
 const w=frame.displayWidth,h=frame.displayHeight;
 const x=right?w-edge:0,y=bottom?h-edge:0;
 ctx.fillStyle=mark.horizontal;
 ctx.fillRect(right?w-length:0,y,length,edge);
 ctx.fillStyle=mark.vertical;
 ctx.fillRect(x,bottom?h-length:edge,edge,length-edge);
}

export async function protectPresenterCorners(video:LocalVideoTrack,onFailure:()=>void){
 const bridge=(globalThis as {cloustraMeeting?:{shareChanged?:unknown;cornerVersion?:number}}).cloustraMeeting;
 // Earlier hosts draw a continuous border. Never enable that overlay with a corner-only filter.
 if(typeof bridge?.shareChanged!=='function'||bridge.cornerVersion!==3)return false;
 const {MediaStreamTrackProcessor:Reader,MediaStreamTrackGenerator:Generator}=globalThis as unknown as Partial<FrameIO>;
 if(!Reader||!Generator||typeof VideoFrame==='undefined'||typeof OffscreenCanvas==='undefined')return false;
 const canvas=new OffscreenCanvas(1,1);
 const ctx=canvas.getContext('2d',{alpha:false});
 if(!ctx)return false;
 const probe=new OffscreenCanvas(1,1).getContext('2d',{alpha:false,willReadFrequently:true});
 if(!probe)return false;
 let abort:AbortController|undefined;
 const processor:TrackProcessor<Track.Kind.Video>={
  name:'cloustra-presenter-corners',
  async init({track}){
   const output=new Generator({kind:'video'});
   const source=new Reader({track,maxBufferSize:1});
   const control=new AbortController();
   abort=control;
   output.contentHint='detail';
   this.processedTrack=output;
   const clean=new TransformStream<VideoFrame,VideoFrame>({
    transform(frame,stream){
     const w=frame.displayWidth,h=frame.displayHeight;
     let passed=false;
     try{
      const marks=findMarks(probe,frame);
      if(!marks.length){
       stream.enqueue(frame);
       passed=true;
       return;
      }
      if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
      ctx.drawImage(frame,0,0,w,h);
      for(const mark of marks)coverMark(ctx,frame,mark);
      stream.enqueue(new VideoFrame(canvas,{timestamp:frame.timestamp}));
     }finally{if(!passed)frame.close();}
    }
   });
   void source.readable.pipeThrough(clean,{signal:control.signal}).pipeTo(output.writable,{signal:control.signal})
    .catch(()=>{
     if(control.signal.aborted||track.readyState==='ended')return;
     output.stop();
     onFailure();
    });
  },
  async restart(opts){await this.destroy();await this.init(opts);},
  async destroy(){abort?.abort();this.processedTrack?.stop();canvas.width=canvas.height=1;},
 };
 try{
  await video.setProcessor(processor,false);
  return video.mediaStreamTrack===processor.processedTrack;
 }catch{
  await processor.destroy();
  return false;
 }
}
