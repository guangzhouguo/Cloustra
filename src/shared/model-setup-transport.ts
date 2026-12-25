import {z} from 'zod';
import {modelSetupBody,modelSetupState,type ModelSetupInput} from './model-setup.js';
import type {PasswordBinding} from './web-passwords.js';

type Request=(url:string,init:RequestInit)=>Promise<Response>;
const proofSchema=z.object({
  accountId:z.string().uuid(),brainId:z.string().uuid(),sessionId:z.string().uuid(),
  csrfToken:z.string().min(1),setup:modelSetupState,
}).strict();

type Intent='initial'|'edit'|'manage';
// Never reflect an arbitrary host response, parser failure or request into IPC.
export async function checkModelSetupResponse(response:Response,mode:'query'|Intent){
  if(response.ok)return;
  const status=response.status;
  if(status===400||status===409){
    const code=(await response.json().catch(()=>null))?.code;
    if(status===400&&code==='MODEL_ENDPOINT'||status===409&&
       (code==='MODEL_BUSY'||code==='MODEL_MANAGED'||code==='MODEL_CHANGED'))throw Error(code);
  }
  if(mode==='query'){
    if(status===401)throw Error('MODEL_SETUP_LOGIN');
    if(status===409)throw Error('MODEL_SETUP_EXISTS');
    throw Error('无法核验账号主机。');
  }
  if(mode==='manage'){
    if(status===409)throw Error('MODEL_MANAGE_CONFLICT');
    if(status===401||status===403)throw Error('MODEL_MANAGE_DENIED');
    if(status===400||status===413||status===415)throw Error('MODEL_MANAGE_INVALID');
    if(status===429||status===503)throw Error('MODEL_MANAGE_UNAVAILABLE');
  }
  throw Error('未能确认主机保存结果。');
}

// Keep proof in the transport (main process on desktop), never in a URL or a renderer message.
export function createModelSetupTransport(base:string,binding:PasswordBinding,sessionId:string,request:Request){
  const url=new URL('api/credentials/model-setup',base);
  if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search)throw Error('主机地址无效。');
  let pending:{ticket:string;csrfToken:string;intent:Intent}|undefined,epoch=0;
  return async(input:ModelSetupInput|null)=>{
    const attempt=++epoch,proof=pending;
    pending=undefined;
    const init:RequestInit={cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(20000)};
    if(input===null){
      const response=await request(url.href,{...init,method:'GET',headers:{'X-Cloustra-Model-Edit':'1','X-Cloustra-Model-Manage':'1'}});
      await checkModelSetupResponse(response,'query');
      const result=proofSchema.safeParse(await response.json().catch(()=>null));
      if(!result.success||attempt!==epoch||result.data.accountId!==binding.accountId||result.data.brainId!==binding.brainId||
         result.data.sessionId!==sessionId)throw Error('账号或主机已变化，请重新打开。');
      const {setup,csrfToken}=result.data;
      if(!setup.configured)pending={ticket:setup.offer.ticket,csrfToken,intent:'initial'};
      else if(setup.management)pending={ticket:setup.management.offer.ticket,csrfToken,intent:'manage'};
      else if(setup.edit)pending={ticket:setup.edit.offer.ticket,csrfToken,intent:'edit'};
      else if(setup.managed)throw Error('无法核验账号主机。');
      return setup;
    }
    const body=modelSetupBody.safeParse({binding,sessionId,input});
    if(!proof||!body.success||body.data.input.ticket!==proof.ticket||
       proof.intent!==('intent' in body.data.input?body.data.input.intent:'initial'))throw Error('设置请求已过期。');
    const headers:Record<string,string>={'Content-Type':'application/json','X-Butler-Token':proof.csrfToken};
    if(proof.intent==='manage')headers['X-Cloustra-Model-Manage']='1';
    const response=await request(url.href,{...init,method:'POST',headers,body:JSON.stringify(body.data)});
    await checkModelSetupResponse(response,proof.intent);
    const result=modelSetupState.safeParse(await response.json().catch(()=>null));
    if(!result.success||!result.data.configured||result.data.edit||result.data.management||
       !!result.data.managed!==(proof.intent==='manage')||attempt!==epoch)throw Error('未能确认主机保存结果。');
    return result.data;
  };
}
