import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {join} from 'node:path';import {existsSync,lstatSync} from 'node:fs';import {z} from 'zod';import {inferenceEnvelope,scopedReservationEnvelope,scopedReservationProof,type InferenceEnvelope,type InferenceReceipt} from '../../shared/brain-inference.js';
import {ExistingCodexSupply,type InferenceSupply} from './existing-codex.js';import {InferenceJobs} from './jobs.js';
const empty=z.object({}).strict(),fail=(s:string,status=503)=>Object.assign(Error(s),{status});
function jobsDirectory(dataDir:string){
 const root=join(dataDir,'brain-inference');
 for(const directory of [dataDir,root]){
  if(!existsSync(directory))secureDirectory(directory);const stat=lstatSync(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||!privatePath(directory,stat))throw fail('主机推理数据目录权限不正确。');
 }
 return join(root,'jobs');
}
/** Receives only fixed operations from the authenticated account-brain connector. */
export class InferenceHost {
 readonly supply:InferenceSupply;readonly jobs:InferenceJobs;
 constructor(private o:{dataDir:string;applyDeviceSource?:(accountId:string,hostId:string,revision:number)=>Promise<{applied:true;revision:number}>;authorize:(e:InferenceEnvelope)=>Promise<unknown>;readAccount?:()=>Promise<unknown>;supply?:InferenceSupply;responseStopped?:(signal:AbortSignal)=>Promise<boolean>;authorizeScopedReservation?:(e:InferenceEnvelope,revision:number)=>Promise<unknown>}){
  this.supply=o.supply??new ExistingCodexSupply(o.readAccount);
  this.jobs=new InferenceJobs({directory:jobsDirectory(o.dataDir),authorize:o.authorize,authorizeScopedReservation:o.authorizeScopedReservation,responseStopped:o.responseStopped,stream:(actor,body,signal,e)=>this.supply.stream(e.sharedHost?.providerAccountId??actor,body,signal)});
 }

 async dispatch(accountId:string,brainId:string,operation:string,input:unknown):Promise<unknown>{z.string().uuid().parse(accountId);z.string().uuid().parse(brainId);
  if(operation==='inference-device-source-changed'){
   const {revision}=z.object({revision:z.number().int().nonnegative()}).strict().parse(input);
   if(!this.o.applyDeviceSource)throw fail('设备额度来源通知尚未接入。');
   return this.o.applyDeviceSource(accountId,brainId,revision);
  }
  if(operation==='inference-status'){
   empty.parse(input);
   const status=await this.supply.status(accountId);
   return {...status,sharedHostRouting:1,...status.authorized&&status.available&&this.o.responseStopped?{ownedCodexSteer:true}:{}};
  }
  if(operation==='inference-resolve-scoped-reservation'){
   const {envelope,...proof}=scopedReservationProof.extend({envelope:scopedReservationEnvelope}).parse(input);
   if(envelope.accountId!==accountId||envelope.brainId!==brainId||envelope.headId!==brainId)throw fail('推理身份与连接器不匹配。',403);
   return this.jobs.resolveScopedReservation(envelope,proof);
  }
  if(operation==='inference-connect'||operation==='inference-disconnect')throw fail('额外登录授权入口已移除；沿用主机现有 Codex 登录。',410);
  const v=z.object({envelope:inferenceEnvelope,body:z.record(z.string(),z.unknown()).optional(),after:z.number().int().nonnegative().optional()}).strict().parse(input),e=v.envelope;
  if(e.group||e.brainId!==brainId||(e.sharedHost?e.sharedHost.providerAccountId!==accountId||!!e.headId:e.accountId!==accountId))throw fail('推理身份与连接器不匹配。',403);
  if(operation==='inference-submit'){
   if(!v.body)throw fail('推理内容缺失。',400);
   // The executor validates the actual supply. Admit the job first so a transient
   // catalog failure cannot leave the caller polling for a nonexistent receipt.
   return this.jobs.submit(e,v.body,true);
  }if(operation==='inference-receipt')return this.jobs.poll(e,Number.MAX_SAFE_INTEGER,true);if(operation==='inference-poll')return this.jobs.poll(e,v.after??0,true);if(operation==='inference-cancel')return this.jobs.cancel(e,true);throw fail('主机推理操作不支持。',400);
 }
 async close(){await this.jobs.close();}
}
