import {z} from 'zod';
import {mspaceQueryFields} from '../file-manager.js';
import {contract,uuidParams,noFields} from './contracts.js';
import {LIBRARY_UPLOAD_LIMIT,libraryQuery,libraryAction,libraryUploadQuery,libraryImport,libraryReferenceQuery,libraryAttach,libraryDraft,bookmarkReference,centerFields,fileUse} from '../host-library.js';
const revision=z.object({revision:z.coerce.number().int().positive()}).strict();
export const HOST_LIBRARY_CONTRACTS=[
 contract('files.list','GET','/api/files',{query:libraryQuery}),
 contract('files.sources','GET','/api/files/sources'),
 contract('files.sessions','GET','/api/files/sessions',{query:z.object({...mspaceQueryFields,...centerFields,inspect:libraryReferenceQuery.shape.id.optional(),q:z.string().max(200).default(''),offset:z.coerce.number().int().nonnegative().max(1000000).default(0)}).strict()}),
 contract('files.sessionDownload','GET','/api/files/session-download',{query:libraryReferenceQuery,responseKind:'file'}),
 contract('files.bookmark','POST','/api/files/bookmark',{body:bookmarkReference,mutation:'receipt',receiptOwner:'domain'}),
 contract('files.used','POST','/api/files/used',{body:fileUse,mutation:'receipt',receiptOwner:'domain'}),
 contract('files.space','POST','/api/files/space',{body:libraryDraft,mutation:'receipt',receiptOwner:'domain',timeoutMs:120000}),
 contract('files.draft','POST','/api/files/draft',{body:libraryDraft,mutation:'receipt',receiptOwner:'domain',timeoutMs:120000}),
 contract('files.action','POST','/api/files/actions',{body:libraryAction,mutation:'receipt',receiptOwner:'domain'}),
 contract('files.import','POST','/api/files/import',{body:libraryImport,mutation:'receipt',receiptOwner:'domain',timeoutMs:120000}),
 contract('files.upload','POST','/api/files/upload',{query:libraryUploadQuery,bodyKind:'binary',bodyLimit:LIBRARY_UPLOAD_LIMIT,mutation:'receipt',receiptOwner:'domain',timeoutMs:120000}),
 contract('files.attach','POST','/api/files/:id/session',{params:uuidParams,body:libraryAttach,mutation:'receipt',receiptOwner:'domain',timeoutMs:120000}),
 contract('files.preview','GET','/api/files/:id/preview',{params:uuidParams,query:revision}),
 contract('files.download','GET','/api/files/:id/download',{params:uuidParams,query:revision,responseKind:'file'}),
 contract('files.history','GET','/api/files/:id/history',{params:uuidParams}),
 contract('files.entry','GET','/api/files/:id',{params:uuidParams,query:noFields}),
];
