/** Local, versioned attribution. Admission reservations are estimates, never a billing cap. */
export interface EconomicsPolicy {
 version:1;tokenLimit:number;maxRequests:number;elapsedMsLimit:number;
 reserveTokens:{codex:number;deepseek:number};contextMode:'minimal'|'full';
 /** Opt-in compact main tool receipts; full evidence remains retrievable. */ receiptMode?:'compact-v1';
 /** Reuse enrolled slot metadata and compact settled task history. */ planningMode?:'contract-v1';
 /** Frozen workflow reference and contract-scoped tool selection. */ workflowMode?:'reuse-v1';
 rates?:{provider:'codex'|'deepseek';model:string;currency:'USD';inputPerMillion:number;cachedInputPerMillion:number;outputPerMillion:number;source:string;asOf:string}[];
}
export interface EconomicsCall {
 key:string;commandId:string;role:string;provider:'codex'|'deepseek';model:string;round:number;
 state:'reserved'|'observed'|'unknown'|'denied';reservedTokens:number;tokens:number|null;
 inputTokens:number|null;cachedInputTokens:number|null;outputTokens:number|null;
 responseCount?:number|null;costUsd:number|null;inputChars:number;fullInputChars:number;inputHash:string;
 startedAt:number;finishedAt:number|null;reason:string|null;
}
export interface EconomicsReport {
 version:1;policy:EconomicsPolicy;calls:EconomicsCall[];
 contextReceipts?:{commandId:string;tool:string;receiptKey:string;receiptHash:string;fullBytes:number;sentBytes:number;at:number}[];
 totals:{observedTokens:number;heldTokens:number;chargedTokens:number;admittedRequests:number;unknownRequests:number;deniedRequests:number;estimatedCostUsd:number|null;pricedCalls:number;wallMs:number|null;modelElapsedSumMs:number;inputChars:number;fullInputChars:number};
 quality:{version:1;score:number;coverage:number;passed:number;failed:number;unknown:number;accepted:boolean;checks:{id:string;source:string;status:'pass'|'fail'|'unknown'}[]};
 routing:{mode:'observe';recommended:'direct'|'delegated';actual:string|null;reasons:string[];policyVersion:1};
 events:{at:number;key:string;type:string;reason:string|null}[];
}
