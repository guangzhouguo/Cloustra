import {z} from 'zod';
import {CLIPBOARD_TEXT_LIMIT,BOARD_BYTES,BOARD_COUNT} from '../clipboard.js';
import {contract,noFields,uuidParams} from './contracts.js';

export const clipboardReadBody=noFields;
export const clipboardWriteBody=z.object({text:z.string().min(1).max(CLIPBOARD_TEXT_LIMIT)}).strict();
// JSON escaping can expand otherwise valid 256 KiB plain text sixfold.
export const CLIPBOARD_JSON_LIMIT=2*1024*1024;
const board='/api/clipboard/board';
// This is a precondition, never a client-selected storage location.
export const boardScope=z.string().regex(/^[a-f0-9]{64}-(0|[1-9][0-9]{0,14})$/);
const scope=boardScope.optional();
export const boardText=z.object({scope,requestId:z.string().uuid(),text:z.string().min(1).max(CLIPBOARD_TEXT_LIMIT)}).strict();
export const boardRemove=z.object({scope,ids:z.array(z.string().uuid()).min(1).max(BOARD_COUNT)}).strict();
export const boardList=z.object({revision:z.string().uuid().optional()}).strict();
export const CLIPBOARD_CONTRACTS=[
 contract('clipboard.board','POST',board,{body:boardList,mutation:'read',receiptOwner:'none'}),
 contract('clipboard.boardText','POST',board+'/text',{body:boardText,bodyLimit:CLIPBOARD_JSON_LIMIT,mutation:'receipt',receiptOwner:'domain'}),
 contract('clipboard.boardRemove','POST',board+'/remove',{body:boardRemove,mutation:'idempotent',receiptOwner:'none'}),
 contract('clipboard.boardUpload','POST',board+'/upload',{bodyKind:'binary',bodyLimit:BOARD_BYTES,mutation:'receipt',receiptOwner:'domain',timeoutMs:120000,
  // A batch keeps its identity across retries. The transfer service independently
  // assigns an uploadId once its local admission journal accepts the payload.
  query:z.object({scope,requestId:z.string().uuid(),uploadId:z.string().uuid().optional(),name:z.string().max(255).optional(),mime:z.string().max(100).optional()}).strict()}),
 contract('clipboard.boardFile','POST',board+'/items/:id',{body:z.object({scope}).strict(),params:uuidParams,responseKind:'file',mutation:'read',receiptOwner:'none',timeoutMs:120000}),
 contract('clipboard.status','GET','/api/clipboard/status'),
 // POST keeps content access behind explicit UI intent and CSRF. Reads never
 // persist content or a result reference and are never automatically replayed.
 contract('clipboard.read','POST','/api/clipboard/read',{body:clipboardReadBody,bodyLimit:CLIPBOARD_JSON_LIMIT,mutation:'non-replayable',receiptOwner:'none'}),
 contract('clipboard.write','POST','/api/clipboard/write',{body:clipboardWriteBody,bodyLimit:CLIPBOARD_JSON_LIMIT,mutation:'non-replayable',receiptOwner:'ledger'}),
];
