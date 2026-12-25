// Only these local, typed failures describe a specific correction. Never
// infer the cause by searching a provider's response body or error text.
export class ProviderQueryError extends Error{
  constructor(readonly issue:'station'|'date'|'busy',message:string){super(message);}
}

// A search deadline belongs to all providers. Settle the outstanding sources
// individually even if their adapters take longer to release a browser or
// socket. The same signal still stops the underlying work. Cancellation by
// the caller invalidates the entire result, including completed sources.
export async function providerResults<T>(sources:(()=>Promise<T>)[],signal:AbortSignal){
  signal.throwIfAborted();
  if(!sources.length)return [];
  let abort!:()=>void;
  const stopped=new Promise<never>((_,reject)=>{
    abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
  });
  try{
    const start=async(load:()=>Promise<T>)=>{
      signal.throwIfAborted();
      return load();
    };
    const results=await Promise.allSettled(sources.map(load=>Promise.race([start(load),stopped])));
    if(signal.aborted&&signal.reason?.name!=='TimeoutError')signal.throwIfAborted();
    return results;
  }finally{signal.removeEventListener('abort',abort);}
}
