import {privatePath} from '../../shared/private-files.mjs';
import {constants,openSync,readFileSync,fstatSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';

// Explicit host-local routing only. No auth headers, remote proxy credentials,
// system-wide settings or automatic replay of an uncertain model request.
const settings=z.object({proxyUrl:z.string().url().refine(value=>{
 const u=new URL(value);
 return ['http:','https:'].includes(u.protocol)&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&!!u.port&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/';
})}).strict();
export function nativeInferenceProxy(directory:string):string|undefined{
 let fd:number|undefined;
 try{
  fd=openSync(join(directory,'native-network.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=fstatSync(fd);
  if(!stat.isFile()||stat.size>4096||stat.nlink!==1||!privatePath(join(directory,'native-network.json'),stat))throw Error();
  return settings.parse(JSON.parse(readFileSync(fd,'utf8'))).proxyUrl;
 }catch(error){
  if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;
  throw Error('主机网络配置无效；未发起模型请求。');
 }finally{if(fd!==undefined)closeSync(fd);}
}
