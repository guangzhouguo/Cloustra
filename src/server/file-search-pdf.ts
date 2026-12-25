import {fork,type ChildProcess} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export interface PdfProbe {term:string;pattern:string;prime:boolean;focused?:boolean}
export interface PdfMatch {term:string;page:number;phrase:string;snippet:string}
export interface PdfScan {
  match?:PdfMatch;
  checkedThrough:number;
  totalPages:number;
  textCoverage?:'bounded_text'|'limited_text'|'no_text';
  referenceSection:boolean;
}
export interface PdfScanRequest {data:Buffer;specs:PdfProbe[];pageLimit:number;startPage:number}

interface Slot {child:ChildProcess;uses:number;idleTimer?:NodeJS.Timeout}
const idle=new Set<Slot>();
function workerSlot():Slot {
  for(const slot of idle){
    idle.delete(slot);clearTimeout(slot.idleTimer);
    if(slot.child.connected && !slot.child.killed){slot.child.ref();slot.child.channel?.ref();return slot;}
  }
  const source=import.meta.url.endsWith('.ts');
  const path=new URL('./file-search-pdf-worker.'+(source?'ts':'js'),import.meta.url);
  const child=fork(fileURLToPath(path),[],{
    execPath:process.execPath,
    // The supported Node runtime strips the worker's erasable TypeScript itself.
    // A development loader here would instrument PDF.js and its large worker at cold start.
    execArgv:['--max-old-space-size=256','--max-semi-space-size=8'],
    env:{ELECTRON_RUN_AS_NODE:'1',PATH:process.env.PATH,...(process.platform==='win32' && {
      SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:process.env.TEMP,TMP:process.env.TMP,
    })},
    stdio:['ignore','ignore','ignore','ipc'],serialization:'advanced',
  });
  const slot:Slot={child,uses:0};
  child.on('error',()=>{idle.delete(slot);});
  child.once('exit',()=>{idle.delete(slot);clearTimeout(slot.idleTimer);});
  return slot;
}
function release(slot:Slot,reusable:boolean){
  if(!reusable || !slot.child.connected || slot.child.killed || ++slot.uses>=16){slot.child.kill('SIGKILL');return;}
  // Share the initialized local parser only across nearby scans, after the
  // worker has destroyed the previous document and its rendering resources.
  idle.add(slot);
  slot.idleTimer=setTimeout(()=>{idle.delete(slot);slot.child.kill('SIGKILL');},1800).unref();
  slot.child.unref();slot.child.channel?.unref();
}

// One parser at a time keeps competing cold imports and rendering from consuming a
// protected candidate's deadline. Waiters acquire the reusable process in arrival order.
let occupied=false;
const waiters=new Set<()=>void>();
async function takeTurn(signal:AbortSignal) {
  signal.throwIfAborted();
  if (!occupied) {occupied=true;return;}
  await new Promise<void>((resolve,reject)=>{
    const ready=()=>{waiters.delete(ready);signal.removeEventListener('abort',abort);resolve();};
    const abort=()=>{waiters.delete(ready);reject(signal.reason);};
    waiters.add(ready);
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted) abort();
  });
}

/** Only the verified bytes reach the short-lived parser; no local path or user environment is needed. */
export async function scanPortablePdf(request:PdfScanRequest,signal:AbortSignal):Promise<PdfScan|undefined> {
  signal.throwIfAborted();
  if(!request.specs.length || request.specs.length>12 || request.data.length>8*1024*1024 ||
      !Number.isSafeInteger(request.startPage) || request.startPage<1 || !Number.isSafeInteger(request.pageLimit) ||
      request.pageLimit<1 || request.pageLimit>8) return;
  const stop=AbortSignal.any([signal,AbortSignal.timeout(request.pageLimit>2?3500:2400)]);
  try {
    await takeTurn(stop);
    try {stop.throwIfAborted();return await inspect(request,stop);}
    finally {
      const next=waiters.values().next().value;
      if(next) next();
      else occupied=false;
    }
  } catch(error) {
    signal.throwIfAborted();
    if (!stop.aborted) throw error;
  }
}

function inspect(request:PdfScanRequest,signal:AbortSignal):Promise<PdfScan|undefined> {
  return new Promise((resolve,reject)=>{
    const slot=workerSlot(),{child}=slot;
    let settled=false;
    const finish=(result?:PdfScan,reusable=false)=>{
      if(settled) return;
      settled=true;
      signal.removeEventListener('abort',abort);
      child.removeListener('exit',closed);child.removeListener('error',closed);child.removeListener('message',receipt);
      release(slot,reusable && !signal.aborted);
      if(signal.aborted) reject(signal.reason);else resolve(result);
    };
    const abort=()=>finish();
    const closed=()=>finish();
    const receipt=(value:unknown)=>{
      if(value===null) return finish(undefined,true);
      const result=value as PdfScan|undefined;
      const last=Math.min(request.startPage-1+request.pageLimit,result?.totalPages??0);
      if(!result || !Number.isSafeInteger(result.totalPages) || !Number.isInteger(result.checkedThrough) ||
          result.checkedThrough<request.startPage || result.checkedThrough>last ||
          !result.match && result.checkedThrough!==last && !result.referenceSection ||
          request.specs.some(s=>s.focused) && !['bounded_text','limited_text','no_text'].includes(result.textCoverage??'')) return finish();
      const hit=result.match;
      if(hit && (!request.specs.some(s=>s.term===hit.term) || !Number.isInteger(hit.page) || hit.page<request.startPage ||
          hit.page>result.checkedThrough || typeof hit.snippet!=='string' || hit.snippet.length>240 ||
          typeof hit.phrase!=='string' || !hit.phrase || !hit.snippet.includes(hit.phrase))) return finish();
      finish(result,true);
    };
    signal.addEventListener('abort',abort,{once:true});
    child.once('error',closed);child.once('exit',closed);child.once('message',receipt);
    if(signal.aborted) abort();
    else child.send(request,error=>{if(error) finish();});
  });
}
