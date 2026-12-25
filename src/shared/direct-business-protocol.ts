import {z} from 'zod';
import {directByteLength,directIdSchema} from './direct-protocol.js';
import {validateRemoteCall,remoteContract} from './remote/registry.js';
import {uploadMetadataSchema,transferHashSchema} from './remote/transfers.js';
import {decodeBinaryFrame} from './direct-binary-frames.js';
export const BUSINESS_VERSION='direct-business-v2' as const;
export const BUSINESS_CHANNELS={control:{label:'butler-control-v2',id:0},interaction:{label:'butler-interaction-v2',id:1},bulk:{label:'butler-bulk-v2',id:2}} as const;
export type BusinessChannel=keyof typeof BUSINESS_CHANNELS;
export type BusinessFrame=string|Uint8Array;
export const BUSINESS_LIMITS={frameBytes:16384,calls:8,transfers:2,peerBytes:16*1024*1024,instanceBytes:128*1024*1024,initialCredit:256*1024,maxCredit:1024*1024,leaseMs:300000,renewMs:120000,jsonBytes:8*1024*1024,blockBytes:65536} as const;
export const businessFrameLimitSchema=z.number().int().min(1024).max(16384);
export const businessStreamIdSchema=z.number().int().min(1).max(0xffffffff);
export const businessCapabilitiesSchema=z.object({version:z.literal(BUSINESS_VERSION),json:z.boolean(),files:z.boolean(),events:z.boolean(),access:z.boolean(),verification:z.boolean(),nativeNetwork:z.boolean().optional(),downloadRanges:z.boolean().optional(),uploadRanges:z.boolean().optional()}).strict();
export type BusinessCapabilities=z.infer<typeof businessCapabilitiesSchema>;
const base={version:z.literal(BUSINESS_VERSION),peerEpoch:directIdSchema};
// Explicit schemas keep credentials, local paths and HTTP headers out of wire envelopes.
export const businessControlSchema=z.discriminatedUnion('type',[
 z.object({...base,type:z.literal('authorize'),directoryEvents:z.literal(true).optional(),grant:z.string().regex(/^[A-Za-z0-9_-]{43}$/),maxFrameBytes:businessFrameLimitSchema,nativeNetwork:z.literal(true).optional(),downloadRanges:z.literal(true).optional(),uploadRanges:z.literal(true).optional()}).strict(),
 z.object({...base,type:z.literal('authorized'),leaseExpiresAt:z.number().int().nonnegative(),maxFrameBytes:businessFrameLimitSchema,capabilities:businessCapabilitiesSchema}).strict(),
 ...(['ping','pong'] as const).map(type=>z.object({...base,type:z.literal(type),nonce:directIdSchema}).strict()),
 ...(['renew','access','logout','logout-ack'] as const).map(type=>z.object({...base,type:z.literal(type),id:directIdSchema}).strict()),
 z.object({...base,type:z.literal('renewed'),id:directIdSchema,leaseExpiresAt:z.number().int().nonnegative()}).strict(),
 z.object({...base,type:z.literal('access-state'),id:directIdSchema,paired:z.literal(true),mode:z.literal('public'),enabled:z.literal(true)}).strict(),
 z.object({...base,type:z.literal('logged-out'),id:directIdSchema}).strict(),
 // Stream IDs are local to a direction/channel; cancellation must never alias the opposite direction.
 z.object({...base,type:z.literal('cancel'),callId:directIdSchema,requestStreamId:businessStreamIdSchema.optional(),uploadStreamId:businessStreamIdSchema.optional(),downloadStreamId:businessStreamIdSchema.optional()}).strict(),
 z.object({...base,type:z.literal('stream-open'),streamId:businessStreamIdSchema,callId:directIdSchema,id:directIdSchema,index:z.number().int().nonnegative(),size:z.number().int().min(1).max(1048576),sha256:transferHashSchema}).strict(),
 z.object({...base,type:z.literal('credit'),streamId:businessStreamIdSchema,offset:z.number().int().nonnegative(),bytes:z.number().int().min(0).max(1048576)}).strict(),
]);
export type BusinessControl=z.infer<typeof businessControlSchema>;
const callSchema=z.unknown().transform((v,ctx)=>{try{return validateRemoteCall(v);}catch{ctx.addIssue({code:'custom',message:'Invalid remote call'});return z.NEVER;}});
export const businessCommandSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('call'),call:callSchema}).strict(),
 z.object({kind:z.literal('upload-create'),metadata:uploadMetadataSchema}).strict(),
 ...(['upload-status','upload-complete','transfer-release'] as const).map(kind=>z.object({kind:z.literal(kind),id:directIdSchema}).strict()),
 z.object({kind:z.literal('download-open'),call:callSchema.refine(call=>remoteContract(call.operation)?.responseKind==='file'&&remoteContract(call.operation)?.mutation==='read')}).strict(),
 z.object({kind:z.literal('download-read'),id:directIdSchema,index:z.number().int().nonnegative()}).strict(),
 z.object({kind:z.literal('download-read-range'),id:directIdSchema,index:z.number().int().nonnegative()}).strict(),
]);
export type BusinessCommand=z.infer<typeof businessCommandSchema>;
export const businessRequestSchema=z.object({...base,callId:directIdSchema,command:businessCommandSchema}).strict();
export const businessResponseSchema=z.object({...base,callId:directIdSchema,status:z.number().int().min(100).max(599),body:z.unknown()}).strict();
export const businessEventSchema=z.object({...base,type:z.literal('event'),event:z.discriminatedUnion('type',[
 z.object({type:z.literal('directory.changed')}).strict(),z.object({type:z.literal('state.changed')}).strict(),z.object({type:z.literal('heartbeat')}).strict(),z.object({type:z.literal('session.changed'),app:z.literal('codex'),threadId:directIdSchema.optional()}).strict(),z.object({type:z.literal('documents.changed'),threadId:directIdSchema.optional()}).strict(),
])}).strict();
export function parseBusinessFrame(channel:BusinessChannel,frame:BusinessFrame,max:number=BUSINESS_LIMITS.frameBytes):BusinessControl|ReturnType<typeof decodeBinaryFrame>{
 if(channel==='control'){
  if(typeof frame!=='string'||directByteLength(frame)>max)throw Error('business-control-frame');return businessControlSchema.parse(JSON.parse(frame));
 }
 if(!(frame instanceof Uint8Array))throw Error('business-binary-required');
 const parsed=decodeBinaryFrame(frame,max);if(channel==='bulk'?!['stream','verification','json','browser','network'].includes(parsed.kind):!['json','verification','browser'].includes(parsed.kind))throw Error('business-channel-kind');return parsed;
}
export function encodeBusinessControl(control:BusinessControl,max:number=BUSINESS_LIMITS.frameBytes):string{const frame=JSON.stringify(businessControlSchema.parse(control));parseBusinessFrame('control',frame,max);return frame;}
