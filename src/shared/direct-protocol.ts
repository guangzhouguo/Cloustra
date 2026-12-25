import {steerTargetSchema,zcodeTurnSettingsSchema} from './agent-connection.js';
import {isManagedSessionAgent,type ManagedSessionAgent} from './agent-workspace.js';
import { z } from 'zod';
import {CODEX_RECENT_LIMIT} from './session-sync.js';

export const DIRECT_TOO_LARGE_CODE='DIRECT_RESPONSE_TOO_LARGE' as const;
export const DIRECT_TOO_LARGE_READ='响应超过直连 8 MiB 上限，请手动切换云端后读取。';
export const DIRECT_TOO_LARGE_WRITE='发送请求已交给主机处理，但回执超过直连 8 MiB 上限；发送结果待核对，请手动切换云端核对原消息，勿重复发送。';
export const DIRECT_VERSION = 'direct-session-v1' as const;
export const DIRECT_OPERATIONS = ['bootstrap', 'sessions', 'sidebar', 'bridge', 'session', 'history', 'sync', 'deliveries', 'send'] as const;
export const DIRECT_CHANNELS = { control: { label: 'butler-control-v1', id: 0 }, data: { label: 'butler-data-v1', id: 1 } } as const;
export type DirectChannel = keyof typeof DIRECT_CHANNELS;
export const DIRECT_LIMITS = { frameBytes: 16 * 1024, requestBytes: 512 * 1024, responseBytes: 8 * 1024 * 1024, calls: 8, peerBytes: 16 * 1024 * 1024, workerBytes: 3 * 1024 * 1024, ipcBytes: 512 * 1024, dataHigh: 1024 * 1024, dataLow: 256 * 1024, controlHigh: 64 * 1024, candidates: 64, candidateBytes: 2048, sdpBytes: 64 * 1024, peers: 8 } as const;
export const directByteLength = (value: string): number => new TextEncoder().encode(value).byteLength;
const boundedString = (bytes: number) => z.string().max(bytes).refine(value => directByteLength(value) <= bytes);
export const directIdSchema = z.string().uuid();
export const directStunServerSchema = z.string().max(300).refine(value => {
  // STUN URI (RFC7064), deliberately excluding userinfo, paths, queries and TURN.
  const match = /^stun:(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?)(?::([0-9]{1,5}))?$/.exec(value);
  if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return false;
  try { const url = new URL(`http://${match[1]}${match[2] ? `:${match[2]}` : ''}`); return !!url.hostname; } catch { return false; }
});
export const directStunServersSchema = z.array(directStunServerSchema).max(8);
export const directConfigSchema = z.object({ enabled: z.boolean(), stunServers: directStunServersSchema }).strict();
export type DirectConfig = z.infer<typeof directConfigSchema>;
export interface DirectCapabilities { directoryEvents?:boolean; uploadRanges?:boolean; downloadRanges?:boolean; business?:import('./direct-business-protocol.js').BusinessCapabilities; enabled: boolean; version: typeof DIRECT_VERSION; operations: readonly (typeof DIRECT_OPERATIONS)[number][]; stunServers: string[]; reason?: string }

