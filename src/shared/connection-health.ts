import {z} from 'zod';

export const HEARTBEAT_INTERVAL_MS=20000;
export const HEARTBEAT_QUIET_MS=60000;
export const HEARTBEAT_PROBE_MS=10000;
export type ConnectionHealth='connecting'|'healthy'|'probing'|'unreachable'|'suspended';
export const healthReadySchema=z.object({type:z.literal('health.ready'),version:z.literal(1)}).strict();
const shape={type:z.enum(['health.ping','health.pong']),id:z.string().min(1).max(64).regex(/^[a-zA-Z0-9-]+$/)};
export const hostHealthFrame=z.object(shape).strict();
export const clientHealthFrame=z.object({...shape,csrfToken:z.string().min(1).max(256)}).strict();
