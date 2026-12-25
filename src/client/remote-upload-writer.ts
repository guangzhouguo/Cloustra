interface Options {
 rangeBytes:65536|1048576;window:1|2;signal:AbortSignal;check():void;onConfirmed(bytes:number):void;
 write(offset:number,bytes:Uint8Array,signal:AbortSignal):Promise<number>;
}
/** Bounded read-ahead; progress is durable, contiguous and never inferred from send(). */
export async function writeRemoteUpload(file:File|Uint8Array,start:number,options:Options):Promise<void>{
 const cancelled=new AbortController(),signal=AbortSignal.any([options.signal,cancelled.signal]);
 const size=file instanceof Uint8Array?file.byteLength:file.size;
 const pending:Array<Promise<number>>=[];let offset=start,failure:unknown;
 const check=()=>{signal.throwIfAborted();options.check();};
 const confirm=async()=>{const confirmed=await pending[0];check();pending.shift();options.onConfirmed(confirmed);};
 try{
  while(offset<size){
   check();const end=Math.min(size,offset+options.rangeBytes),bytes=file instanceof Uint8Array?file.subarray(offset,end):new Uint8Array(await file.slice(offset,end).arrayBuffer());check();
   if(bytes.length!==end-offset)throw Error('所选文件未读取完整。');
   const write=options.write(offset,bytes,signal).then(confirmed=>{if(confirmed!==end)throw Error('上传进度未确认。');return confirmed;}).catch(error=>{failure??=error;cancelled.abort(error);throw error;});
   void write.catch(()=>{});pending.push(write);offset=end;
   if(pending.length===options.window)await confirm();
  }
  while(pending.length)await confirm();
 }catch(error){cancelled.abort(error);await Promise.allSettled(pending);throw failure??error;}
}
