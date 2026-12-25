import {DeepSeekRepairAdapter} from './deepseek-repair-adapter.js';
import { codeFaultHook } from './code-fault.js';
import { DeepSeekCodeAdapter, type CodeGatewayStage } from './deepseek-code-adapter.js';
import { createOwnedAdapterFactory, type OwnedRuntimeOptions } from './owned-runtime.js';
import { DeepSeekChatAdapter, type GatewayFaultStage, type GatewayReceipt } from './deepseek-adapter.js';
import { readGatewayCredential, type GatewayCredentialSource } from './gateway-credentials.js';
import { validateGatewayContract, requireProviderCapability } from './gateway-contract.js';
import type { OrchestrationStore } from './store.js';
import type { AdapterFactory } from './runtime.js';
export interface GatewayOptions extends OwnedRuntimeOptions {
 economics?:import('./economics-ledger.js').EconomicsLedger;
 store:OrchestrationStore;credentialSource:GatewayCredentialSource;
 /** Host-only verification seams; none enter HTTP/model payloads. */
 deepseekFetch?:typeof fetch;credentialForCommand?:(commandId:string)=>Promise<string|null>;
 onCodeStage?:(stage:CodeGatewayStage,receipt:GatewayReceipt)=>void|Promise<void>;
 onGatewayStage?:(stage:GatewayFaultStage,receipt:GatewayReceipt)=>void|Promise<void>;
}
export function createGatewayAdapterFactory(options:GatewayOptions):AdapterFactory {
 const owned=createOwnedAdapterFactory(options);
 const factory:AdapterFactory=(command,lease,snapshot)=>{
  const contract=snapshot.run.gatewayContract;
  if(!contract||command.role==='main')return owned(command,lease,snapshot);
  validateGatewayContract(contract);requireProviderCapability(contract.workerProvider,'worker');
  const Adapter=contract.version===2?(snapshot.run.codeContract?.repair?DeepSeekRepairAdapter:DeepSeekCodeAdapter):DeepSeekChatAdapter;
  return new Adapter({economics:options.economics,store:options.store,scope:{runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id},contract,commandId:command.id,clientMessageId:command.clientMessageId,input:command.input,credential:()=>options.credentialForCommand?options.credentialForCommand(command.id):readGatewayCredential(options.credentialSource),fetch:options.deepseekFetch,onStage:options.onGatewayStage,...(contract.version===2?{onCodeStage:options.onCodeStage,codeFaultAfterEffect:options.codeFaultInjection?codeFaultHook(options.store,{runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id},options.dbPath,'worker',JSON.stringify(options.codeFaultInjection)):undefined}:{})});
 };
 return Object.assign(factory,{prepareRecovery:()=>owned.prepareRecovery()});
}
