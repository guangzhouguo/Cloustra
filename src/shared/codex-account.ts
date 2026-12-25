export interface CodexAccountLimit {
  id:string;
  name:string;
  windows:{usedPercent:number;remainingPercent:number;durationMins:number|null;resetsAt:string|null}[];
  credits:{hasCredits:boolean;unlimited:boolean;balance:string|null}|null;
  individualLimit:{limit:string;used:string;remainingPercent:number;resetsAt:string|null}|null;
  blocked:boolean|null;
}
export interface CodexResetCredit {
  id:string;title:string|null;description:string|null;resetType:string;status:string;
  grantedAt:string|null;expiresAt:string|null;
}
export interface CodexAccountView {
  account:{type:string;email:string|null;planType:string|null}|null;
  accountKey:string|null;
  /** Older hosts may supply a term. Current hosts clear it for older clients. */
  subscriptionActiveUntil?:string|null;
  limits:CodexAccountLimit[];
  resetCredits:{availableCount:number;credits:CodexResetCredit[]|null}|null;
  canUseResetCredits:boolean;
  ordinaryUsageAllowed:boolean|null;
  usageError:string|null;
  observedAt:string;
}

export interface CodexConsumeResetInput {requestId:string;accountKey:string;creditId:string;confirmed:true}
export interface CodexConsumeResetResult {
  status:'completed'|'unknown';
  outcome:'reset'|'nothingToReset'|'noCredit'|'alreadyRedeemed'|null;
  message:string;
}
