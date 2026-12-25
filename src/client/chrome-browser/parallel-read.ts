/** Keep bulk reads bounded so input and acknowledgements can still make progress. */
export async function readChromeBlocks<T>(start:number,end:number,read:(index:number)=>Promise<T>,check:()=>void):Promise<T[]>{
 const values:T[]=[];
 for(let index=start;index<end;index+=4){
  check();const batch=await Promise.all(Array.from({length:Math.min(4,end-index)},(_,offset)=>read(index+offset)));
  check();values.push(...batch);
 }
 return values;
}
/** One shared budget for all images/fonts of a local view, including their first blocks. */
export function createChromeResourceReader(){
 const pending=new Set<Promise<unknown>>();
 return async function read<T>(work:()=>Promise<T>,signal:AbortSignal):Promise<T>{
  while(pending.size>=4){
   signal.throwIfAborted();
   await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clean();reject(signal.reason);},clean=()=>signal.removeEventListener('abort',abort);
    signal.addEventListener('abort',abort,{once:true});
    void Promise.race(pending).then(()=>{clean();resolve();},()=>{clean();resolve();});
    if(signal.aborted)abort();
   });
  }
  signal.throwIfAborted();const result=Promise.resolve().then(work);pending.add(result);
  try{return await result;}finally{pending.delete(result);}
 };
}
