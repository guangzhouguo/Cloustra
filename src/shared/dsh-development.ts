/** Versioned plan carried across the existing leader/executor boundary. */
export interface DshDevelopmentPlan {
  version:1;
  complexity:'simple'|'moderate'|'complex';
  rationale:string;
  harnessId:string;
  strategy:'direct'|'single-worker'|'serial-workers'|'parallel-workers';
  sharedFileRead?:'each-executor'|'as-needed';
  mainGoal:string;
  workers:{slot:string;goal:string}[];
  evaluation:{id:string;criterion:string;method:string;requiredProof?:string;requirementIds?:string[]}[];
}
export interface DshDevelopmentReview {
  expertDigest:string;
  checks:{id:string;status:'passed'|'failed'|'unknown';evidenceRefs:string[];explanation:string}[];
}
export interface DshDevelopmentScope {
  version:1;
  harnesses:{id:string;label:string}[];
  workerSlots:string[];
  workerSharedFileTools?:boolean;
  requiredWorkerSlots?:string[];
  artifactRequirementIds?:string[];
  allowedProofs?:string[];
  workerTestFiles?:Record<string,string[]>;
  workerWriteFiles?:Record<string,string[]>;
  maxParallelWorkers:number;
}
export interface DshCodeHandoff {version:1;instruction:string;plan?:DshDevelopmentPlan;digest:string}

export interface RevisionFileComparison {
 path:string;
 previousSha256:string|null;
 currentSha256:string|null;
 status:'identical'|'changed'|'unavailable';
}

/** Public, read-only mapping. Coverage remains a model judgment; test execution and tree identity are host facts. */
export interface DshDevelopmentTrace {
 version:1;
 artifact:{digest:string|null;treeHash:string|null;verified:boolean};
 reviewCurrent:boolean;
 revisionFiles?:RevisionFileComparison[];
 criteria:{id:string;criterion:string;method:string;requiredProof?:string;reviewStatus:'passed'|'failed'|'unknown'|null;explanation:string|null;coverageSource:'model-review'|'host-review'|'unreviewed';evidenceRefs:string[];testRefs:string[];artifactRefs:string[];missingRefs:string[]}[];
 tests:{ref:string;state:string;passed:boolean|null;exitCode:number|null;treeHash:string|null;finalTreeMatch:boolean;finalMain:boolean;sourceRefs:string[]}[];
 sources:{ref:string;path:string;sha256:string|null;protected:boolean;baselineHash:string|null;unchanged:boolean|null;startLine:number;endLine:number;totalLines:number;truncated:boolean;available:boolean}[];
 limits:{testsOmitted:number;sourcesOmitted:number};
}
