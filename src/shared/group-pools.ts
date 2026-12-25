/** Public metadata only: never put subscription credentials or task context in these DTOs. */
export interface SubscriptionPool {
 id:string;threadId:string;ownerAccountId:string;name:string;modelKey:string;provider:string;
 state:'open'|'paused'|'closed';revision:number;createdAt:number;
}
export interface AccountInferencePolicy {
 mode:'personal'|'group-pool';poolId:string|null;revision:number;state:'active'|'draining';
}
export interface PoolReadiness {ready:boolean;reasons:string[];capacity:number;inFlight:number}
export interface PoolListing {pools:Array<SubscriptionPool&{readiness:PoolReadiness}>;policy:AccountInferencePolicy;policyReadiness:{ready:boolean;reasons:string[]}}
/** Server-owned connector observations, never accepted from a browser request. */
export interface SubscriptionObservation {
 scope:'owner-only'|'workspace-shared'|'approved-delegation'|'unsupported'|'verification-required';
 eligible:boolean;principal:string;modelKey:string;models:string[];observedAt:number;expiresAt:number;concurrency?:number;
}
export interface DispatchCoverage {ready:boolean;inFlight:number;revision:string;reason:string}
export interface PoolAdapters {
 resource:(pool:SubscriptionPool,actor:string)=>SubscriptionObservation|null;
 coverage:(actor:string)=>DispatchCoverage;
 sessionOwner:(task:{brainId:string;agent:string;sessionId:string})=>string|null;
}
export type PoolCallState='queued'|'admitted'|'submitted'|'streaming'|'completed'|'rejected'|'cancelled-before-submit'|'usage-unknown';
export interface PoolCall {
 seq:number;id:string;requestId:string;actorId:string;brainId:string;agent:string;sessionId:string;
 model:string;contextFingerprint:string;policyRevision:number;poolId:string;poolRevision:number;
 resourceRevision:string;state:PoolCallState;createdAt:number;updatedAt:number;
}
