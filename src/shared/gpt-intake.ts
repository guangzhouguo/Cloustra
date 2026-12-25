export type GptIntakePhase='queued'|'preparing'|'dispatching'|'awaiting_plan'|'needs_attention'|'linked'|'cancelled';
export interface GptIntake {
 id:string;objective:string;createdAt:number;updatedAt:number;phase:GptIntakePhase;
 planId:string|null;conversationUrl:string|null;message:string;sendIntentAt:number|null;
}
export interface GptIntakeStatus {
 available:boolean;connected:boolean;online:boolean;lastSeenAt:number|null;pluginUrl:string|null;
}
