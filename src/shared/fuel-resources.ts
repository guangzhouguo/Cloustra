import {z} from 'zod';

export const fuelSupplyModel=z.object({id:z.string().min(1),label:z.string(),efforts:z.array(z.string()).nonempty(),defaultEffort:z.string()});

export const fuelResourceObservation=z.object({
 provider:z.string().min(1).max(100),principal:z.string().min(1).max(512),
 scope:z.enum(['owner-only','workspace-shared','approved-delegation','verification-required','unsupported']),
 modelKey:z.string().min(1).max(120),models:z.array(z.string().min(1).max(200)).min(1).max(256),
 catalog:z.array(fuelSupplyModel).min(1).max(256).optional(),
 concurrency:z.number().int().min(1).max(64),available:z.boolean(),
 parallelSessions:z.literal(true).optional(),
 onlyProviderAccount:z.literal(true).optional(),authorizationDigest:z.string().optional(),unavailability:z.enum(['offline','limited']).optional(),
 observedAt:z.number().finite(),expiresAt:z.number().finite(),
}).strict();
export type FuelResourceObservation=z.infer<typeof fuelResourceObservation>;
export interface FuelResource {kind?:'team'|'owner-subscription';/** Owner opted this personal subscription into use by every member of the pools it is granted to. */memberAccess?:true;id:string;ownerAccountId:string;hostId:string;label:string;concurrency:number;revision:number;createdAt:number}
export interface FuelResourceGrant {resourceId:string;poolId:string;state:'enabled'|'paused'|'revoked';revision:number;updatedAt:number}
export type FuelResourceStatus='available'|'verification-required'|'offline'|'limited'|'paused'|'revoked';
export interface FuelResourceView {requiresReauthorization?:true;priority?:number;resource:FuelResource;grant:FuelResourceGrant;status:FuelResourceStatus;reason:string;models:string[];capacity:number}
export interface FuelResourceMine {hosts:Array<{id:string;name:string}>;resources:FuelResource[]}
/** Trusted connector callbacks, not browser-provided readiness or identity. */
export interface FuelResourceAdapters {
 brainHost?:(accountId:string)=>string|null;
 hostOwner:(hostId:string)=>string|null;
 hosts:(actor:string)=>Array<{id:string;name:string}>;
 pendingObservation?:(resourceId:string)=>Promise<void>|undefined;
 observe:(resource:FuelResource)=>FuelResourceObservation|null;
 eligible:(resource:FuelResource,consumer:string,observation:FuelResourceObservation,chatPoolId?:string)=>boolean;
}
