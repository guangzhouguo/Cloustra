/** Main-model judgments remain distinct from host test facts and operator acceptance. */
export interface CodeAssessmentPolicy {version:1;criteria:{id:string;label:string;required:boolean}[]}
export type CodeAssessmentEvidence={kind:'file';path:string}|{kind:'test';receiptKey:string};
export interface CodeAssessment {publicationHash:string;ratings:{criterionId:string;status:'pass'|'fail'|'unknown';reason:string;evidence:CodeAssessmentEvidence[]}[]}
export interface CodeReviewRecord {
 version:1;id:string;runId:string;taskId:string;taskRevision:number;attempt:number;resultId:string;artifactSha256:string;
 workerCommandId:string;reviewerCommandId:string;source:'main-model';model:string|null;
 decision:'accept'|'reject';reason:string;contractHash:string;policyHash:string;publicationHash:string;treeHash:string;testReceipt:string;
 assessment:CodeAssessment;createdAt:number;
}
export interface CodeAssessmentSummary {reviews:number;accepted:number;rejected:number;criteria:{id:string;pass:number;fail:number;unknown:number}[]}
