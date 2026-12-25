/** Official Harness execution middleware. Tool implementations and approvals
 * stay in the original body; this only rechecks its admitted source. */
export const inject=['tools'];
export function apply(ctx:{on:(event:string,handler:(execution:{signal:AbortSignal},next:()=>Promise<unknown>)=>Promise<unknown>)=>unknown},config:{baseUrl:string}){
 const url=new URL(config.baseUrl);
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.pathname!=='/v1'||url.search||url.hash)throw Error('Invalid local inference bridge');
 ctx.on('tools/execute',async(execution,next)=>{
  const capability=process.env.MAC_BUTLER_BRAIN_CAPABILITY;
  if(!capability)throw Error('本轮主机调用能力已失效，未执行工具。');
  const response=await fetch(url.href+'/authorize',{method:'POST',redirect:'error',signal:AbortSignal.any([execution.signal,AbortSignal.timeout(15000)]),headers:{Authorization:'Bearer '+capability}});
  await response.body?.cancel();
  if(response.status!==204)throw Error('设备或本轮任务授权已失效，未执行工具。');
  execution.signal.throwIfAborted();return next();
 });
}
