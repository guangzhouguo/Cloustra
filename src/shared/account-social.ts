import type {BrainMessageStatus} from './brain-messages.js';
export interface SocialProfile {id:string;code:string;name:string}
export interface SocialRequest {id:string;from:SocialProfile;to:SocialProfile;state:string}
export interface SocialMessage {receipt?:import('./account-inbox.js').InboxReceipt;delivery?:'queued'|'saved';seq:number;id:string;authorId:string;threadId:string;text:string;createdAt:number}
export interface SocialConversation {joinedSeq?:number;id:string;kind:'direct'|'group';name:string;ownerId:string|null;members:SocialProfile[];unread:number;readSeq:number;canSend:boolean;lastMessage:SocialMessage|null}
export interface SocialSnapshot {inbox?:{version:2;deviceKeyId?:string|null;deviceJobs?:boolean;keyId:string|null;brain:boolean;archive?:boolean};storage?:(BrainMessageStatus&{online:boolean});version:number;me:SocialProfile;friends:SocialProfile[];blocked:SocialProfile[];requests:SocialRequest[];invitations:Array<{id:string;threadId:string;name:string;from:SocialProfile}>;conversations:SocialConversation[]}
export interface SocialHistory {messages:SocialMessage[];hasMore:boolean}
/** Reserved contract only. Friendship alone never creates a model or host grant. */
export interface FriendModelGrantV1 {version:1;id:string;providerAccountId:string;recipientAccountId:string;hostId:string;modelId:string;expiresAt:number;maxCalls:number;revokedAt:number|null}
