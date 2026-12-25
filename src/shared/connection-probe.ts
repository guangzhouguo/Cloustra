import {z} from 'zod';
export const CONNECTION_PROBE_PATH='/_connection-probe';
export const connectionProbeResponseSchema=z.object({service:z.literal('cloustra-cloud-edge'),version:z.literal(1),nonce:z.string().uuid()}).strict();
