import {CHROME_RENDER_LIMITS,type ChromeRenderChunk,type ChromeRenderFrame} from '../../../shared/chrome-render.js';
import {browserError} from '../network.js';
interface RecordFrame {frame:ChromeRenderFrame;bytes:Buffer;order:number}
/** Encoded frames are ephemeral: two delivered, one latest candidate, metadata only after presentation. */
export class ChromeRenderFrames {
 private delivered=new Map<string,RecordFrame>();private references=new Map<string,{frame:ChromeRenderFrame;order:number}>();
 private pending?:RecordFrame;private order=0;private generation=0;private closed=false;private listeners=new Set<()=>void>();
 private check(){if(this.closed)throw browserError('网页画面已关闭。',410);}
 private wake(){for(const listener of [...this.listeners])listener();}
 offer(frame:ChromeRenderFrame,bytes:Uint8Array){
  this.check();if(!bytes.length||bytes.length>CHROME_RENDER_LIMITS.frameBytes||frame.size!==bytes.length||frame.mime!=='image/jpeg'||!Number.isInteger(frame.width)||!Number.isInteger(frame.height)||frame.width<1||frame.width>CHROME_RENDER_LIMITS.maxWidth||frame.height<1||frame.height>CHROME_RENDER_LIMITS.maxHeight)throw browserError('网页画面大小超限。',413);
  if(this.delivered.has(frame.frameId)||this.references.has(frame.frameId)||this.pending?.frame.frameId===frame.frameId)return;
  this.pending={frame:Object.freeze({...frame}),bytes:Buffer.from(bytes),order:++this.order};this.wake();
 }
 private read(after?:string):ChromeRenderFrame|undefined{
  this.check();const previous=after?this.delivered.get(after)??this.references.get(after):undefined,order=previous?.order??0;
  for(const value of this.delivered.values())if(value.order>order)return value.frame;
  if(this.pending&&this.delivered.size<CHROME_RENDER_LIMITS.frames){const value=this.pending;this.pending=undefined;this.delivered.set(value.frame.frameId,value);return value.frame;}
 }
 async next(after:string|undefined,signal:AbortSignal,waitMs:number):Promise<ChromeRenderFrame|undefined>{
  signal.throwIfAborted();const generation=this.generation,deadline=Date.now()+Math.min(20000,Math.max(0,waitMs));
  for(;;){if(generation!==this.generation){this.check();throw browserError('网页视图已变化。',409);}const value=this.read(after);if(value)return value;const remaining=deadline-Date.now();if(remaining<=0)return;
   await new Promise<void>((resolve,reject)=>{let timer:ReturnType<typeof setTimeout>;const clean=()=>{clearTimeout(timer);this.listeners.delete(done);signal.removeEventListener('abort',abort);},done=()=>{clean();resolve();},abort=()=>{clean();reject(signal.reason);};this.listeners.add(done);signal.addEventListener('abort',abort,{once:true});timer=setTimeout(done,remaining);if(signal.aborted)abort();});
  }
 }
 chunk(frameId:string,offset:number):ChromeRenderChunk{
  this.check();const value=this.delivered.get(frameId);if(!value)throw browserError('网页画面已失效。',410);
  if(!Number.isSafeInteger(offset)||offset<0||offset%CHROME_RENDER_LIMITS.chunkBytes!==0||offset>=value.bytes.length)throw browserError('画面读取位置无效。',400);
  const end=Math.min(value.bytes.length,offset+CHROME_RENDER_LIMITS.chunkBytes);return {frameId,offset,data:value.bytes.subarray(offset,end).toString('base64'),...(end<value.bytes.length?{nextOffset:end}:{})};
 }
 presented(frameId:string){
  this.check();if(this.references.has(frameId))return;const value=this.delivered.get(frameId);if(!value)throw browserError('网页画面尚未提供或已失效。',409);
  this.references.set(frameId,{frame:value.frame,order:value.order});while(this.references.size>64)this.references.delete(this.references.keys().next().value!);
  for(const [id,record] of this.delivered)if(record.order<=value.order)this.delivered.delete(id);this.wake();
 }
 reference(frameId:string){this.check();const value=this.references.get(frameId);if(!value)throw browserError('请先核对当前网页画面。',409);return value.frame;}
 invalidate(){this.generation++;this.delivered.clear();this.references.clear();this.pending=undefined;this.wake();}
 stats(){return {delivered:this.delivered.size,pending:this.pending?1:0,listeners:this.listeners.size,bytes:[...this.delivered.values(),...(this.pending?[this.pending]:[])].reduce((n,value)=>n+value.bytes.length,0)};}
 dispose(){if(this.closed)return;this.closed=true;this.invalidate();}
}
