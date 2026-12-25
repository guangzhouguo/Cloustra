import {z} from 'zod';
import {businessCommandSchema} from './direct-business-protocol.js';
import {transferHashSchema} from './remote/transfers.js';
export const SESSION_FILE_PROTOCOL='butler-files-v1';
export const SESSION_FILE_RANGE_PROTOCOL='butler-files-v2';
export const SESSION_FILE_BINARY_PROTOCOL='butler-files-v3';
// A tail can wait behind a full range: budget the entire two-range window.
export const FILE_UPLOAD_WINDOW_BLOCKS=2*1048576/65536;
export const FILE_REQUEST_BYTES=2*1024*1024,FILE_RESPONSE_BYTES=2*1024*1024;
export const fileCommandSchema=z.union([
 businessCommandSchema.refine(value=>value.kind!=='call','File commands only'),
 z.object({kind:z.literal('upload-write-range'),id:z.string().uuid(),index:z.number().int().min(0),bytes:z.string().max(1398104).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),sha256:transferHashSchema}).strict(),
 z.object({kind:z.literal('upload-write'),id:z.string().uuid(),index:z.number().int().min(0),bytes:z.string().max(87384).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),sha256:transferHashSchema}).strict(),
]);
export type FileCommand=z.infer<typeof fileCommandSchema>;
export const fileRequestSchema=z.object({type:z.literal('file.request'),id:z.string().uuid(),csrfToken:z.string().min(1).max(256),command:fileCommandSchema}).strict();
export const fileBinaryRequestSchema=fileRequestSchema.extend({command:z.object({kind:z.literal('upload-write-range'),id:z.string().uuid(),index:z.number().int().min(0),sha256:transferHashSchema}).strict()}).strict();
export const fileResultSchema=z.object({type:z.literal('file.result'),id:z.string().uuid(),status:z.number().int().min(200).max(599),body:z.unknown().optional()}).strict();
export const fileReadySchema=z.object({type:z.literal('file.ready'),version:z.literal(1),uploadRanges:z.literal(true).optional(),binaryFiles:z.literal(true).optional()}).strict();
export const fileBlockSchema=z.object({index:z.number().int().min(0),offset:z.number().int().min(0),bytes:z.string().max(1398104),sha256:transferHashSchema}).strict();
export const fileBinaryResultSchema=fileResultSchema.extend({status:z.literal(200),body:fileBlockSchema.omit({bytes:true})}).strict();