const limit = z.coerce.number().int().min(1).max(200);
export const directSessionsQuerySchema = z.object({ search: z.string().max(200).optional(), offset: z.coerce.number().int().min(0).max(100000).default(0), limit: limit.default(30), archived: z.enum(['true', 'false', 'all']).optional() }).strict();
export const directSidebarQuerySchema = z.object({ pages:z.literal('true').optional(), cursor:z.string().max(1024).regex(/^[A-Za-z0-9_-]+$/).optional(), search: z.string().max(200).optional(), archived: z.enum(['true', 'false', 'all']).default('false') }).strict();
export const directSessionQuerySchema = z.object({ limit: limit.optional() }).strict();
const historyKey=z.string().min(1).max(1024).regex(/^[^\u0000-\u001f\u007f]+$/);
export const directHistoryQuerySchema = z.union([
  z.object({ before: z.string().min(1).max(8192).optional(), limit: limit.default(100) }).strict(),
  z.object({ turnId:historyKey, itemId:historyKey, imageId:z.string().regex(/^[a-f0-9]{32}$/) }).strict(),
]);
export const directSyncQuerySchema = z.object({ limit: limit.default(CODEX_RECENT_LIMIT), cursor: z.string().min(1).max(200).optional() }).strict();
export const directDeliveriesQuerySchema = z.object({ pages:z.literal('true').optional(),cursor:z.string().max(1024).regex(/^[A-Za-z0-9_-]+$/).optional(),requestIds: z.string().max(8000).transform(value => value.split(',')).pipe(z.array(directIdSchema).max(200)).optional() }).strict();
// Keep the existing envelope and native requests unchanged. Only a registered
// workspace driver may opt in to a per-message model.
export const directSendSchema = z.object({
  agent:z.custom<ManagedSessionAgent>(value=>typeof value==='string'&&isManagedSessionAgent(value)).optional(),
  zcodeSettings:zcodeTurnSettingsSchema.optional(),
  steerTarget:steerTargetSchema.optional(),
  model:z.string().min(1).max(512).optional(), requestId: directIdSchema, text: z.string().max(50000), attachmentIds: z.array(directIdSchema).max(10).refine(ids => new Set(ids).size === ids.length).optional() }).strict()
  .refine(value=>!value.steerTarget||value.agent==='antigravity'&&value.model===undefined)
  .refine(value=>value.zcodeSettings===undefined||value.agent==='zcode'&&value.model===undefined)
  .refine(value=>value.model===undefined||value.agent!==undefined)
  .refine(value => value.text.trim().length > 0 || !!value.attachmentIds?.length);
