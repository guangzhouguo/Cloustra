import {z} from 'zod';
export const controlAction=z.enum(['personal-link','personal-unlink','personal-challenge','pause','provision-challenge','provision-save','remove','agent','request','execute','decide','revoke','approve-device','revoke-device']);
export type ControlAction=z.infer<typeof controlAction>;
export const delegatedOperation=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('ssh'),command:z.string().min(1).max(8192).refine(v=>!v.includes('\0'))}).strict(),
 z.object({kind:z.literal('api'),operation:z.enum(['github-issues','deepseek-models'])}).strict(),
]);
export const delegationRequest=z.object({credentialId:z.string().uuid(),projectId:z.string().uuid(),sessionId:z.string().uuid(),operation:delegatedOperation}).strict();
export type DelegationRequest=z.infer<typeof delegationRequest>;
export interface ControlDevice {id:string;name:string;role:'manager'|'executor';fingerprint:string;status:'pending'|'trusted'|'revoked';createdAt:string}
export const personalReference=z.object({id:z.string().regex(/^[0-9a-f]{64}$/),revision:z.string().uuid()}).strict();
export type PersonalReference=z.infer<typeof personalReference>;
export interface ControlRequest extends DelegationRequest {personal?:PersonalReference;id:string;deviceId:string;deviceName:string;credentialName:string;status:'pending'|'approved'|'denied'|'revoked'|'expired';createdAt:string;expiresAt:number;grantExpiresAt:number|null;remaining:number|null}
export interface ControlAudit {id:string;at:string;deviceId:string;credentialId:string|null;action:string;outcome:string;projectId:string|null;sessionId:string|null}
export interface ControlCatalog {version:1;personalDelegation?:true;keeperVerified?:true;keeperDigest?:string;paused?:boolean;hostId:string;hostPublicKey:string;hostFingerprint:string;local:boolean;device:ControlDevice|null;devices:ControlDevice[];requests:ControlRequest[];audit:ControlAudit[]}
export interface ControlChallenge {nonce:string;deviceId:string;action:ControlAction;digest:string;expiresAt:number;hostId:string;signature:string}
export interface ControlProof {challenge:ControlChallenge;signature:string}
export const challengeMessage=(c:Omit<ControlChallenge,'signature'>|ControlChallenge)=>JSON.stringify({nonce:c.nonce,deviceId:c.deviceId,action:c.action,digest:c.digest,expiresAt:c.expiresAt,hostId:c.hostId});
