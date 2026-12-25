import {homedir} from 'node:os';
import {join} from 'node:path';
import {prepareCodexServerHome} from './runtime.js';
import {observeWindowsCodexAuth} from './windows-auth-reference.js';
import {humanBrowserUpstream} from '../browser/upstream.js';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
export class CodexServerBusyError extends Error { readonly status=409; }
export interface RpcEvent {id?:string|number;method:string;params:Record<string,unknown>}
export interface ServerRpc {
 request<T=unknown>(method:string,params?:Record<string,unknown>):Promise<T>;
 onEvent(listener:(event:RpcEvent)=>void):()=>void;
 respond(id:string|number,result:unknown):void;
 reject(id:string|number,message:string):void;
 close():void;
}
/** Owns exactly one lazy stdio child. Never attaches to or terminates the desktop bridge. */
export class CodexServerConnection implements ServerRpc {
 private child:ChildProcessWithoutNullStreams|null=null;
 private stopAuthWatch:(()=>void)|null=null;
 private ready:Promise<void>|null=null;
 private closed=false;
 private recycling:Promise<void>|null=null;
 private retiringChild:ChildProcessWithoutNullStreams|null=null;
 private nextId=0;
 private activeRequests=0;
 private listeners=new Set<(event:RpcEvent)=>void>();
 private pending=new Map<number,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 constructor(private options:{executable:()=>string|null;args?:string[];timeoutMs?:number;maxFrameBytes?:number;env?:NodeJS.ProcessEnv;home?:string;systemProxy?:()=>string|undefined}){}
 onEvent(listener:(event:RpcEvent)=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
 private emit(event:RpcEvent){for(const fn of this.listeners)fn(event);}
 private async start(){
  if(this.recycling)await this.recycling;
  if(this.closed)throw Error('Codex Server 已关闭。');
  if(this.ready)return this.ready;
  const executable=this.options.executable();if(!executable)throw Error('主机尚未找到 Codex CLI，请在主机安装并登录 Codex。');
  const env={...(this.options.env??process.env)};
  const authHome=env.CODEX_HOME??join(homedir(),'.codex');
  if(this.options.home)env.CODEX_HOME=prepareCodexServerHome(this.options.home,authHome);
  if(!['HTTPS_PROXY','https_proxy','HTTP_PROXY','http_proxy','ALL_PROXY','all_proxy'].some(key=>env[key])){const proxy=(this.options.systemProxy??(()=>humanBrowserUpstream({env})))();if(proxy){env.HTTPS_PROXY=proxy;env.https_proxy=proxy;env.HTTP_PROXY=proxy;env.http_proxy=proxy;}}
  const child=spawn(executable,this.options.args??['app-server','--listen','stdio://'],{windowsHide:true,stdio:['pipe','pipe','pipe'],env});
  this.child=child;
  // Native image events and thread/read include base64 even with savedPath.
  // Bound the stream before readline accumulates a whole frame, including a
  // malformed stream with no newline. Never silently drop a pending response.
  const maxFrameBytes=this.options.maxFrameBytes??128*1024*1024;let frameBytes=0;
  child.stdout.on('data',(chunk:Buffer)=>{
   for(let start=0;start<chunk.length;){
    const end=chunk.indexOf(10,start);frameBytes+=(end<0?chunk.length:end)-start;
    if(frameBytes>maxFrameBytes){fail(Error('Codex Server 原生消息超过读取上限，连接已停止；请核对任务状态，消息不会自动重发。'));child.kill();return;}
    if(end<0)break;frameBytes=0;start=end+1;
   }
  });
  const lines=createInterface({input:child.stdout});
  child.stderr.resume(); // Do not expose CLI stderr or authentication data to the browser.
  const fail=(error?:Error)=>{
   if(this.child!==child)return;
   this.stopAuthWatch?.();this.stopAuthWatch=null;
   this.child=null;this.ready=null;lines.close();
   const reason=error?.message??'Codex Server 连接已退出；未自动重发请求。';
   for(const task of this.pending.values()){clearTimeout(task.timer);task.reject(Error(reason));}this.pending.clear();
   this.emit({method:'$disconnected',params:{message:reason}});
  };
  child.once('error',()=>fail());child.once('exit',()=>fail());child.stdin.on('error',()=>fail());
  lines.on('line',line=>{
   if(this.child!==child)return;
   let packet;try{packet=JSON.parse(line);}catch{return;}
   if(packet.method&&typeof packet.method==='string'){
    this.emit({...(typeof packet.id==='number'||typeof packet.id==='string'?{id:packet.id}:{}),method:packet.method,params:packet.params??{}});return;
   }
   const task=this.pending.get(packet.id);if(!task)return;clearTimeout(task.timer);this.pending.delete(packet.id);
   if(packet.error)task.reject(Object.assign(Error(typeof packet.error.message==='string'?packet.error.message.slice(0,1500):'Codex 请求失败。'),{rpcRejected:true}));else task.resolve(packet.result);
  });
  if(process.platform==='win32'&&this.options.home){
   try{this.stopAuthWatch=observeWindowsCodexAuth(authHome,env.CODEX_HOME!,()=>{child.kill();fail(Error('主机 Codex 登录已改变，请重新连接；消息不会自动重发。'));});}
   catch(error){child.kill();fail(error as Error);throw error;}
  }
  this.ready=(async()=>{
   await this.call('initialize',{clientInfo:{name:'cloustra_codex_server',version:'0.1.0'},capabilities:{experimentalApi:true,requiredHumanApproval:true,requestAttestation:false}});
   this.write({method:'initialized'});
  })().catch(error=>{if(this.child===child){child.kill();fail();}throw error;});
  return this.ready;
 }
 private write(packet:unknown){if(!this.child||this.child.stdin.destroyed)throw Error('Codex Server 连接不可用。');this.child.stdin.write(JSON.stringify(packet)+'\n');}
 private call<T>(method:string,params:Record<string,unknown>):Promise<T>{
  return new Promise((resolve,reject)=>{
   const id=++this.nextId;
   const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Codex Server 请求超时，正在自动恢复原任务连接。'));},this.options.timeoutMs??30000);
   this.pending.set(id,{resolve:resolve as (value:unknown)=>void,reject,timer});
   try{this.write({id,method,params});}catch(e){clearTimeout(timer);this.pending.delete(id);reject(e);}
  });
 }
 async request<T=unknown>(method:string,params:Record<string,unknown>={}):Promise<T>{
  // Include startup and the microtask before the request ID reaches stdin.
  this.activeRequests++;
  try{await this.start();return await this.call<T>(method,params);}
  finally{this.activeRequests--;}
 }
 respond(id:string|number,result:unknown){this.write({id,result});}
 reject(id:string|number,message:string){this.write({id,error:{code:-32601,message}});}
 /** Only an idle, app-owned process may be recycled by a source transition.
  * Wait for exit before another process can resume the same native thread. */
 reset():Promise<void>{
  if(this.recycling)return this.recycling;
  if(this.activeRequests)return Promise.reject(new CodexServerBusyError('Codex Server 正在处理请求，请稍候。'));
  const child=this.child;this.ready=null;if(!child)return Promise.resolve();this.retiringChild=child;
  this.recycling=new Promise<void>((resolve,reject)=>{
   const timeout=setTimeout(()=>{child.kill('SIGKILL');reject(Error('未确认原 Codex 进程退出；原线程没有重开。'));},5000);timeout.unref();
   child.once('close',()=>{clearTimeout(timeout);if(this.child===child)this.child=null;this.retiringChild=null;this.recycling=null;resolve();});child.kill('SIGTERM');
  });return this.recycling;
 }
 close(){if(this.closed)return;this.closed=true;const child=this.child;child?.kill();if(this.retiringChild!==child)this.retiringChild?.kill();this.stopAuthWatch?.();this.stopAuthWatch=null;this.child=null;this.ready=null;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('Codex Server 已关闭。'));}this.pending.clear();this.listeners.clear();}
}
