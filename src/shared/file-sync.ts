import {z} from 'zod';
import {libraryName} from './host-library.js';

export const SYNC_PROTOCOL=1;
export const SYNC_BLOCK_BYTES=1024*1024;
export const SYNC_FILE_LIMIT=4*1024**3;
export const syncHash=z.string().regex(/^[a-f0-9]{64}$/);
export const syncPath=z.string().min(1).max(2048).refine(path=>path.split('/').length<=32&&path.split('/').every(part=>libraryName.safeParse(part).success&&!/[<>"|?*]/.test(part)&&!/[. ]$/.test(part)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),'请选择跨平台可用的普通文件路径。');
export const syncMode=z.enum(['backup','two-way']);
export const syncPlatform=z.enum(['linux','windows','macos','ios','android']);
export const syncSource=z.enum(['folder','photos','app-backup']);
export const syncHistory=z.object({keepVersions:z.number().int().min(1).max(1000).default(5),maxAgeDays:z.number().int().min(0).max(36500).default(0),staggered:z.boolean().default(false)}).strict();
export const createSyncBinding=z.object({requestId:z.string().uuid(),deviceId:z.string().uuid(),deviceSecret:z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),name:libraryName,platform:syncPlatform,source:syncSource.default('folder'),mode:syncMode,rootId:z.string().uuid().optional(),history:syncHistory.default({keepVersions:5,maxAgeDays:0,staggered:false})}).strict().refine(v=>v.source==='folder'||v.mode==='backup','相册和应用备份使用单向备份。');
export const changeSyncBinding=z.object({requestId:z.string().uuid(),paused:z.boolean().optional(),mode:syncMode.optional(),resetBaseline:z.boolean().optional(),history:syncHistory.optional()}).strict().refine(v=>!v.mode||v.resetBaseline===true,'切换模式需要重新核对基线，不能传播历史删除。');
export const syncFileManifest=z.object({requestId:z.string().uuid(),fileId:z.string().uuid().optional(),baseRevision:z.number().int().positive().optional(),path:syncPath,size:z.number().int().min(0).max(SYNC_FILE_LIMIT),sha256:syncHash,blocks:z.array(syncHash).max(4096)}).strict().refine(v=>v.blocks.length===Math.ceil(v.size/SYNC_BLOCK_BYTES),'内容块数量不正确。').refine(v=>!!v.fileId===!!v.baseRevision,'更新文件需要基线版本。');
export const syncDelete=z.object({requestId:z.string().uuid(),fileId:z.string().uuid(),baseRevision:z.number().int().positive()}).strict();
export interface SyncBinding {id:string;deviceId:string;name:string;platform:z.infer<typeof syncPlatform>;source:z.infer<typeof syncSource>;mode:z.infer<typeof syncMode>;rootId:string;paused:boolean;generation:number;cursor:number;lastSyncAt:string|null;history:z.infer<typeof syncHistory>}
export interface SyncFile {id:string;path:string;revision:number;sha256:string;size:number;kind:'file'|'folder'}
export interface SyncSnapshot {protocol:1;cursor:number;generation:number;mode:'backup'|'two-way';files:SyncFile[];removedIds:string[];complete:true}
export interface SyncPrepared {uploadId:string;missing:number[];reusedBytes:number;blockBytes:number}
export interface SyncCommit {file:SyncFile;conflict:boolean;conflictId?:string}
export interface SyncConflict {id:string;bindingId:string;fileId:string;copyId:string|null;kind:'content'|'delete';createdAt:string;resolvedAt:string|null}
export type SyncManifest=z.infer<typeof syncFileManifest>;
export type SyncHistory=z.infer<typeof syncHistory>;
export const syncFileResponse=z.object({id:z.string().uuid(),path:syncPath,revision:z.number().int().positive(),sha256:z.union([syncHash,z.literal('')]),size:z.number().int().min(0).max(SYNC_FILE_LIMIT),kind:z.enum(['file','folder'])}).strict().refine(v=>v.kind==='folder'||syncHash.safeParse(v.sha256).success);
export const syncSnapshotResponse=z.object({protocol:z.literal(1),cursor:z.number().int().nonnegative(),generation:z.number().int().positive(),mode:syncMode,files:z.array(syncFileResponse).max(10000),removedIds:z.array(z.string().uuid()).max(100000),complete:z.literal(true)}).strict().refine(v=>new Set(v.files.map(f=>f.id)).size===v.files.length,'主机文件清单含重复编号。');
export const syncCommitResponse=z.object({file:syncFileResponse,conflict:z.boolean(),conflictId:z.string().uuid().optional()}).strict();
export const syncPreparedResponse=z.object({uploadId:z.string().uuid(),missing:z.array(z.number().int().min(0).max(4095)).max(4096),reusedBytes:z.number().int().nonnegative().max(SYNC_FILE_LIMIT),blockBytes:z.literal(SYNC_BLOCK_BYTES),result:syncCommitResponse.optional()}).strict();
export const localSyncTask=z.object({requestId:z.string().uuid(),name:libraryName,sourcePath:z.string().min(1).max(4096),mode:syncMode,source:z.enum(['folder','app-backup']).default('folder'),remoteUrl:z.string().url().max(4096),targetName:z.string().max(180),rootId:z.string().uuid().optional(),accountId:z.string().uuid().optional(),credentials:z.object({cookie:z.string().max(1000).regex(/^(?:__Host-(?:butler-(?:public|session)|cloustra-account)=[A-Za-z0-9_-]{43})(?:; __Host-(?:butler-(?:public|session)|cloustra-account)=[A-Za-z0-9_-]{43})*$|^$/),csrfToken:z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/)}).strict(),history:syncHistory.default({keepVersions:5,maxAgeDays:0,staggered:false})}).strict().refine(v=>v.source!=='app-backup'||v.mode==='backup','应用备份使用单向备份。');
export const localSyncUpdate=z.object({requestId:z.string().uuid(),paused:z.boolean().optional(),runNow:z.boolean().optional(),mode:syncMode.optional(),resetBaseline:z.boolean().optional(),history:syncHistory.optional()}).strict().refine(v=>!v.mode||v.resetBaseline===true,'切换模式需要重新核对已有文件。');
export interface LocalSyncTask {id:string;name:string;sourcePath:string;mode:'backup'|'two-way';source:'folder'|'app-backup';remoteUrl:string;targetName:string;bindingId:string;history:SyncHistory;paused:boolean;state:'idle'|'running'|'paused'|'error';lastSyncAt:string|null;error:string|null;stats:{uploaded:number;downloaded:number;recycled:number;conflicts:number;transferredBytes:number;reusedBytes:number;files:number}|null}

export const syncDeviceRebind=z.object({requestId:z.string().uuid(),deviceId:z.string().uuid(),deviceSecret:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict();
export const localSyncReauthorize=z.object({requestId:z.string().uuid(),credentials:z.object({cookie:z.string().max(1000).regex(/^(?:__Host-(?:butler-(?:public|session)|cloustra-account)=[A-Za-z0-9_-]{43})(?:; __Host-(?:butler-(?:public|session)|cloustra-account)=[A-Za-z0-9_-]{43})*$|^$/),csrfToken:z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/)}).strict(),accountId:z.string().uuid().optional()}).strict();
