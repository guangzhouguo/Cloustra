/** Bound active work without rejecting queued downloads or retaining their bytes. */
export class AsyncWorkQueue {
 private active=0;private waiting=new Set<()=>void>();
 constructor(private concurrency:number){}
 run<T>(work:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  return new Promise<T>((resolve,reject)=>{
   const cancel=()=>{this.waiting.delete(start);reject(signal?.reason??new DOMException('Aborted','AbortError'));};
   const start=()=>{
    this.waiting.delete(start);signal?.removeEventListener('abort',cancel);
    if(signal?.aborted){cancel();return;}
    this.active++;
    void Promise.resolve().then(work).then(resolve,reject).finally(()=>{this.active--;this.pump();});
   };
   if(signal?.aborted){cancel();return;}
   this.waiting.add(start);signal?.addEventListener('abort',cancel,{once:true});this.pump();
  });
 }
 private pump(){while(this.active<this.concurrency&&this.waiting.size)this.waiting.values().next().value!();}
}
