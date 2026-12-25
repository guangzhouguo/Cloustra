import {z} from 'zod';
import {contract,uuidParams} from './contracts.js';
import {createSyncBinding,changeSyncBinding,syncFileManifest,syncDelete,SYNC_BLOCK_BYTES,localSyncTask,localSyncUpdate,localSyncReauthorize,syncDeviceRebind} from '../file-sync.js';
const receipt={mutation:'receipt' as const,receiptOwner:'domain' as const};
const upload=z.object({id:z.string().uuid(),uploadId:z.string().uuid()}).strict();
const file=z.object({id:z.string().uuid(),fileId:z.string().uuid()}).strict();
const revision=z.object({revision:z.coerce.number().int().positive()}).strict();
export const FILE_SYNC_CONTRACTS=[
 contract('fileSync.localTasks','GET','/api/files/sync/local-tasks'),
 contract('fileSync.localCreate','POST','/api/files/sync/local-tasks',{body:localSyncTask,...receipt}),
 contract('fileSync.localReauthorize','POST','/api/files/sync/local-tasks/:id/reauthorize',{params:uuidParams,body:localSyncReauthorize,...receipt}),
 contract('fileSync.recover','POST','/api/files/sync/recover',{body:syncDeviceRebind,...receipt}),
 contract('fileSync.rebind','POST','/api/files/sync/bindings/:id/rebind',{params:uuidParams,body:syncDeviceRebind,...receipt}),
 contract('fileSync.localUpdate','POST','/api/files/sync/local-tasks/:id',{params:uuidParams,body:localSyncUpdate,...receipt}),
 contract('fileSync.lockAccount','POST','/api/files/sync/lock-account',{body:z.union([z.object({accountId:z.string().uuid()}).strict(),z.object({all:z.literal(true)}).strict()]),mutation:'idempotent',receiptOwner:'domain'}),
 contract('fileSync.session','GET','/api/files/sync/session'),
 contract('fileSync.status','GET','/api/files/sync'),
 contract('fileSync.create','POST','/api/files/sync/bindings',{body:createSyncBinding,...receipt}),
 contract('fileSync.update','POST','/api/files/sync/bindings/:id',{params:uuidParams,body:changeSyncBinding,...receipt}),
 contract('fileSync.bindingState','GET','/api/files/sync/bindings/:id/state',{params:uuidParams}),
 contract('fileSync.snapshot','GET','/api/files/sync/bindings/:id/snapshot',{params:uuidParams}),
 contract('fileSync.changes','GET','/api/files/sync/bindings/:id/changes',{params:uuidParams,query:z.object({after:z.coerce.number().int().nonnegative()}).strict()}),
 contract('fileSync.ack','POST','/api/files/sync/bindings/:id/ack',{params:uuidParams,body:z.object({cursor:z.number().int().nonnegative(),generation:z.number().int().positive()}).strict(),mutation:'idempotent',receiptOwner:'domain'}),
 contract('fileSync.prepare','POST','/api/files/sync/bindings/:id/uploads',{params:uuidParams,body:syncFileManifest,mutation:'idempotent',receiptOwner:'domain',timeoutMs:120000}),
 contract('fileSync.block','PUT','/api/files/sync/bindings/:id/uploads/:uploadId/blocks/:index',{params:upload.extend({index:z.coerce.number().int().nonnegative().max(4095)}),query:z.object({name:z.string().max(3000).optional(),mime:z.string().max(100).optional(),uploadId:z.string().uuid().optional()}).strict(),bodyKind:'binary',bodyLimit:SYNC_BLOCK_BYTES,mutation:'idempotent',receiptOwner:'domain'}),
 contract('fileSync.uploadStatus','GET','/api/files/sync/bindings/:id/uploads/:uploadId',{params:upload}),
 contract('fileSync.commit','POST','/api/files/sync/bindings/:id/uploads/:uploadId/commit',{params:upload,body:z.object({requestId:z.string().uuid()}).strict(),...receipt,timeoutMs:120000}),
 contract('fileSync.delete','POST','/api/files/sync/bindings/:id/delete',{params:uuidParams,body:syncDelete,...receipt}),
 contract('fileSync.manifest','GET','/api/files/sync/bindings/:id/files/:fileId/manifest',{params:file,query:revision,timeoutMs:120000}),
 contract('fileSync.readBlock','GET','/api/files/sync/bindings/:id/files/:fileId/blocks/:index',{params:file.extend({index:z.coerce.number().int().nonnegative().max(4095)}),query:revision,responseKind:'file'}),
 contract('fileSync.resolve','POST','/api/files/sync/conflicts/:id/resolve',{params:uuidParams,body:z.object({requestId:z.string().uuid()}).strict(),...receipt}),
];
