import type {Readable} from 'node:stream';

export const MAX_FRAME_BYTES=512*1024;
/** A bounded JSON-lines reader; returning false stops after one frame. */
export function readLines(input:Readable,receive:(line:string)=>boolean|void,fail:(message:string)=>void):()=>void{
 let chunks:Buffer[]=[],size=0,stopped=false;
 const stop=()=>{stopped=true;input.off('data',data);input.off('end',end);chunks=[];};
 const reject=(message:string)=>{stop();fail(message);};
 const end=()=>{if(size)reject('消息格式不完整。');else stop();};
 const data=(chunk:Buffer|string)=>{
  const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);let start=0;
  while(start<bytes.length&&!stopped){
   const newline=bytes.indexOf(10,start),until=newline<0?bytes.length:newline,part=bytes.subarray(start,until);
   size+=part.length;if(size>MAX_FRAME_BYTES){reject('消息过大。');return;}chunks.push(part);
   if(newline<0)return;
   let line:string;try{line=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size));}catch{reject('消息格式无效。');return;}
   chunks=[];size=0;start=newline+1;
   if(receive(line)===false)stop();
  }
 };
 input.on('data',data);input.on('end',end);return stop;
}
