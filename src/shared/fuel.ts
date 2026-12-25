export const FUEL_BUILDING_ID='82f3b52e-d786-4c4e-9a80-f2a5f9a64219';
export interface FuelContribution {groupId:string;accountId:string;label:string;state:'verification-required'|'paused'|'revoked';updatedAt:number}
export interface FuelGroup {chatPool?:true;sharedByFriend?:true;sharedWith?:string[];id:string;threadId:string;poolId:string;ownerAccountId:string;name:string;modelKey:'gpt';createdAt:number;members:Array<{id:string;name:string}>;contributions:FuelContribution[]}
export interface FuelRequest {id:string;groupId:string;accountId:string;state:'pending'|'accepted'|'declined';createdAt:number;name:string}
export interface FuelInvite {code:string;expiresAt:number}
