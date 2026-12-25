interface Flight<T>{promise:Promise<T>;controller:AbortController;readers:number;done:boolean;revision:number|undefined;limit:number}

function wait<T>(flight:Flight<T>,signal?:AbortSignal):Promise<T>{
 signal?.throwIfAborted();flight.readers++;
 return new Promise<T>((resolve,reject)=>{
  let settled=false;
  const finish=(error:unknown,value?:T)=>{
   if(settled)return;settled=true;signal?.removeEventListener('abort',abort);
   if(--flight.readers===0&&!flight.done)flight.controller.abort();
   if(error)reject(error);else resolve(value!);
  };
  const abort=()=>finish(signal?.reason??new DOMException('Read cancelled','AbortError'));
  signal?.addEventListener('abort',abort,{once:true});
  flight.promise.then(value=>finish(undefined,value),error=>finish(error));
 });
}

/** One physical read per session. A newer revision waits its turn; callers own
 * their cancellation, and only the last departing reader cancels shared work. */
export function shareSessionReads<A extends string,T>(load:(app:A,id:string,limit:number,signal:AbortSignal)=>Promise<T>,revision?:(id:string)=>number,onQueue?:(elapsedMs:number,cancelled:boolean)=>void){
 const flights=new Map<string,Flight<T>>();
 const read=async(app:A,id:string,limit=150,signal?:AbortSignal):Promise<T>=>{
  signal?.throwIfAborted();const key=JSON.stringify([app,id]),version=revision?.(id),previous=flights.get(key);
  if(previous){
   if(previous.revision===version&&previous.limit===limit&&!previous.controller.signal.aborted)return structuredClone(await wait(previous,signal));
   // Keep a newer observation out of the worker until the old read exits.
   const started=performance.now();
   try{await wait(previous,signal);}catch{signal?.throwIfAborted();}
   finally{onQueue?.(performance.now()-started,!!signal?.aborted);}
   return read(app,id,limit,signal);
  }
  const controller=new AbortController();
  const flight:Flight<T>={promise:undefined!,controller,readers:0,done:false,revision:version,limit};
  flight.promise=Promise.resolve().then(()=>{controller.signal.throwIfAborted();return load(app,id,limit,controller.signal);}).finally(()=>{
   flight.done=true;if(flights.get(key)===flight)flights.delete(key);
  });
  flights.set(key,flight);return wait(flight,signal);
 };
 return read;
}
