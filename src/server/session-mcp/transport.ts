import {createHash} from 'node:crypto';
import {startWindowsSessionBridge,callWindowsSessionBridge} from './windows-transport.js';
import {chmod,lstat,mkdir,unlink} from 'node:fs/promises';
import {connect,createServer,type Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {z} from 'zod';
import {SessionToolError} from './service.js';
import {MAX_FRAME_BYTES,readLines} from './frames.js';
import {acquireInstanceLock} from '../instance.js';
import {OWNER_SESSION_SEND_WAIT_MS,ownerSessionToolNeedsPreparation} from '../../shared/owner-sessions.js';

const requestSchema=z.object({name:z.string().min(1).max(100),args:z.unknown()}).strict();
const unavailable=()=>new SessionToolError('主机服务未运行或尚未启用 Session 工具，请核对连接的主机版本。');
const safeError=(error:unknown)=>error instanceof SessionToolError?error.message:'主机会话操作未完成；保存讨论时请沿用同一请求编号重试。';
export function sessionBridgePath(dataDir:string):string{
 if(process.platform==='win32'||!process.getuid)throw new SessionToolError('当前系统尚不支持本地 Session 工具连接。');
 if(!isAbsolute(dataDir))throw new SessionToolError('主机数据目录必须是绝对路径。');
 return join(tmpdir(),`butler-mcp-${process.getuid()}`,createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0,20)+'.sock');
}
async function privatePath(path:string,kind:'socket'|'directory'|'file'){
 const info=await lstat(path);
 if(info.isSymbolicLink()||!(kind==='socket'?info.isSocket():kind==='directory'?info.isDirectory():info.isFile()))throw new SessionToolError('Session 工具连接路径无效。');
 if(info.uid!==process.getuid!()||(info.mode&0o077)!==0)throw new SessionToolError('Session 工具连接路径权限无效。');
 return info;
}
function activeSocket(path:string):Promise<boolean>{
 return new Promise((resolve,reject)=>{
  const socket=connect(path);socket.setTimeout(1000,()=>{socket.destroy();reject(new SessionToolError('已有连接状态尚未确认。'));});
  socket.once('connect',()=>{socket.destroy();resolve(true);});
  socket.once('error',(error:NodeJS.ErrnoException)=>{socket.destroy();if(error.code==='ECONNREFUSED'||error.code==='ENOENT')resolve(false);else reject(new SessionToolError('已有连接状态尚未确认。'));});
 });
}
export async function startSessionBridge(dataDir:string,call:(name:string,args:unknown)=>Promise<unknown>):Promise<{close():Promise<void>}>{
 if(process.platform==='win32')return startWindowsSessionBridge(dataDir,call);
 const path=sessionBridgePath(dataDir),folder=dirname(path);
 await mkdir(folder,{recursive:true,mode:0o700});await privatePath(folder,'directory');
 // Hold an OS-backed exclusive lock across stale recovery, listen and close.
 // Its file persists; process death releases the lock without lock-file races.
 const ownership=path+'.owner';await mkdir(ownership,{recursive:true,mode:0o700});await privatePath(ownership,'directory');
 try{await privatePath(join(ownership,'instance.sqlite'),'file');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 let release:()=>void;
 try{release=acquireInstanceLock(ownership);}catch{throw new SessionToolError('此主机的 Session 工具服务已在运行或正在关闭。');}
 try{
 try{
  const old=await privatePath(path,'socket');
  if(await activeSocket(path))throw new SessionToolError('此主机的 Session 工具服务已在运行。');
  const current=await privatePath(path,'socket');if(current.ino!==old.ino||current.dev!==old.dev)throw new SessionToolError('Session 工具连接路径已变化。');
  await unlink(path);
 }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 let closing=false,closed:Promise<void>|undefined;
 const sockets=new Set<Socket>(),working=new Set<Promise<void>>(),busy=new Set<Socket>();
 const server=createServer(socket=>{
  sockets.add(socket);socket.once('close',()=>{sockets.delete(socket);busy.delete(socket);});socket.on('error',()=>{});
  const reply=(value:unknown)=>{if(socket.destroyed)return;const bytes=JSON.stringify(value);socket.end(Buffer.byteLength(bytes)>MAX_FRAME_BYTES?JSON.stringify({error:'返回内容过大，请减小读取范围。'})+'\n':bytes+'\n');};
  if(closing||sockets.size>16){reply({error:'主机正在关闭或繁忙，请稍后重试。'});return;}
  socket.setTimeout(30000,()=>socket.destroy());
  readLines(socket,line=>{
   let input:z.infer<typeof requestSchema>;try{input=requestSchema.parse(JSON.parse(line));}catch{reply({error:'消息格式无效。'});return false;}
   if(closing){reply({error:'主机正在关闭，请稍后重试。'});return false;}
   busy.add(socket);
   if(ownerSessionToolNeedsPreparation(input.name))socket.setTimeout(OWNER_SESSION_SEND_WAIT_MS+10000);
   const work=Promise.resolve().then(()=>call(input.name,input.args)).then(result=>reply({result}),error=>reply({error:safeError(error)})).finally(()=>{working.delete(work);busy.delete(socket);});
   working.add(work);return false;
  },message=>reply({error:message}));
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(path,()=>{server.off('error',reject);resolve();});});
 try{await chmod(path,0o600);}catch(error){await new Promise<void>(resolve=>server.close(()=>resolve()));throw error;}
 // Keep a late listener so a transport error cannot crash the host's other services.
 server.on('error',()=>{});
 return {close(){
  if(closed)return closed;closing=true;
  closed=(async()=>{try{
   const stopped=new Promise<void>(resolve=>server.close(()=>resolve()));
   for(const socket of sockets)if(!busy.has(socket))socket.destroy();
   await Promise.allSettled([...working]);
   // Active replies have called end(); wait for their flush/close before destroying stores.
   await stopped;
  }finally{release();}
  })();return closed;
 }};
 }catch(error){release();throw error;}
}

export async function callSessionBridge(dataDir:string,name:string,args:unknown):Promise<unknown>{
 if(process.platform==='win32')return callWindowsSessionBridge(dataDir,name,args);
 const path=sessionBridgePath(dataDir);
 try{await privatePath(dirname(path),'directory');await privatePath(path,'socket');}catch(error){if(error instanceof SessionToolError)throw error;throw unavailable();}
 const frame=JSON.stringify({name,args})+'\n';if(Buffer.byteLength(frame)>MAX_FRAME_BYTES)throw new SessionToolError('消息过大。');
 return new Promise((resolve,reject)=>{
  const socket=connect(path);let settled=false;
  const finish=(error?:Error,value?:unknown)=>{if(settled)return;settled=true;socket.destroy();if(error)reject(error);else resolve(value);};
  socket.setTimeout(ownerSessionToolNeedsPreparation(name)?OWNER_SESSION_SEND_WAIT_MS+15000:35000,()=>finish(new SessionToolError('主机会话操作等待超时；保存讨论时请沿用同一请求编号重试。')));
  socket.once('error',()=>finish(unavailable()));socket.once('end',()=>{if(!settled)finish(unavailable());});socket.once('connect',()=>socket.write(frame));
  readLines(socket,line=>{
   try{const value=JSON.parse(line) as Record<string,unknown>;
    if(typeof value.error==='string')finish(new SessionToolError(value.error));
    else if(Object.hasOwn(value,'result'))finish(undefined,value.result);else finish(new SessionToolError('主机返回格式无效。'));
   }catch{finish(new SessionToolError('主机返回格式无效。'));}return false;
  },message=>finish(new SessionToolError(message)));
 });
}
