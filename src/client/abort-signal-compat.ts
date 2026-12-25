// Load before either web entry evaluates the application. Keep native methods
// where available, including on engines that implement only part of the API.
function define(target:object,key:string,value:unknown){
  Object.defineProperty(target,key,{value,writable:true,configurable:true});
}

if(typeof AbortSignal!=='undefined'&&typeof AbortController!=='undefined'){
  const prototype=AbortSignal.prototype;
  if(!('reason' in prototype)){
    const reasons=new WeakMap<AbortSignal,unknown>();
    const abort=AbortController.prototype.abort;
    const defaultReason=()=>new DOMException('The operation was aborted.','AbortError');
    Object.defineProperty(prototype,'reason',{configurable:true,get(this:AbortSignal){
      if(!this.aborted)return undefined;
      if(!reasons.has(this))reasons.set(this,defaultReason());
      return reasons.get(this);
    }});
    define(AbortController.prototype,'abort',function(this:AbortController,reason?:unknown){
      if(!this.signal.aborted)reasons.set(this.signal,reason===undefined?defaultReason():reason);
      abort.call(this,reason);
    });
  }

  if(typeof prototype.throwIfAborted!=='function'){
    define(prototype,'throwIfAborted',function(this:AbortSignal){
      if(this.aborted)throw this.reason;
    });
  }

  if(typeof AbortSignal.timeout!=='function'){
    define(AbortSignal,'timeout',(milliseconds:number)=>{
      if(!Number.isSafeInteger(milliseconds)||milliseconds<0)throw new RangeError('Invalid abort timeout');
      const controller=new AbortController();
      // Browser timers accept signed 32-bit delays. Split larger deadlines so
      // they cannot wrap around and abort an otherwise healthy request early.
      const schedule=(remaining:number)=>{
        const delay=Math.min(remaining,0x7fffffff);
        setTimeout(()=>{
          if(remaining>delay)schedule(remaining-delay);
          else controller.abort(new DOMException('The operation timed out.','TimeoutError'));
        },delay);
      };
      schedule(milliseconds);
      return controller.signal;
    });
  }

  if(typeof AbortSignal.any!=='function'){
    define(AbortSignal,'any',(inputs:Iterable<AbortSignal>)=>{
      const signals=new Set(inputs),controller=new AbortController();
      const finish=(source:AbortSignal)=>{
        for(const signal of signals)signal.removeEventListener('abort',onAbort);
        signals.clear();
        controller.abort(source.reason);
      };
      const onAbort=(event:Event)=>{
        const source=event.currentTarget as AbortSignal;
        if(source.aborted)finish(source);
      };
      for(const signal of signals){
        if(signal.aborted){finish(signal);break;}
        signal.addEventListener('abort',onAbort);
      }
      return controller.signal;
    });
  }
}
