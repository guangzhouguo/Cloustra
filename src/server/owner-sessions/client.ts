import {ownerSessionTools} from './tools.js';
import {OWNER_SESSION_SEND_WAIT_MS,ownerSessionNeedsPreparation} from '../../shared/owner-sessions.js';
import {SessionToolError} from '../session-mcp/service.js';
/** Only the existing connector is used. No browser/account cookies or LLM key. */
export class OwnerSessionClient {
 constructor(private o:{connector:()=>{origin:string;secret:string;basePath?:string}|null;send?:typeof fetch}){}
 async request(operation:string,input:unknown){
  const c=this.o.connector();if(!c||new URL(c.origin).protocol!=='https:'||new URL(c.origin).origin!==c.origin||!/^\/computers\/[0-9a-f-]{36}$/.test(c.basePath??''))throw new SessionToolError('当前主机尚未连接云舱账号。');
  let response:Response;
  try{response=await (this.o.send??fetch)(c.origin+c.basePath+'/api/hub/owner-sessions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(ownerSessionNeedsPreparation(operation)?OWNER_SESSION_SEND_WAIT_MS+5000:20000),headers:{Origin:c.origin,Authorization:'Bearer '+c.secret,'Content-Type':'application/json'},body:JSON.stringify({operation,input})});}
  catch{if(operation==='configure')throw new SessionToolError('设置请求未取得回执；请先读取 antenna_settings 核对已保存的设置，不要直接重复提交。');throw new SessionToolError('触角请求未取得回执；请先读取原 Session，沿用原 requestId 核对，不能换编号重复发送。');}
  if(!response.ok){await response.body?.cancel();throw new SessionToolError(response.status===403?'设备已撤销或不属于同一账号。':response.status===409?'原 Session 状态已变化或正在等待人工处理，请先读取原回执。':'触角未返回成功回执；请先核对原 Session 状态、连接和版本，未自动重发。');}
  const reader=response.body?.getReader();if(!reader)throw new SessionToolError('没有返回原 Session 回执。');const parts:Uint8Array[]=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1024*1024)throw new SessionToolError('Session 回执格式异常，请缩小读取范围。');parts.push(value);}return JSON.parse(Buffer.concat(parts).toString());}
  finally{await reader.cancel().catch(()=>{});}
 }
 call(name:string,input:unknown){const tool=ownerSessionTools.find(t=>t.name===name);if(!tool)throw new SessionToolError('未知触角工具。');return this.request(name.slice('antenna_'.length),input);}
}
