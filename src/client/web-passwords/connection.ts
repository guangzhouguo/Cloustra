import {checkModelSetupResponse,createModelSetupTransport} from '../../shared/model-setup-transport';
import {modelSetupState,type ModelSetupInput} from '../../shared/model-setup';
import {selectPasswordTransport,callPasswordHost,callAgentAccessHost} from '../../shared/website-password-transport';
import type {PasswordBinding,WebPasswordOperation,WebPasswordStatus} from '../../shared/web-passwords';
import {captureAccessCheck} from '../api';
import {readAccountDevices} from '../account-devices';

export async function browserConnection(){
  const authorized=captureAccessCheck(),account=await readAccountDevices();
  if(!account?.account.brainId||!account.hosts.some(h=>h.id===account.account.brainId)||!account.hosts.some(h=>h.id===account.hostId))throw Error('请先登录并选定自己的主机。');
  const binding:PasswordBinding={accountId:account.account.id,brainId:account.account.brainId};
  const verify=async()=>{
    authorized();
    const session=await readAccountDevices();
    if(session?.session.id!==account.session.id||session?.account.id!==binding.accountId||session.account.brainId!==binding.brainId)throw Error('账号或主机已变化，请重新打开。');
    authorized();
    if(session.hostId!==account.hostId)throw Error('工作台已切换。');
    return session;
  };
  const brainBase=async()=>{
    const session=await verify(),host=session.hosts.find(h=>h.id===binding.brainId);
    const base=host&&(new URL(host.url).origin===location.origin?host.url:host.developmentUrl===location.origin+'/'?host.developmentUrl:null);
    if(!base)throw Error('请从云舱账号的主机入口打开密码库。');
    return base;
  };
  // An independent development port can only address its own workspace.
  // Use the account routes on that same origin for the designated host.
  const relay=account.development===true&&account.hostId!==binding.brainId&&
    account.hosts.some(h=>h.id===account.hostId&&h.developmentUrl===location.origin+'/');
  const gateway=async(operation:WebPasswordOperation)=>{
    const session=await verify();
    const response=await fetch('/api/account/website-passwords',{method:'POST',redirect:'error',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json','X-Cloustra-Account-CSRF':session.csrfToken},body:JSON.stringify({binding,operation}),signal:AbortSignal.timeout(15000)});
    authorized();if(!response.ok)throw Object.assign(Error(response.status===409?'主机中的记录已变化，请重新打开后保存。':response.status===403||response.status===401?'云舱账号或主机已变化，请重新打开。':'未取得主机回执，请重新连接并核对。'),{status:response.status});
    return response.json();
  };
  const send=relay?gateway:selectPasswordTransport(gateway,async operation=>{
    const result=await callPasswordHost(await brainBase(),binding,account.session.id,operation,(url,init)=>fetch(url,init));authorized();return result;
  });
  const agentAccess=async(input:unknown)=>{
    const check=()=>{
      authorized();
      if(document.visibilityState!=='visible'||!document.hasFocus())throw Error('请在当前密码库窗口中操作。');
    };
    check();
    const reply=await callAgentAccessHost(await brainBase(),binding,account.session.id,input,(url,init)=>{
      check();return fetch(url,init);
    });
    check();return reply;
  };
  let setupChannel:ReturnType<typeof createModelSetupTransport>|undefined;
  const modelSetup=async(input:ModelSetupInput|null,signal?:AbortSignal)=>{
    signal?.throwIfAborted();
    if(relay){
      if(input&&(!('intent' in input)||input.intent!=='manage'))throw Error('MODEL_MANAGE_INVALID');
      const session=await verify();
      signal?.throwIfAborted();
      if(input&&(document.visibilityState!=='visible'||!document.hasFocus()))throw Error('请在当前窗口操作。');
      const response=await fetch('/api/account/model-setup',{method:'POST',redirect:'error',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json','X-Cloustra-Account-CSRF':session.csrfToken},
        body:JSON.stringify({binding,sessionId:session.session.id,input}),signal:AbortSignal.timeout(20000)});
      authorized();
      if(response.status===404)throw Error('MODEL_MANAGE_GATEWAY');
      await checkModelSetupResponse(response,input?'manage':'query');
      const result=modelSetupState.parse(await response.json());
      if(!result.configured||!(input?result.managed:result.management))throw Error('MODEL_MANAGE_INVALID');
      authorized();return result;
    }
    const base=await brainBase();
    signal?.throwIfAborted();authorized();
    setupChannel??=createModelSetupTransport(base,binding,account.session.id,(url,init)=>{
      authorized();
      if(init.method==='POST'&&(document.visibilityState!=='visible'||!document.hasFocus()))throw Error('请在当前窗口操作。');
      return fetch(url,init);
    });
    const result=await setupChannel(input);
    authorized();return result;
  };
  return {binding,send,agentAccess,modelSetup,devices:{brain:account.hosts.find(h=>h.id===binding.brainId)?.name} as KeyringDevices,sessionId:account.session.id,owner:account.account.username,verify};
}

// Display labels only. Grants always use the authenticated binding.
type KeyringDevices={brain?:string;mac?:string;localBrain?:boolean;remote?:boolean;selected?:string;selectedBrain?:boolean};
interface DesktopKeyring {
  connect():Promise<{binding:PasswordBinding;handle:string;owner:string;devices?:KeyringDevices;deviceSsh?:true}>;
  send(handle:string,op:WebPasswordOperation|{action:'model-setup';input:ModelSetupInput|null}|{action:'agent-access';input:unknown}|{action:'device-ssh';operation:string}|null):Promise<unknown>;
  websiteTrusted?(handle:string):Promise<boolean>;
  trustWebsite?(handle:string,status:WebPasswordStatus,token:string):Promise<boolean>;
}
export async function keyringConnection(){
  const desktop=(window as Window & {cloustraPersonalKeyring?:DesktopKeyring}).cloustraPersonalKeyring;
  if(!desktop)return browserConnection();
  const authorized=captureAccessCheck(),{binding,handle,owner,devices,deviceSsh:capable}=await desktop.connect();
  authorized();
  const send=async(op:WebPasswordOperation|null)=>{
    authorized();const reply=await desktop.send(handle,op);authorized();return reply;
  };
  const agentAccess=async(input:unknown)=>{
    authorized();const reply=await desktop.send(handle,{action:'agent-access',input});authorized();return reply;
  };
  const websiteDevice=desktop.websiteTrusted&&desktop.trustWebsite?{
    async trusted(){
      authorized();const result=await desktop.websiteTrusted!(handle);authorized();return result;
    },
    async save(status:WebPasswordStatus,token:string){
      authorized();const ok=await desktop.trustWebsite!(handle,status,token);authorized();
      if(ok!==true)throw Error('未能确认网页密码授权。');
    },
  }:undefined;
  const deviceSsh=capable===true?{
    async request(operation:'begin'|'save'|'remove'|'usage'|'status',fields:Record<string,unknown>){
      authorized();
      const result=await desktop.send(handle,{...fields,action:'device-ssh',operation});
      authorized();return result;
    },
  }:undefined;
  const modelSetup=async(input:ModelSetupInput|null,signal?:AbortSignal)=>{
    signal?.throwIfAborted();
    authorized();const reply=await desktop.send(handle,{action:'model-setup',input});authorized();return reply;
  };
  return {binding,owner,devices,send,agentAccess,modelSetup,verify:()=>send(null),websiteDevice,deviceSsh};
}
