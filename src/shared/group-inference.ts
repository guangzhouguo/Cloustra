// Legacy group bindings are decoded only for historical receipts; they never execute.
import {z} from 'zod';
const id=z.string().uuid(),rev=z.number().int().nonnegative();
export const fuelTurnInput=z.object({ownerHeadId:id.optional(),hostId:id,sessionId:z.string().min(1).max(256),agent:z.string().min(1).max(64),invocationId:id,sourceRevision:rev,model:z.string().min(1).max(200),poolId:id}).strict();
export type FuelTurnInput=z.infer<typeof fuelTurnInput>;
export const fuelBinding=fuelTurnInput.extend({supplyKind:z.literal('owner-subscription').optional(),memberAccess:z.literal(true).optional(),actorId:z.string().min(1).max(256),resourceId:id,providerAccountId:z.string().min(1).max(256),providerHostId:id,grantRevision:rev,authorizationId:id,consumerEpoch:z.string(),providerEpoch:z.string(),identityKey:z.string(),state:z.enum(['active','unknown','released'])}).strict();
export type FuelBinding=z.infer<typeof fuelBinding>;
export const fuelUsage=z.object({inputTokens:z.number().int().nonnegative(),outputTokens:z.number().int().nonnegative(),cachedInputTokens:z.number().int().nonnegative()}).strict().refine(v=>v.cachedInputTokens<=v.inputTokens);
export type FuelUsage=z.infer<typeof fuelUsage>;
export interface FuelUsageSummary {requests:number;inputTokens:number;outputTokens:number;cachedInputTokens:number;unknown:number}
