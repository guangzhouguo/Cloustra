import {UW_ARTIFACT_READ_MS} from './uw.js';
import {z} from 'zod';
import type {RemoteCall} from './remote/contracts.js';
/** Audited reads only: never expose arbitrary routes or mutation authority. */
export const SESSION_SYNC_OPERATIONS=[
 'core.bootstrap','core.messages','core.health','core.system','core.apps','core.sessions','core.session','core.legacySessions','core.legacySession',
 'codex.bridge','codex.activation','codex.sidebar','codex.history','codex.sync','codex.deliveries','codex.interactions','codex.queue','codex.settings','codex.agentSettings','codex.account','codex.projects',
 'documents.getCodexSessionsByIdArtifacts','documents.getCodexSessionsById',
 'documents.getCodexSessionsByThreadIdDocumentsLibrary','documents.getCodexSessionsByThreadIdDocuments',
 'documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocId','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdText','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdPageSizes','documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdPagesByPage',
 'documents.getCodexSessionsByThreadIdDocumentsByDocId','documents.getCodexSessionsByThreadIdDocumentsByDocIdBackgroundPageSizes','documents.getCodexSessionsByThreadIdDocumentsByDocIdBackgroundPagesByPage','documents.getCodexSessionsByThreadIdDocumentsByDocIdText','documents.getCodexSessionsByThreadIdDocumentsByDocIdPageSizes','documents.getCodexSessionsByThreadIdDocumentsByDocIdPagesByPage','documents.getCodexSessionsByThreadIdDocumentsByDocIdContent',
 'workspace.directory','workspace.session','workspace.sync','workspace.history',
] as const;
export function sessionSyncTimeoutMs(operation:string):number {
 return operation==='documents.getCodexSessionsByIdArtifacts'?UW_ARTIFACT_READ_MS:15_000;
}
export const SYNC_REQUEST_BYTES=16384,SYNC_RESULT_BYTES=8*1024*1024,SYNC_CHUNK_CHARS=8192;
const fields=z.record(z.string().max(100),z.string().max(12000));
export const syncReadSchema=z.object({type:z.literal('sync.read'),id:z.string().uuid(),csrfToken:z.string().min(1).max(256),call:z.object({operation:z.enum(SESSION_SYNC_OPERATIONS),params:fields,query:fields}).strict()}).strict();
export const syncCancelSchema=z.object({type:z.literal('sync.cancel'),id:z.string().uuid()}).strict();
export const syncTransportSchema=z.object({type:z.literal('sync.transport'),version:z.literal(1),operations:z.array(z.string()).max(100),files:z.boolean().optional()}).strict();
export const syncChunkSchema=z.object({type:z.literal('sync.result'),id:z.string().uuid(),operation:z.string(),index:z.number().int().min(0).max(16384),done:z.boolean(),data:z.string().max(SYNC_CHUNK_CHARS)}).strict();
export const syncResultSchema=z.object({status:z.number().int().min(200).max(599),body:z.unknown().optional()}).strict();
export function supportsSessionSync(call:RemoteCall):boolean{return (SESSION_SYNC_OPERATIONS as readonly string[]).includes(call.operation)&&call.body===undefined&&call.requestId===undefined;}
