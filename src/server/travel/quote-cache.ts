// Owned by one host. Callers partition by archive, source configuration and civil date.
// Only concurrent requests share a pending load. A cancelled reader cannot cancel other readers.
export class QuoteCache<T> {
  private ready=new Map<string,{value:T;at:number}>();
  private running=new Map<string,{promise:Promise<T>;stop:AbortController;readers:number}>();
  constructor(private usable:(v:T)=>boolean,private ttl=120000,private limit=64){}
  // Read-only progress probes never start a load, prolong a TTL or
  // retain a cancelled reader. The returned value is isolated like load().
  peek(key:string):T|undefined{
    const item=this.ready.get(key);
    if(!item)return;
    const age=Date.now()-item.at;
    if(age<0||age>=this.ttl){this.ready.delete(key);return;}
    return structuredClone(item.value);
  }
  async load(key:string,signal:AbortSignal,refresh:boolean,fetch:(signal:AbortSignal)=>Promise<T>):Promise<T>{
    signal.throwIfAborted();
    const now=Date.now();
    for(const [id,entry] of this.ready)if(now<entry.at||now-entry.at>=this.ttl)this.ready.delete(id);
    const cached=this.ready.get(key);
    if(cached&&!refresh)return structuredClone(cached.value);
    this.ready.delete(key);
    let job=this.running.get(key);
    if(!job){
      const stop=new AbortController();
      const promise=Promise.resolve().then(()=>{stop.signal.throwIfAborted();return fetch(stop.signal);}).then(value=>{
        if(!stop.signal.aborted&&this.usable(value)){
          if(this.ready.size>=this.limit)this.ready.delete(this.ready.keys().next().value!);
          this.ready.set(key,{value,at:Date.now()});
        }
        return value;
      }).finally(()=>{if(this.running.get(key)?.stop===stop)this.running.delete(key);});
      job={stop,readers:0,promise};
      this.running.set(key,job);
    }
    job.readers++;
    let cancel!:()=>void;
    const cancelled=new Promise<never>((_,reject)=>{
      cancel=()=>reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
    });
    try{return structuredClone(await Promise.race([job.promise,cancelled]));}
    finally{
      signal.removeEventListener('abort',cancel);
      if(!--job.readers&&this.running.get(key)===job){
        this.running.delete(key);
        job.stop.abort();
      }
    }
  }
}
