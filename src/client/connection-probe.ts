import {CONNECTION_PROBE_PATH,connectionProbeResponseSchema} from '../shared/connection-probe';
import type {ConnectionDiagnostic} from '../shared/connection-diagnostic';
/** Failure-only evidence. This does not set health, retry business work or follow redirects. */
export function createConnectionProbe(options:{origin:string;check():void;fetch:typeof fetch;record(value:ConnectionDiagnostic):void}){
 let origin:URL|undefined;try{const value=new URL(options.origin);if(value.protocol==='https:')origin=value;}catch{}
 let last=-Infinity,disposed=false,pending:Promise<void>|undefined,active:AbortController|undefined;
 const run=(context:Partial<ConnectionDiagnostic>={}):Promise<void>=>{
  if(disposed||pending||performance.now()-last<60000||!origin)return pending??Promise.resolve();
  try{options.check();}catch{return Promise.resolve();}
  const started=performance.now();last=started;const controller=new AbortController();active=controller;
  const aborted=new Promise<never>((_resolve,reject)=>controller.signal.addEventListener('abort',()=>reject(new DOMException('Probe stopped','AbortError')),{once:true}));
  const timer=setTimeout(()=>controller.abort(),4000),nonce=crypto.randomUUID(),url=new URL(CONNECTION_PROBE_PATH,origin);url.searchParams.set('nonce',nonce);
  const work=(async()=>{
   let outcome:ConnectionDiagnostic['outcome']='failed',status:number|undefined;
   try{
    const response=await Promise.race([options.fetch(url.toString(),{method:'GET',credentials:'omit',cache:'no-store',redirect:'error',signal:controller.signal}),aborted]);status=response.status;
    if(response.ok){
     const reader=response.body?.getReader(),decoder=new TextDecoder();let text='',length=0;
     if(reader)try{for(;;){const next=await Promise.race([reader.read(),aborted]);if(next.done)break;length+=next.value.byteLength;if(length>2048)break;text+=decoder.decode(next.value,{stream:true});}}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
     let body:unknown;try{body=JSON.parse(text);}catch{}
     const parsed=connectionProbeResponseSchema.safeParse(body);outcome=length<=2048&&parsed.success&&parsed.data.nonce===nonce?'ok':'unsupported';
    }else{void response.body?.cancel().catch(()=>{});if(response.status===404)outcome='unsupported';}
   }catch{outcome=controller.signal.aborted?'timeout':'failed';}
   finally{clearTimeout(timer);if(active===controller)active=undefined;}
   if(disposed)return;try{options.check();}catch{return;}
   options.record({...context,event:'cloud-probe',transport:'https',outcome,elapsedMs:Math.min(86400000,Math.max(0,Math.round(performance.now()-started))),...(status?{status}:{})});
  })().catch(()=>{/* Diagnostics must never reject into business handlers. */});pending=work;void work.finally(()=>{if(pending===work)pending=undefined;});return work;
 };
 return {run,close(){disposed=true;active?.abort();}};
}
