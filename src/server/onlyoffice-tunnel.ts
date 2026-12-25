import {connect,type Socket} from 'node:net';
import {loadOnlyOfficeConfig} from './onlyoffice.js';

/** The carrier names the service, never a caller-supplied address or port. */
export async function connectOnlyOffice(dataDir:string,signal:AbortSignal):Promise<Socket>{
  const config=loadOnlyOfficeConfig(dataDir);
  if(!config)throw Error('主机未配置 ONLYOFFICE');
  const frontend=new URL(config.publicUrl);
  const target=new URL(config.internalUrl??config.publicUrl);
  const isPrivateEditor=(url:URL)=>url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname);
  if(!isPrivateEditor(frontend)||!isPrivateEditor(target)||frontend.pathname!==target.pathname||
    [4317,4318,4327].includes(Number(target.port)))throw Error('未配置可转发的本机编辑服务');
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    // Pin the literal loopback address; never follow DNS from an incoming request.
    const socket=connect({host:target.hostname==='[::1]'?'::1':'127.0.0.1',port:Number(target.port)||80,signal});
    socket.once('connect',()=>{socket.setTimeout(0);resolve(socket);});
    socket.once('error',reject);
    socket.setTimeout(10000,()=>socket.destroy(Error('编辑服务连接超时。')));
  });
}
