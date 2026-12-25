import {randomBytes,timingSafeEqual,randomUUID} from 'node:crypto';
import {createServer,connect,type Socket,type AddressInfo} from 'node:net';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {z} from 'zod';
import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {OWNER_SESSION_SEND_WAIT_MS,ownerSessionToolNeedsPreparation} from '../../shared/owner-sessions.js';
import {acquireInstanceLock} from '../instance.js';
import {SessionToolError} from './service.js';
import {MAX_FRAME_BYTES,readLines} from './frames.js';
const descriptor=(root:string)=>join(root,'session-mcp.json');
const request=z.object({token:z.string().regex(/^[a-f0-9]{64}$/),name:z.string().min(1).max(100),args:z.unknown()}).strict();
const connection=z.object({version:z.literal(1),port:z.number().int().min(1024).max(65535),token:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const unavailable=()=>new SessionToolError('主机 Session 工具连接不可用，请检查主机运行状态。');

/** Windows uses an ephemeral loopback port and a per-launch capability. The
 * descriptor inherits the user's private DACL; there is no unauthenticated IPC. */
export async function startWindowsSessionBridge(dataDir:string,call:(name:string,args:unknown)=>Promise<unknown>){
 const directory=join(dataDir,'session-mcp');secureDirectory(directory);const release=acquireInstanceLock(directory);
 const token=randomBytes(32).toString('hex'),clients=new Set<Socket>(),working=new Set<Promise<void>>();let closing=false;
 const server=createServer(socket=>{
  clients.add(socket);socket.on('error',()=>{});socket.once('close',()=>clients.delete(socket));socket.setTimeout(35000,()=>socket.destroy());
  if(closing||clients.size>16){socket.destroy();return;}
  const reply=(value:unknown)=>{if(socket.destroyed)return;const text=JSON.stringify(value);socket.end(Buffer.byteLength(text)>MAX_FRAME_BYTES?JSON.stringify({error:'返回内容过大，请减小读取范围。'})+'\n':text+'\n');};
  readLines(socket,line=>{
   let input:z.infer<typeof request>;try{input=request.parse(JSON.parse(line));}catch{socket.destroy();return false;}
   if(!timingSafeEqual(Buffer.from(input.token),Buffer.from(token))||closing){socket.destroy();return false;}
   if(ownerSessionToolNeedsPreparation(input.name))socket.setTimeout(OWNER_SESSION_SEND_WAIT_MS+10000);
   const work=Promise.resolve().then(()=>call(input.name,input.args)).then(result=>reply({result}),error=>reply({error:error instanceof SessionToolError?error.message:'主机会话操作未完成，请核对结果后重试。'})).finally(()=>working.delete(work));working.add(work);return false;
  },()=>socket.destroy());
 });
 try{
  await new Promise<void>((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);done();});});server.on('error',()=>{});
  const value={version:1,port:(server.address() as AddressInfo).port,token},temporary=descriptor(dataDir)+'.'+randomUUID()+'.tmp';
  await writeFile(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});await rename(temporary,descriptor(dataDir));
 }catch(error){server.close();release();throw error;}
 let closed:Promise<void>|undefined;
 return {close(){return closed??=(async()=>{closing=true;await Promise.allSettled([...working]);for(const socket of clients)socket.destroy();await new Promise<void>(done=>server.close(()=>done()));await unlink(descriptor(dataDir)).catch(()=>{});release();})();}};
}
export async function callWindowsSessionBridge(dataDir:string,name:string,args:unknown):Promise<unknown>{
 let config:z.infer<typeof connection>;
 try{if(!privatePath(descriptor(dataDir)))throw unavailable();config=connection.parse(JSON.parse(await readFile(descriptor(dataDir),'utf8')));}catch{throw unavailable();}
 const frame=JSON.stringify({token:config.token,name,args})+'\n';if(Buffer.byteLength(frame)>MAX_FRAME_BYTES)throw new SessionToolError('消息过大。');
 return new Promise((resolve,reject)=>{
  const socket=connect(config.port,'127.0.0.1');let settled=false;
  const finish=(error?:Error,result?:unknown)=>{if(settled)return;settled=true;socket.destroy();if(error)reject(error);else resolve(result);};
  socket.on('error',()=>finish(unavailable()));socket.once('end',()=>{if(!settled)finish(unavailable());});
  socket.setTimeout(ownerSessionToolNeedsPreparation(name)?OWNER_SESSION_SEND_WAIT_MS+15000:35000,()=>finish(unavailable()));
  socket.once('connect',()=>socket.write(frame));
  readLines(socket,line=>{try{const value=JSON.parse(line);if(typeof value.error==='string')finish(new SessionToolError(value.error));else if(Object.hasOwn(value,'result'))finish(undefined,value.result);else finish(unavailable());}catch{finish(unavailable());}return false;},()=>finish(unavailable()));
 });
}
