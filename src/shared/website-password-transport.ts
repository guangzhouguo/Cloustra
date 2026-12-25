import {passwordBox,webPasswordOperation,type PasswordBinding,type WebPasswordOperation} from './web-passwords.js';
import type {PasswordTransport} from './web-password-crypto.js';
import {z} from 'zod';
const hostRoute='api/credentials/website-passwords';
type PasswordReader={direct?:boolean;stop?:AbortController;hostProof?:{scope:string;expiresAt:number;csrfToken:string}};
type HostRequest=(url:string,init:RequestInit)=>Promise<Response>;

// Private to the signed-in workbench and the direct host route. Keep the
// website/gateway RPC schema closed, including on older gateways.
export const agentAccessOperation=z.object({action:z.literal('agent-access'),input:z.json()}).strict();
type AgentAccessOperation=z.infer<typeof agentAccessOperation>;

/** Only a status read can select an alternate transport. A write is never replayed. */
export function selectPasswordTransport(gateway:PasswordTransport,host:PasswordTransport,route:{direct?:boolean}={}):PasswordTransport{
  return async operation=>{
    // Existing gateways cannot validate keys introduced by a newer host.
    // Select the authenticated host up front. Never resend an attempted write.
    if(route.direct||operation.action==='change-password'||('generation' in operation&&operation.generation))return host(operation);
    try{return await gateway(operation);}catch(error){
      if(operation.action!=='status'||(error as {status?:number}).status!==404)throw error;
      const status=await host(operation);route.direct=true;return status;
    }
  };
}
export async function callPasswordHost(base:string,binding:PasswordBinding,sessionId:string,operation:WebPasswordOperation,
  request:HostRequest,reader?:PasswordReader){
  return callHost(base,binding,sessionId,webPasswordOperation.parse(operation),request,reader);
}
export function callAgentAccessHost(base:string,binding:PasswordBinding,sessionId:string,input:unknown,request:HostRequest):Promise<unknown>{
  const operation=agentAccessOperation.parse({action:'agent-access',input});
  return callHost(base,binding,sessionId,operation,request);
}
async function callHost(base:string,binding:PasswordBinding,sessionId:string,operation:WebPasswordOperation|AgentAccessOperation,
  request:HostRequest,reader?:PasswordReader){
  // Only the trusted suggestion UI opts in. Management and writes still
  // obtain a fresh proof for every operation, including on capable hosts.
  const reads=operation.action==='status'||operation.action==='list'?reader:undefined;
  let slot=reads?.hostProof;
  try{
    const url=new URL(hostRoute,base);if(url.protocol!=='https:')throw Error('主机地址无效。');
    const timeout=AbortSignal.timeout(15000);
    const signal=reads?.stop?AbortSignal.any([timeout,reads.stop.signal]):timeout;
    const init:RequestInit={credentials:'same-origin',redirect:'error',cache:'no-store',signal};
    const scope=JSON.stringify([url.href,binding.accountId,binding.brainId,sessionId]);
    let csrfToken:string,bound=false;
    if(operation.action==='list'&&slot?.scope===scope&&slot.expiresAt>Date.now()){
      csrfToken=slot.csrfToken;bound=true;
    }else{
      // A reset while the GET is in flight must not restore an old proof.
      if(reads)reads.hostProof=slot={scope,expiresAt:0,csrfToken:''};
      const check=await request(url.href,reads?{...init,headers:{'X-Cloustra-Password-Read':'1'}}:init);
      if(!check.ok)throw Error('请更新账号选定的主机，或重新从账号入口连接。');
      const proof=await check.json();
      if(proof.accountId!==binding.accountId||proof.brainId!==binding.brainId||proof.sessionId!==sessionId||typeof proof.csrfToken!=='string'||!proof.csrfToken)throw Error('主机或登录设备已变化，请重新打开。');
      csrfToken=proof.csrfToken;
      if(reads&&slot&&proof.listSession===true){
        const status=proof.status;
        if(typeof status?.salt!=='string'||!status.salt||status.check!==null&&!passwordBox.safeParse(status.check).success)
          throw Error('主机密码库信息无效。');
        if(reads.hostProof===slot){slot.csrfToken=csrfToken;slot.expiresAt=Date.now()+60000;}
        if(operation.action==='status')return status;
        bound=true;
      }else if(reads&&reads.hostProof===slot)reads.hostProof=undefined;
    }
    const body=JSON.stringify(bound||operation.action==='agent-access'?{binding,operation,sessionId}:{binding,operation});
    const res=await request(url.href,{...init,method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':csrfToken},body});
    if(!res.ok&&operation.action==='agent-access'){
      const message=res.status===400||res.status===404?'请更新账号选定的主机，再管理 Agent 授权。':
        res.status===401||res.status===403?'账号或主机身份已变化，请重新打开密码库。':
        res.status===409?'授权或凭据已变化，请重新打开密码库核对。':'主机未确认授权结果，请重新打开密码库核对。';
      throw Object.assign(Error(message),{status:res.status});
    }
    if(!res.ok)throw Error(res.status===409?'网页密码已在其他设备更新，请重新打开。':'主机未确认，请重新连接核对。');
    return await res.json();
  }catch(error){
    if(reads&&reads.hostProof===slot)reads.hostProof=undefined;
    throw error;
  }
}
