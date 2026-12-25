import type {NativeJob,NativeExchange} from '../../shared/human-browser';
export type HumanPost=(path:string,body:unknown,signal?:AbortSignal)=>Promise<any>;
export interface NativeBridge {
 onWake?(listener:()=>void):()=>void;
 version:number;begin():Promise<string>;end(lease:string):Promise<unknown>;state():Promise<{clientId:string;label:string;lostTasks?:string[]}>;
 execute(job:NativeJob,lease:string):Promise<NonNullable<NativeExchange['result']>>;
 ack(id:string):Promise<unknown>;
}
export function nativeBridge(){return (window as unknown as {cloustraTaskBrowser?:NativeBridge}).cloustraTaskBrowser;}
/** A lost HTTP reply resends the same receipt. Only the native executor owns the page. */
export function connectNativeBrowser(bridge:NativeBridge,post:HumanPost,onState:(message:string)=>void,interval=400,
 push?:{available:()=>boolean;subscribe:(wake:()=>void)=>()=>void}){
 let polling=false,dirty=false;
 // A push can race a pending fetch. Coalesce wakeups, never overlap exchanges.
 const wake=()=>{
  if(stopped)return;
  if(polling){dirty=true;return;}
  clearTimeout(timer);timer=setTimeout(loop,0);
 };
 let lease:string|undefined;let executing=false;let stopped=false,result:NativeExchange['result'],timer:ReturnType<typeof setTimeout>|undefined;
 const abort=new AbortController();
 const loop=async()=>{
  if(stopped||polling)return;
  polling=true;let delay=0;
  try{
   if(!lease){lease=await bridge.begin();if(stopped){await bridge.end(lease);return;}}
   const state=await bridge.state();if(stopped)return;
   const reply=await post('/api/browser/human/client',{clientId:state.clientId,label:state.label,...(state.lostTasks?.length?{lostTasks:state.lostTasks}:{}),...(result?{result}:{})},abort.signal);if(stopped)return;
   if(result&&reply.ack===result.id){await bridge.ack(result.id);if(stopped)return;result=undefined;}
   onState('已连接到原生任务标签');
   if(reply.job&&!executing&&!result){executing=true;void bridge.execute(reply.job,lease).then(value=>{if(!stopped)result=value;}).catch(()=>{result={id:reply.job.id,ok:false,error:'原生标签操作结果未确认；请核对原页面。'};}).finally(()=>{executing=false;wake();});}
  }catch(error){if(!stopped)onState(error instanceof Error?error.message:'客户端暂未连接，原标签保留。');if([401,403].includes((error as {status?:number})?.status??0)){stop();}delay=Math.max(interval,1000);}
  finally{
   polling=false;
   if(!stopped){
    // Keep the broker's ten-second lease alive, even during slow navigations.
    const heartbeat=push?.available()&&bridge.onWake?3000:interval;
    timer=setTimeout(loop,delay||(dirty?0:heartbeat));
   }
   dirty=false;
  }
 };
 const unlisten=push?.subscribe(wake),unhook=bridge.onWake?.(wake);
 function stop(){
  if(stopped)return;
  stopped=true;unlisten?.();unhook?.();abort.abort();clearTimeout(timer);
  if(lease)void bridge.end(lease).catch(()=>{});
 }
 void loop();return stop;
}
