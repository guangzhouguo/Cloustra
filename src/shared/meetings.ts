export type MeetingKind='audio'|'video';
export interface MeetingActor {accountId:string;sessionId:string}
export interface MeetingSummary {id:string;threadId:string;kind:MeetingKind;creatorId:string;state:'active'|'ended';participants?:{id:string;name:string}[];participantCount:number;createdAt:number;endedAt:number|null}
export interface MeetingLease {id:string;meetingId:string;accountId:string;accountSessionId:string;deviceInstanceId:string;membershipEpoch:string;listenOnly:boolean;expiresAt:number;revokedAt:number|null;removedAt:number|null}
export interface MeetingJoin {meeting:MeetingSummary;leaseId:string;serverUrl:string;token:string;listenOnly:boolean;screenShareMode?:'exclusive'}
export interface MeetingJoinInput {requestId:string;meetingId:string;deviceInstanceId:string;listenOnly:boolean;takeover?:boolean}
export interface MeetingCreateInput {requestId:string;threadId:string;kind:MeetingKind}

export const SCREEN_START_TIMEOUT_MS=15_000;
export const SCREEN_SHARE_ATTRIBUTE='cloustra.screenShare';
export interface ScreenRequest {leaseId:string;shareId:string;enabled:boolean}
