import {sealModelCommand,type ModelCommand,type ModelManagement} from '../shared/model-management';
import {modelSetupState} from '../shared/model-setup';
import {checkModelSession,type ModelSession} from './model-keyring';

// IPC may prefix the code with an Electron error message. Never show raw
// exceptions, drafts, URLs or provider messages from the transport.
export function managementProblem(error:unknown,uncertain=false){
 const reason=String(error);
 if(reason.includes('MODEL_MANAGE_GATEWAY'))return '当前开发入口尚未支持跨设备配置。请使用云舱账号网页或桌面端。';
 if(reason.includes('MODEL_BUSY'))return '模型连接正在使用中。请稍后重试。';
 if(reason.includes('MODEL_MANAGED'))return '当前使用主机或群组提供的模型，无法更改个人连接。';
 if(reason.includes('MODEL_ENDPOINT'))return '请填写可从其他设备配置的 HTTPS 服务地址。';
 if(reason.includes('MODEL_MANAGE_INVALID'))return '请检查名称、服务地址、模型 ID 和 API key。';
 if(reason.includes('MODEL_MANAGE_DENIED')||reason.includes('MODEL_SETUP_LOGIN'))return '请重新登录云舱并解锁个人密码串。';
 if(reason.includes('MODEL_CHANGED')||reason.includes('MODEL_MANAGE_CONFLICT'))return '其他窗口已修改模型配置，请刷新后重试。';
 if(reason.includes('MODEL_SETUP_EXISTS'))return '主机未提供可编辑的模型连接。请重试，或检查主机版本和模型来源。';
 if(uncertain)return '未确认操作结果。请重新打开模型设置核对，系统不会自动重发。';
 return '暂时无法读取模型连接。请确认账号主机在线后重试。';
}

export async function accountModels(session:ModelSession,command:ModelCommand,options:{
 digest?:string;generation?:string;signal:AbortSignal;offer?:ModelManagement;
}){
 const {signal,digest,generation}=options;
 let submitted=false;
 const verify=async()=>{
  signal.throwIfAborted();
  await checkModelSession(session,digest);
  signal.throwIfAborted();
 };
 try{
  await verify();
  let ticket=options.offer;
  if(!ticket){
   const state=modelSetupState.parse(await session.owner.modelSetup(null,signal));
   if(!state.configured||!state.management)throw Error('MODEL_CHANGED');
   ticket=state.management;
  }
  signal.throwIfAborted();
  if(generation&&generation!==ticket.generation)throw Error('MODEL_CHANGED');
  const sealed=await sealModelCommand(session.owner.binding,ticket,command,session.vault);
  await verify();
  submitted=command.kind==='change'||command.kind==='test';
  const reply=modelSetupState.parse(await session.owner.modelSetup(sealed,signal));
  signal.throwIfAborted();
  if(!reply.configured||!reply.managed)throw Error();
  const result=reply.managed;
  if(result.kind!==(command.kind==='change'?'catalog':command.kind))throw Error();
  if(result.kind==='catalog'){
   if(!!result.changed!==(command.kind==='change')||
      !!result.changed===(result.catalog.generation===ticket.generation))throw Error();
   await checkModelSession(session,result.catalog.keeperDigest);
  }else await verify();
  signal.throwIfAborted();
  return result;
 }catch(error){
  signal.throwIfAborted();
  throw new Error(managementProblem(error,submitted));
 }
}

export async function accountCatalog(session:ModelSession,signal:AbortSignal,offer?:ModelManagement){
 const result=await accountModels(session,{kind:'catalog'},{signal,offer});
 if(result.kind!=='catalog')throw Error('无法读取模型连接。');
 return result.catalog;
}
