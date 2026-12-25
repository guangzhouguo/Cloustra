export type SocialMemoryKind = 'fact' | 'preference' | 'hypothesis';
export interface SocialMessage {id:string;role:'user'|'assistant';text:string;createdAt:string}
export interface SocialMemory {id:string;text:string;kind:SocialMemoryKind;confirmed:boolean;shared:boolean;sourceId:string;quote:string;edited:boolean;createdAt:string}
export interface SocialPeer {id:string;name:string;intro:string;topics:string[];color:string}
export interface SocialTurn {speaker:'self'|'peer';text:string}
export interface SocialReport {id:string;peerId:string;peerName:string;simulated:true;createdAt:string;headline:string;reason:string;commonGround:string[];differences:string[];unknowns:string[];opening:string;verdict:'continue'|'unclear'|'pass';evidence:{turnIndex:number;quote:string}[];transcript:SocialTurn[];feedback?:'interested'|'unsure'|'skip'}
export interface SocialOperation {id:string;kind:'chat'|'explore';status:'running'|'completed'|'failed'|'cancelled';stage:string;progress:number;total:number;startedAt:string;error?:string;warning?:string;model:string;inputTokens:number;outputTokens:number}
export interface SocialState {version:1;revision:number;messages:SocialMessage[];memories:SocialMemory[];reports:SocialReport[];operation:SocialOperation|null}
export interface SocialView extends SocialState {configured:boolean;model:string;peers:SocialPeer[];prototype:true}
