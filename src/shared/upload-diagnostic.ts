import {z} from 'zod';
const MAX_BYTES=100*1024*1024,MAX_ELAPSED_MS=24*60*60*1000;
const uuid = z.string().uuid();
export const uploadDiagnosticSchema = z.object({
  id: uuid,
  stage: z.enum(['read-start', 'read-complete', 'read-failed', 'upload-start', 'upload-complete', 'upload-failed']),
  bytes: z.number().int().min(0).max(MAX_BYTES),
  mime: z.string().max(100).regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i).optional(),
  elapsedMs: z.number().int().min(0).max(MAX_ELAPSED_MS).optional(),
  code: z.enum(['FILE_READ', 'FILE_TRUNCATED', 'NETWORK', 'HTTP', 'RESPONSE', 'TIMEOUT', 'AUTH', 'CANCELLED', 'UNKNOWN']).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  clientBuild: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional(),
  online: z.boolean().optional(),
  visibility: z.enum(['visible', 'hidden']).optional(),
  transport: z.enum(['xhr', 'fetch', 'websocket', 'https', 'direct']).optional(),
  phase: z.enum(['queued', 'reading', 'uploading', 'processing', 'recovering']).optional(),
  lastLoaded: z.number().int().min(0).max(MAX_BYTES).optional(),
}).strict();
