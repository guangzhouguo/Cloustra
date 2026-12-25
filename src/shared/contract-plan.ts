/** A host-generated candidate, never permission to execute or evidence of benefit. */
export interface ContractPlan {
 version:1;mode:'advisory';contractHash:string;modelCalls:0;
 template:'direct-v1'|'single-worker-v1'|'main-review-v1';
 decision:'direct'|'main-review';reasons:string[];
 slots:{actor:'main'|'worker';key:string;writeFiles:string[];testFiles:string[]}[];
 comparison?:{directRequests:number;additionalRequests:number;workersWithoutSeparateTests:string[];workerOnlyFiles?:string[]};
 budget:{estimatedRequests:number;estimatedReservedTokens:number;fits:boolean};
}
