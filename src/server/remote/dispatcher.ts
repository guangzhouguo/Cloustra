import {remoteReceiptOwner,validateRemoteCall,remoteContract} from '../../shared/remote/registry.js';
import {sessionOperationError} from '../session-operations.js';
import type {RemoteReceipts} from './receipts.js';
import {type ExecuteRemote,type RemoteHandlers} from './types.js';
/** Each application owns its injected handlers. There is no global service or
 * caller-controlled authority, URL, credential, or HTTP request emulation. */
export function createRemoteDispatcher(handlers:RemoteHandlers,receipts?:RemoteReceipts):ExecuteRemote {
 return async function executeRemote(value,context){
  try {
   context.assertAuthorized();context.signal.throwIfAborted();
   const call=validateRemoteCall(value),contract=remoteContract(call.operation)!;
   if(contract.bodyKind==='binary')return {kind:'json',status:400,body:{error:'二进制操作需要文件传输。'}};
   if(!Object.hasOwn(handlers,call.operation))return {kind:'json',status:503,body:{error:'此主机暂不支持此操作。'}};
   if(remoteReceiptOwner(call)==='ledger'&&(context.principal||call.requestId)){
    if(!context.principal||!call.requestId)return {kind:'json',status:400,body:{error:'写操作需要配对主体和稳定请求编号。'}};
    if(!receipts)return {kind:'json',status:503,body:{error:'写操作回执暂不可用。'}};
    return await receipts.execute(context.principal,call,()=>{context.assertAuthorized();context.signal.throwIfAborted();return handlers[call.operation](call,context);});
   }
   return await handlers[call.operation](call,context);
  }catch(error){return {kind:'json',...sessionOperationError(error)};}
 };
}