export const directOperationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('bootstrap') }).strict(), z.object({ type: z.literal('bridge') }).strict(),
  z.object({ type: z.literal('sessions'), query: directSessionsQuerySchema }).strict(),
  z.object({ type: z.literal('sidebar'), query: directSidebarQuerySchema }).strict(),
  z.object({ type: z.literal('session'), sessionId: directIdSchema, query: directSessionQuerySchema }).strict(),
  z.object({ type: z.literal('history'), sessionId: directIdSchema, query: directHistoryQuerySchema }).strict(),
  z.object({ type: z.literal('sync'), sessionId: directIdSchema, query: directSyncQuerySchema }).strict(),
  z.object({ type: z.literal('deliveries'), sessionId: directIdSchema, query: directDeliveriesQuerySchema }).strict(),
  z.object({ type: z.literal('send'), sessionId: directIdSchema, request: directSendSchema }).strict(),
]);
/** Wire input uses HTTP query shapes. Parse once; deliveries normalizes a comma-separated string to UUID[]. */
export type DirectOperation = z.input<typeof directOperationSchema>;
export type ParsedDirectOperation = z.output<typeof directOperationSchema>;
export const directRequestSchema = z.object({ version: z.literal(DIRECT_VERSION), peerEpoch: directIdSchema, callId: directIdSchema, operation: directOperationSchema }).strict();
export type DirectRequest = z.input<typeof directRequestSchema>;
export type ParsedDirectRequest = z.output<typeof directRequestSchema>;
export const directResultSchema = z.object({ callId: directIdSchema, status: z.number().int().min(100).max(599), body: z.unknown() }).strict();
export type DirectResult = z.infer<typeof directResultSchema>;
export const directOfferSchema = z.object({ type: z.literal('offer'), sdp: boundedString(DIRECT_LIMITS.sdpBytes).refine(sdp => sdp.length > 0) }).strict();
export const directAnswerSchema = z.object({ type: z.literal('answer'), sdp: boundedString(DIRECT_LIMITS.sdpBytes).refine(sdp => sdp.length > 0) }).strict();
export const directCandidateSchema = z.object({ candidate: boundedString(DIRECT_LIMITS.candidateBytes).refine(value => /^candidate:[^\r\n]+/.test(value) && !/[\r\n]/.test(value)), sdpMid: z.string().min(1).max(64) }).strict();
export type DirectCandidate = z.infer<typeof directCandidateSchema>;
export const directCandidatesSchema = z.array(directCandidateSchema).max(DIRECT_LIMITS.candidates);
export const directSignalSchema = z.object({ candidates: directCandidatesSchema, complete: z.boolean() }).strict();
export const directCandidateTypeSchema = z.enum(['host', 'srflx', 'prflx', 'relay']);
export const directStateDetailsSchema = z.object({ iceState:z.enum(['new','checking','connected','completed','disconnected','failed','closed']).optional(),gatheringState:z.enum(['new','gathering','complete']).optional(),localCandidateType: directCandidateTypeSchema.optional(), remoteCandidateType: directCandidateTypeSchema.optional(), interactionOpen:z.boolean().optional(),bulkOpen:z.boolean().optional(),maxFrameBytes:z.number().int().min(1024).max(16384).optional(),controlOpen: z.boolean().optional(), dataOpen: z.boolean().optional(), reason: z.enum(['invalid-frame', 'invalid-channel', 'quota', 'native-error', 'closed', 'timeout']).optional() }).strict();
export type DirectStateDetails = z.infer<typeof directStateDetailsSchema>;
export const directPeerStateSchema = z.enum(['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed']);
export type DirectPeerState = z.infer<typeof directPeerStateSchema>;
export const directControlSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('authorize'), directoryEvents:z.literal(true).optional(), version: z.literal(DIRECT_VERSION), peerEpoch: directIdSchema, grant: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict(),
  z.object({ type: z.literal('authorized'), peerEpoch: directIdSchema, leaseExpiresAt: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('ready'), peerEpoch: directIdSchema }).strict(),
  z.object({ type: z.literal('ping'), peerEpoch: directIdSchema, nonce: directIdSchema }).strict(),
  z.object({ type: z.literal('pong'), peerEpoch: directIdSchema, nonce: directIdSchema }).strict(),
  z.object({ type: z.literal('cancel'), peerEpoch: directIdSchema, callId: directIdSchema }).strict(),
  z.object({ type: z.literal('error'), peerEpoch: directIdSchema, code: z.enum(['unauthorized', 'expired', 'invalid-request', 'too-large', 'busy', 'unavailable']) }).strict(),
]);
export type DirectControl = z.infer<typeof directControlSchema>;
export const directPayloadKindSchema = z.enum(['request', 'response', 'event']);
export type DirectPayloadKind = z.infer<typeof directPayloadKindSchema>;
export const directFrameSchema = z.object({ type: z.literal('chunk'), kind: directPayloadKindSchema, callId: directIdSchema, index: z.number().int().nonnegative(), count: z.number().int().min(1).max(1024), bytes: z.number().int().min(1).max(DIRECT_LIMITS.responseBytes), data: z.string().max(12288).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/) }).strict();
export type DirectFrame = z.infer<typeof directFrameSchema>;
export function parseDirectChannelFrame(channel: DirectChannel, frame: string): DirectFrame | DirectControl {
  if (directByteLength(frame) > DIRECT_LIMITS.frameBytes) throw new Error('direct-frame-too-large');
  const value: unknown = JSON.parse(frame);
  return channel === 'control' ? directControlSchema.parse(value) : directFrameSchema.parse(value);
}
export function encodeDirectControl(value: DirectControl): string { const frame = JSON.stringify(directControlSchema.parse(value)); parseDirectChannelFrame('control', frame); return frame; }

// HTTPS signaling accepts only transport data. Principal fields are server-owned.
export const directCreatePeerSchema = z.object({offer:directOfferSchema}).strict();
export const directRenewPeerSchema = z.object({}).strict();
export const directCreatedPeerSchema = z.object({peerId:directIdSchema,peerEpoch:directIdSchema,grant:z.string().regex(/^[A-Za-z0-9_-]{43}$/),grantExpiresAt:z.number().int().nonnegative(),leaseExpiresAt:z.number().int().nonnegative(),answer:directAnswerSchema}).strict();
export const directRenewedPeerSchema = z.object({leaseExpiresAt:z.number().int().nonnegative()}).strict();
