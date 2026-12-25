export type LoginPreparationStatus='ready'|'permission-required'|'unavailable';
export interface HostScreenStatus {
 platform?:'darwin'|'win32'|'linux';
 state:'locked'|'unlocked'|'unknown'|'unavailable'|'no-user';
 user:string|null;
 accessibility:boolean;
 canLock:boolean;
 canUnlock:boolean;
 detail:string;
 quickUnlockConfigured?:boolean;
 /** Optional independent permission; ready describes the component, not the password field. */
 loginPreparation?:LoginPreparationStatus;
}
export interface HostScreenChallenge {id:string;publicKey:string;expiresAt:number}
export interface HostScreenEnvelope {challengeId:string;ciphertext:string}
export type HostScreenPurpose='unlock'|'remember';
export type HostScreenAction='lock'|'wake'|'permissions'|'forget';
export type HostScreenNativeAction=HostScreenAction|'unlock'|'remember'|'quick-unlock';
export interface HostScreenNative {
 readonly lockOnly?:boolean;
 inspect():Promise<HostScreenStatus>;
 run(action:HostScreenNativeAction,password?:string):Promise<HostScreenStatus>;
}
