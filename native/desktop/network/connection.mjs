// Recreate the selected carrier, never replay bytes from an established stream.
export class BrowserConnection {
 constructor({connect,onState=()=>{},retryMs=500,maxRetryMs=10000,waitMs=30000}){
  Object.assign(this,{connect,onState,retryMs,maxRetryMs,waitMs});this.waiters=new Set();this.streams=new Set();this.attempt=0;this.epoch=0;this.closed=false;this.available=false;this.retry();
 }
 retry(){
  if(this.closed||this.connecting)return;
  clearTimeout(this.timer);const epoch=++this.epoch,controller=new AbortController();this.controller=controller;this.connecting=true;
  this.onState({status:'connecting',attempt:this.attempt});
  const fail=error=>{if(epoch!==this.epoch||this.closed)return;this.invalidate(error);};
  void Promise.resolve().then(()=>this.connect(controller.signal,fail,available=>{
   if(epoch===this.epoch&&!this.closed){this.available=available;this.onState({status:available?'connected':'connecting',attempt:this.attempt});if(available)for(const wake of [...this.waiters])wake();}
  })).then(connection=>{
   if(epoch!==this.epoch||this.closed){connection.close();return;}
   this.connection=connection;this.available=true;this.connecting=false;this.attempt=0;this.onState({status:'connected',attempt:0});
   for(const wake of [...this.waiters])wake();
  },fail);
 }
 invalidate(error){
  if(this.closed)return;
  ++this.epoch;this.available=false;this.connecting=false;this.controller?.abort();this.connection?.close();this.connection=undefined;
  for(const stream of this.streams)stream.destroy(Error('网页网络连接已中断'));this.streams.clear();
  this.onState({status:'reconnecting',attempt:++this.attempt,error:error?.message||String(error)});
  clearTimeout(this.timer);const delay=Math.min(this.maxRetryMs,this.retryMs*2**Math.min(this.attempt-1,6));
  this.timer=setTimeout(()=>this.retry(),delay+Math.floor(Math.random()*delay*.2));this.timer.unref?.();
 }
 check(){if(this.closed)return;if(this.connection)this.connection.check?.();else if(!this.connecting)this.retry();}
 resume(){if(!this.closed){this.invalidate(Error('正在恢复网络连接'));this.retry();}}
 async open(host,port,signal){
  if(this.closed||signal?.aborted)throw Error('网页连接已取消');
  const deadline=new AbortController(),timer=setTimeout(()=>deadline.abort(),this.waitMs),abort=signal?AbortSignal.any([signal,deadline.signal]):deadline.signal;
  try{while(!abort.aborted&&!this.closed){
   if(!this.connection||!this.available)await new Promise((resolve,reject)=>{
    if(this.waiters.size>=64)return reject(Error('等待网络的请求过多'));
    const finish=()=>{this.waiters.delete(wake);abort.removeEventListener('abort',cancel);};
    const wake=()=>{finish();resolve();},cancel=()=>{finish();reject(Error('等待网页网络恢复超时或已取消'));};
    this.waiters.add(wake);abort.addEventListener('abort',cancel,{once:true});if(abort.aborted)cancel();
   });
   if(!this.connection||!this.available)continue;
   const connection=this.connection,epoch=this.epoch;
   try{
    const stream=await connection.open(host,port,AbortSignal.any([abort,this.controller.signal]));
    if(this.closed||epoch!==this.epoch||abort.aborted){stream.destroy();continue;}
    this.streams.add(stream);stream.once('close',()=>this.streams.delete(stream));return stream;
   }catch(error){
    // A failed destination is not evidence that the Mac is offline. Only the
    // carrier's health/peer lifecycle may invalidate all connections.
    if(epoch===this.epoch){connection.check?.();throw error;}
   }
  }
  throw Error('网页连接已取消');}finally{clearTimeout(timer);}
 }
 close(){if(this.closed)return;this.closed=true;this.epoch++;clearTimeout(this.timer);this.controller?.abort();this.connection?.close();for(const stream of this.streams)stream.destroy();this.streams.clear();for(const wake of [...this.waiters])wake();}
}
