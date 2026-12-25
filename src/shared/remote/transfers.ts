import {z} from 'zod';
import type {RemoteCall,RemoteJsonResult} from './contracts.js';
import {validateRemoteCall,remoteContract} from './registry.js';
import {textFileKind} from '../uw-documents.js';
export interface UploadMetadata {id:string;purpose:RemoteCall;name:string;mime:string;size:number;sha256:string}
export interface UploadProgress {id:string;state:'uploading'|'finalizing'|'complete'|'uncertain';confirmedBytes:number;result?:RemoteJsonResult}
export interface DownloadManifest {id:string;name:string;mime:string;size:number;version:string;sha256:string;blockBytes:65536}
export interface TransferBlock {index:number;offset:number;bytes:Uint8Array;sha256:string}
export const transferHashSchema=z.string().regex(/^[a-f0-9]{64}$/);
export const transferNameSchema=z.string().min(1).max(255).refine(v=>!/[\/\\\u0000-\u001f\u007f]/.test(v));
export const transferMimeSchema=z.string().min(1).max(200).regex(/^[\w.+-]+\/[\w.+-]+$/);
export function allowsEmptyUpload(purpose:Pick<RemoteCall,'operation'>,name:string):boolean{return purpose.operation==='files.upload'||purpose.operation==='documents.postCodexSessionsByThreadIdDocumentsUpload'&&!!textFileKind(name);}
export const uploadMetadataSchema=z.object({id:z.string().uuid(),purpose:z.unknown().transform((v,ctx)=>{try{const call=validateRemoteCall(v);if(remoteContract(call.operation)?.bodyKind!=='binary')throw Error('binary-purpose-required');return call;}catch{ctx.addIssue({code:'custom',message:'Invalid upload purpose'});return z.NEVER;}}),name:transferNameSchema,mime:transferMimeSchema,size:z.number().int().min(0).max(100*1024*1024),sha256:transferHashSchema}).strict().superRefine((value,context)=>{if(value.size===0&&!allowsEmptyUpload(value.purpose,value.name))context.addIssue({code:'custom',path:['size'],message:'Empty upload is not allowed'});if(value.size>(remoteContract(value.purpose.operation)?.bodyLimit??0))context.addIssue({code:'custom',path:['size'],message:'Upload exceeds business limit'});});
export const downloadManifestSchema=z.object({id:z.string().uuid(),name:transferNameSchema,mime:transferMimeSchema,size:z.number().int().nonnegative(),version:z.string().min(1).max(256),sha256:transferHashSchema,blockBytes:z.literal(65536)}).strict();
export const uploadProgressSchema=z.object({id:z.string().uuid(),state:z.enum(['uploading','finalizing','complete','uncertain']),confirmedBytes:z.number().int().nonnegative().max(100*1024*1024),result:z.object({status:z.number().int().min(100).max(599),body:z.unknown()}).strict().optional()}).strict();
