import {z} from 'zod';
import {SESSION_SYNC_OPERATIONS} from './session-sync-socket.js';
export const connectionDiagnosticSchema=z.object({
 event:z.enum(['socket-open','socket-close','handshake-timeout','heartbeat-timeout','read-timeout','heartbeat-rtt','cloud-probe']),
 operation:z.enum(SESSION_SYNC_OPERATIONS).optional(),
 clientId:z.string().uuid().optional(),connectionId:z.string().uuid().optional(),
 clientKind:z.enum(['phone','tablet','computer','unknown']).optional(),
 outcome:z.enum(['ok','failed','timeout','unsupported']).optional(),status:z.number().int().min(100).max(599).optional(),
 code:z.number().int().min(0).max(4999).optional(),
 elapsedMs:z.number().int().min(0).max(86400000).optional(),
 transport:z.enum(['websocket','https','direct']).optional(),observedAt:z.string().max(30).datetime().optional(),
 online:z.boolean().optional(),visibility:z.enum(['visible','hidden']).optional(),
}).strict();
export const connectionDiagnosticFrame=z.object({type:z.literal('connection.diagnostic'),csrfToken:z.string().min(1).max(256),records:z.array(connectionDiagnosticSchema).min(1).max(16)}).strict();
export type ConnectionDiagnostic= z.infer<typeof connectionDiagnosticSchema>;
export const hostConnectionDiagnosticSchema=z.object({
 event:z.literal('sync-read'),operation:z.enum(SESSION_SYNC_OPERATIONS),requestId:z.string().uuid(),
 elapsedMs:z.number().int().min(0).max(86400000),executionMs:z.number().int().min(0).max(86400000),sendMs:z.number().int().min(0).max(86400000),
 status:z.number().int().min(100).max(599).optional(),outcome:z.enum(['ok','failed','cancelled']),bufferedBytes:z.number().int().min(0).max(1073741824),
}).strict();
export type HostConnectionDiagnostic=z.infer<typeof hostConnectionDiagnosticSchema>;
