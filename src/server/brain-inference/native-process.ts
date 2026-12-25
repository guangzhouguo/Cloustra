import {authenticatedInferenceBodyBytes as inferenceBodyBytes,inferenceEnvelopeOverheadBytes,inferenceTooLarge} from '../../shared/inference-request-body.js';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {basename,isAbsolute} from 'node:path';
import {z} from 'zod';

const execute=promisify(execFile);
const inputSchema=z.discriminatedUnion('operation',[
 z.object({operation:z.literal('status')}).strict(),
 z.object({operation:z.literal('models'),expectedIdentity:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
 z.object({operation:z.literal('responses'),expectedIdentity:z.string().regex(/^[a-f0-9]{64}$/),body:z.record(z.string(),z.unknown())}).strict(),
]);
const headerSchema=z.object({protocol:z.literal(1),status:z.number().int().refine(value=>value===200||(value>=400&&value<=599)),contentType:z.enum(['application/json','text/event-stream'])}).strict();
const failure=(code:'native_unavailable'|'native_protocol_error')=>Object.assign(new Error(code==='native_unavailable'?'主机原生推理连接中断；未重新提交请求。':'主机原生推理协议不兼容。'),{code,status:503});

/** Private stdio transport only. There is no task/command/tool dispatcher on this side.
 * The native helper owns authentication. Neither auth files nor native diagnostics
 * are read/returned here; a failed or uncertain submission is never replayed. */
export class NativeInferenceProcess {
 private qualification?:{config:string};
 private snapshot?:unknown;
 private inspecting?:Promise<Response>;
 private generation=0;
 private lifetime=new AbortController();
 /** Login/config changes end the supply connection; ordinary model calls do not. */
 invalidate(){this.generation++;this.lifetime.abort(failure('native_unavailable'));this.lifetime=new AbortController();this.qualification=undefined;this.snapshot=undefined;this.inspecting=undefined;}
 private responseChildren=new WeakMap<AbortSignal,Promise<void>>();
 /** Called after the request worker has unwound. An aborted signal cannot
  * launch another responses helper; unrelated inventory helpers do not matter. */
 async responseStopped(signal:AbortSignal){
  if(!signal.aborted)return false;
  await this.responseChildren.get(signal);
  return true;
 }
 constructor(private options:{executable:string;args?:string[];headerTimeoutMs?:number;cacheAllowed?:()=>boolean;proxy?:()=>string|undefined}){
  if(!isAbsolute(options.executable))throw new Error('原生推理组件必须使用主机配置的绝对路径。');
 }
 /** All released Mac builds use this helper name. Match across install paths:
  * an upgraded backend can outlive or lose its handle to an older child. */
 async helpersStopped():Promise<boolean>{
  const helper='cloustra-native-inference';
  if(process.platform!=='darwin'||basename(this.options.executable)!==helper)return false;
  try{
   const {stdout,stderr}=await execute('/bin/ps',['-axww','-o','comm='],{timeout:3000,maxBuffer:1024*1024});
   const names=stdout.split('\n').map(line=>line.trim());
   // Darwin can fall back to a short process name. An ambiguous match also holds the slot.
   return !stderr.trim()&&names.includes('/bin/ps')&&names.includes('/sbin/launchd')&&
    !names.some(name=>basename(name).includes(helper.slice(0,15)));
  }catch{return false;}
 }
 async request(input:{operation:'status'|'models'|'responses';expectedIdentity?:string;body?:unknown},signal:AbortSignal):Promise<Response>{
  signal.throwIfAborted();
  const parsed=inputSchema.parse(input);
  if(parsed.operation==='status'){
   if(this.snapshot!==undefined&&(this.options.cacheAllowed?.()??true))return Response.json(this.snapshot);
   const generation=this.generation;
   let inspecting=this.inspecting;
   if(!inspecting){
    inspecting=this.invoke(parsed,AbortSignal.timeout(this.options.headerTimeoutMs??60000)).then(async response=>{
     // Only successful JSON status replies are cached. Keep private qualified
     // configuration inside this transport, never in HTTP/RPC status responses.
     if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return response;
     const value=await response.json() as Record<string,unknown>;
     const result=z.object({config:z.string().max(1024*1024)}).strict().safeParse(value.qualification);
     const {qualification:_,...snapshot}=value;
     if(!result.success){if('qualification' in value)throw failure('native_protocol_error');return Response.json(snapshot);}
     if(generation!==this.generation)throw failure('native_unavailable');
     if(this.options.cacheAllowed?.()??true){this.qualification=result.data;this.snapshot=snapshot;}
     return Response.json(snapshot);
    }).finally(()=>{if(this.inspecting===inspecting)this.inspecting=undefined;});
    this.inspecting=inspecting;
   }
   let abort:()=>void=()=>{};
   try{
    const response=await Promise.race([inspecting,new Promise<never>((_resolve,reject)=>{
     abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    })]);
    return response.clone();
   }finally{signal.removeEventListener('abort',abort);}
  }
  if(this.qualification&&(this.snapshot as {identity?:unknown})?.identity!==parsed.expectedIdentity)throw failure('native_unavailable');
  return this.invoke({...parsed,...(this.qualification?{qualification:this.qualification}:{})},signal);
 }
 private async invoke(parsed:Record<string,unknown>,signal:AbortSignal):Promise<Response>{
  const callerSignal=signal;
  signal=AbortSignal.any([signal,this.lifetime.signal]);
  signal.throwIfAborted();
  const serialized=JSON.stringify(parsed);
  const size=Buffer.byteLength(serialized);
  // Private configuration is additional to the unchanged public body budget.
  if(size>inferenceBodyBytes+inferenceEnvelopeOverheadBytes+(parsed.qualification?6*1024*1024:0)||size>inferenceBodyBytes&&parsed.operation==='responses'&&Buffer.byteLength(JSON.stringify(parsed.body))>inferenceBodyBytes)throw inferenceTooLarge();
  // Saved subscription auth is resolved by the native component, never by an API-key fallback.
  const env={...process.env};
  const proxy=this.options.proxy?.();
  if(proxy)for(const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'])env[key]=proxy;
  for(const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','OPENAI_FEDERATION_RULE_ID','OPENAI_IDENTITY_TOKEN_FILE','OPENAI_WORKLOAD_IDENTITY_CONTEXT'])delete env[key];
  const child=spawn(this.options.executable,this.options.args??[],{env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  if(parsed.operation==='responses'){
   const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
   this.responseChildren.set(callerSignal,Promise.all([this.responseChildren.get(callerSignal),closed]).then(()=>{}));
  }
  child.stderr.resume();
  return new Promise<Response>((resolve,reject)=>{
   let prefix=Buffer.alloc(0),opened=false,finished=false,controller:ReadableStreamDefaultController<Uint8Array>|undefined;
   let force:ReturnType<typeof setTimeout>|undefined;
   const terminate=()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');force??=setTimeout(()=>child.kill('SIGKILL'),2000);force.unref();}};
   const cleanup=()=>{clearTimeout(timeout);signal.removeEventListener('abort',abort);};
   const fail=(error:unknown)=>{if(finished)return;finished=true;cleanup();if(opened)controller?.error(error);else reject(error);terminate();};
   const abort=()=>fail(signal.reason??new DOMException('主机推理已取消。','AbortError'));
   // Inference owns a five-minute first-event deadline. Give it startup/error
   // delivery room instead of killing it at the inventory's one-minute limit.
   const timeout=setTimeout(()=>fail(failure('native_unavailable')),this.options.headerTimeoutMs??(parsed.operation==='responses'?330_000:60_000));timeout.unref();
   signal.addEventListener('abort',abort,{once:true});
   if(signal.aborted){abort();return;}
   const push=(bytes:Buffer)=>{if(finished||!bytes.length)return;controller!.enqueue(bytes);if((controller!.desiredSize??0)<=0)child.stdout.pause();};
   child.stdout.on('data',(chunk:Buffer)=>{
    if(finished)return;
    if(opened){push(chunk);return;}
    prefix=Buffer.concat([prefix,chunk]);const boundary=prefix.indexOf(10);
    if(boundary<0){if(prefix.length>65536)fail(failure('native_protocol_error'));return;}
    if(boundary>65536){fail(failure('native_protocol_error'));return;}
    try{
     const header=headerSchema.parse(JSON.parse(prefix.subarray(0,boundary).toString('utf8')));
     const body=new ReadableStream<Uint8Array>({
      start(value){controller=value;},
      pull(){if(!finished)child.stdout.resume();},
      cancel(){if(finished)return;finished=true;cleanup();terminate();},
     });
     opened=true;clearTimeout(timeout);
     resolve(new Response(body,{status:header.status,headers:{'Content-Type':header.contentType,'Cache-Control':'no-store'}}));
     push(prefix.subarray(boundary+1));prefix=Buffer.alloc(0);
    }catch{fail(failure('native_protocol_error'));}
   });
   child.stdin.on('error',()=>fail(failure('native_unavailable')));
   child.stdout.on('error',()=>fail(failure('native_unavailable')));
   child.on('error',()=>fail(failure('native_unavailable')));
   child.on('close',code=>{
    if(force)clearTimeout(force);
    if(finished)return;
    if(code!==0||!opened){fail(failure('native_unavailable'));return;}
    finished=true;cleanup();controller!.close();
   });
   child.stdin.end(serialized);
  });
 }
}
