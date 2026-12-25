import {gzipSync,Gunzip} from 'fflate';
import type {DailyPreviewData,DailyPreviewEvent} from './daily-chrome-preview.js';
import {dailyChromeBase64,dailyChromeBytes} from './daily-chrome-wire.js';

const wireLimit=4*1024*1024,styleLimit=8*1024*1024,fragmentSize=49152;
export function packDailyPreview(event:DailyPreviewData):DailyPreviewEvent[]{
 let bytes=new TextEncoder().encode(JSON.stringify(event));
 if(bytes.length<=96000)return [event];
 // Keep the existing wire and fragment budgets. Do not compress unrelated
 // data or force small pages to negotiate a different preview format.
 let styleBytes:number|undefined;
 if(event.kind==='inline-styles'&&event.manifest&&bytes.length>3*1024*1024){
  if(bytes.length>styleLimit)throw Error('Preview stylesheet limit');
  const packed=gzipSync(bytes,{level:1});
  if(packed.length<bytes.length){styleBytes=bytes.length;bytes=packed;}
 }
 if(bytes.length>wireLimit)throw Error('Preview logical message limit');
 const id=crypto.randomUUID(),total=Math.ceil(bytes.length/fragmentSize),parts:DailyPreviewEvent[]=[];
 for(let at=0;at<bytes.length;at+=fragmentSize)parts.push({
  kind:'fragment',id,part:at/fragmentSize,total,data:dailyChromeBase64(bytes.subarray(at,at+fragmentSize)),
  ...(styleBytes?{styleBytes}:{}),
 });
 return parts;
}

function inflateStyle(bytes:Uint8Array,size:number){
 const raw=new Uint8Array(size);let offset=0;
 const unzip=new Gunzip(chunk=>{
  if(offset+chunk.length>size)throw Error('Preview inflated budget');
  raw.set(chunk,offset);offset+=chunk.length;
 });
 // Bound work before checking the next output slice even for invalid input.
 for(let at=0;at<bytes.length;at+=4096)unzip.push(bytes.subarray(at,at+4096),at+4096>=bytes.length);
 if(offset!==size)throw Error('Preview inflated length');
 return raw;
}

export class DailyPreviewAssembler {
 private active=new Map<string,{at:number;total:number;parts:Uint8Array[];size:number;expires:number;styleBytes?:number}>();
 read(event:DailyPreviewEvent):DailyPreviewData|undefined{
  if(event.kind!=='fragment')return event;
  for(const [id,value]of this.active)if(value.expires<Date.now())this.active.delete(id);
  const {styleBytes}=event;
  if(styleBytes!==undefined&&(!Number.isSafeInteger(styleBytes)||styleBytes<=3*1024*1024||styleBytes>styleLimit))throw Error('Preview stylesheet limit');
  if(!Number.isInteger(event.part)||!Number.isInteger(event.total)||event.total<1||event.total>Math.ceil(wireLimit/fragmentSize)||event.part<0||event.part>=event.total||event.data.length>65536)throw Error('Preview fragment limit');
  let value=this.active.get(event.id);
  if(!value){
   if(event.part||this.active.size>=2)throw Error('Preview fragment order');
   value={at:0,total:event.total,parts:[],size:0,expires:Date.now()+1800000,styleBytes};this.active.set(event.id,value);
  }
  if(value.at!==event.part||value.total!==event.total||value.styleBytes!==styleBytes)throw Error('Preview fragment order');
  const bytes=dailyChromeBytes(event.data);
  if((value.size+=bytes.length)>wireLimit)throw Error('Preview logical limit');
  value.parts.push(bytes);value.at++;
  if(value.at!==value.total)return;
  this.active.delete(event.id);
  const whole=new Uint8Array(value.size);let at=0;
  for(const p of value.parts){whole.set(p,at);at+=p.length;}
  const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(styleBytes?inflateStyle(whole,styleBytes):whole));
  if(styleBytes&&(data?.kind!=='inline-styles'||data.manifest!==true))throw Error('Preview stylesheet type');
  if(!['html','resource','inline-styles','frame'].includes(data?.kind))throw Error('Preview logical type');
  return data;
 }
 clear(){this.active.clear();}
}
