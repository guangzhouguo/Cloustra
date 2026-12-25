import type {DshLeadUsage} from './dsh-lead.js';

export type SearchKind = 'all'|'file'|'conversation'|'task';
export interface SearchHit {id:string; name:string; kind:Exclude<SearchKind,'all'>; source:string; path:string; mtime:number; status:string; snippet:string; label:string; reasons:string[]; qualifier_verification?:FileSearchQualifierVerification; embedded_signature?:EmbeddedSignatureEvidence; signature_image?:{alias:boolean;appearance:SignatureImageAppearance}; message_ref?:string; locator?:{app?:string; session_id?:string; namespace?:string; task_id?:string}}
export type SearchSourceState = 'complete'|'partial'|'unavailable';
export interface FileSearchCoverage {spotlight:SearchSourceState|'disabled';index:SearchSourceState|'disabled'}
export interface FileSearchVerification {status:'matched'|'unconfirmed'; evidence:string; page?:number}
export interface FileSearchQualifierVerification extends FileSearchVerification {
  textCoverage?:'bounded_text'|'limited_text'|'no_text';
  phrase?:string; snippet?:string; checkedFrom?:number; checkedThrough?:number; nextPage?:number;
}
export interface FileSearchProgress {compared:number;retained:number;strongerTitle:boolean;coverageImproved:boolean}
export interface FileSearchEvidenceRow {title:number[];snippet:number[];index:number[];reference:boolean;core?:number[];whole?:number[];qualifier?:true}
export interface FileSearchRankingComparison {previousRound:number;previousTop:FileSearchEvidenceRow[]}
export interface FileSearchQualifierGap {
  term:string; rank:number; checkedFrom?:number; checkedThrough?:number; hasMorePages?:boolean; probes?:string[];
}
export type SignatureLanguage = 'zh'|'en';
export type SignatureImageAppearance = 'ink_like'|'other'|'unavailable';
export interface FileSearchImageScope {person:string;phase:'person'|'widen'}
export interface SearchScopeDiagnostics {
  configured:number; accepted:number; missing:number; rejected:number; metadataUnavailable:number;
  byRoot?:{root:'documents'|'downloads'|'desktop'|'custom';state:'accepted'|'missing'|'rejected'|'metadataUnavailable'|'unchecked';
    filenameHits?:number;folderHits?:number;scopedIndexedImages?:number;scopedOtherNameHits?:number;scopedUntypedImageNames?:number;scopedIndexedItems?:number}[];
}
export interface ImageSearchDiagnostics {
  roots:SearchScopeDiagnostics; filenameHits:number; folderHits:number; foldersScanned:number; subtreeHits:number;
  perTerm?:{term:string;filenameHits?:number;folderHits?:number}[];
  accessRejections?:{hiddenOrPackage:number;unsafeFile:number;notOpenable:number;metadataFailure:number;unknown:number};
  aliasSearch?:{terms:string[];filenameHits:number;folderHits:number;verified:number;capped:boolean;timedOut:boolean;errors:number};
  appearance?:{attempted:number;inkLike:number;other:number;unavailable:number;notInspected?:number};
  omittedSystemSignatureFolders?:number;
  rejectedPath:number; rejectedType:number; rejectedName:number; rejectedAccess:number; verified:number;
  errors:number; capped:boolean; timedOut:boolean;
  scopedIndexedImages?:number; scopedOtherNameHits?:number; scopedUntypedImageNames?:number; scopedIndexedItems?:number;
}
export interface EmbeddedSearchDiagnostics {
  roots:SearchScopeDiagnostics; documentsFound:number; inspected:number; matched:number; unconfirmed:number;
  unsupported:number; limited:number; rejected:number; errors:number; capped:boolean; timedOut:boolean;
}
export interface EmbeddedSignatureEvidence {
  level:'person'|'person_and_signature'|'signature_image_clue'; limited:boolean; unit?:'page'|'paragraph'; location?:number;
  format?:'pdf'|'docx'|'doc';
}
export interface FileSearchEmbeddedReview {checked:number;candidateCount:number;localized:number;limited:number}
export interface FileSearchImageEvidence extends FileSearchImageScope {
  /** Counts owner-associated signature files with explicit language labels in their paths. */
  languages?:{requested:SignatureLanguage[];zh:number;en:number};
  embeddedAvailable?:boolean;
  alias?:number; aliasInk?:number; exactInk?:number;
  filenamePerson:number; directoryPerson:number; signatureHint:number; paired:number;
}
export interface FileSearchReviewInput {
  imageSearch?:FileSearchImageEvidence;
  embeddedSearch?:FileSearchEmbeddedReview;
  query:string;
  round:number;
  tried:string[];
  primary?:string[];
  qualifierGap?:FileSearchQualifierGap;
  leaderCheck?:{
    phase:'ready'|'checked'; term:string; probes:string[]; checkedFrom?:number; checkedThrough?:number;
    hasMorePages?:boolean; canContinue?:true; otherCandidateRanks?:number[]; textCoverage?:FileSearchQualifierVerification['textCoverage'];
  };
  qualifierChecked?:true;
  retryFeedback?:{rejected:string[]};
  coverage:FileSearchCoverage;
  progress?:FileSearchProgress;
  comparison?:FileSearchRankingComparison;
  evidence:{total:number;uniqueNames:number;clues:{term:string;titlePhrase:number;snippetPhrase:number;indexOnly:number}[];top?:FileSearchEvidenceRow[]};
}
export interface FileSearchDecision {
  action:'stop'|'retry'|'verify_leader'|'inspect_documents';
  discovery?:'other_files'|'unused_clue';
  ranking?:'previous'|'current';
  reason:'specific_match'|'candidate_confirmation'|'weak_matches'|'no_matches'|'ambiguous'|'exhausted';
  terms:string[];
}
export interface FileSearchUsage {
  stage:'expand'|'review';
  purpose?:'select_leader_probe'|'assess_leader_result'|'plan_signature_image'|'assess_signature_images'|'assess_embedded_signatures';
  expansion_issue?:'invalid_json'|'invalid_schema'|'empty_terms';
  /** Provider response enums captured before validating the evidence for a scoped review. */
  model_verdict?:Pick<FileSearchDecision,'action'|'reason'>;
  model_action?:FileSearchDecision['action'];
  review_issue?:'conflicting_match_verdict'|'invalid_image_verdict';
  image_verdict_issue?:'invalid_json'|'invalid_shape'|'action_not_allowed';
  model_ms?:number;
  round:number;
  /** False when an attempt has no provider receipt. Optional token counters can still be null. */
  complete:boolean;
  messages:DshLeadUsage[];
}
export interface FileSearchRound {
  round:number; terms:string[]; candidates:number; coverage:FileSearchCoverage;
  duration_ms?:number; expansion_ms?:number; retrieval_ms?:number; review_ms?:number; qualifier_ms?:number; spotlight_reason?:string;
  spotlight_diagnostics?:{rootMetadataRetries:number;filenameFallback:boolean;builtinIncomplete?:('scan'|'content'|'limit')[]};
  names?:string[]; decision?:FileSearchDecision['reason']; retained?:boolean;
  progress?:FileSearchProgress;
  qualifier_gap?:FileSearchQualifierGap;
  image_search?:FileSearchImageEvidence;
  image_diagnostics?:ImageSearchDiagnostics;
  image_ranking?:{spotlightReturned:number; distinctInput:number; retained:number};
  embedded_search?:EmbeddedSearchDiagnostics;
  leader_checks?:{
    term:string; rank:1; status:FileSearchQualifierVerification['status']|'withdrawn';
    duration_ms:number; checkedFrom?:number; checkedThrough?:number; nextPage?:number; page?:number;
    textCoverage?:FileSearchQualifierVerification['textCoverage'];
  }[];
  retry_attempts?:{
    action:FileSearchDecision['action']; discovery?:FileSearchDecision['discovery']; reason:FileSearchDecision['reason']; offered:string[]; selected:string[];
    rejected:{term:string;reason:'invalid'|'generic'|'literal_mismatch'|'already_tried'|'equivalent'|'qualifier_mismatch'|'limit'}[];
  }[];
  evidence?:FileSearchReviewInput['evidence'];
  comparison?:FileSearchRankingComparison;
  ranking?:FileSearchDecision['ranking'];
  action?:FileSearchDecision['action'];
}
export interface FileSearchFeedback {
  rounds:FileSearchRound[];
  retained_round?:number;
  stop:'satisfied'|'candidate_confirmation'|'leader_changed'|'no_new_terms'|'no_gain'|'sources_unavailable'|'budget'|'review_unavailable'|'limit'|'exhausted';
}
export interface FileSearchSnapshot {
  stage:'local'|'searching'|'round';
  round:number;
  results:SearchHit[];
  terms:string[];
}
export type FileSearchStreamEvent =
  | {type:'progress';snapshot:FileSearchSnapshot}
  | {type:'complete';result:SearchResponse}
  | {type:'error';message:string};
export interface SearchResponse {file_search?:{backend?:'butler-index';planner:'dsh'|'local';image_intent?:{type:'image';person:string;languages?:SignatureLanguage[]};variants:string[];spotlight:boolean;terms?:string[];coverage?:FileSearchCoverage;feedback?:FileSearchFeedback;usage?:FileSearchUsage[]}; results:SearchHit[]; message:string; warnings:string[]; duration_ms:number; used_deepseek:boolean}
export interface SearchStatus {file_search?:{backend?:'butler-index';spotlight:boolean;dsh:boolean;index:boolean;feedback?:boolean}; roots:{id:string;path:string}[]; stats:{files:number}; scan:{running:boolean}; semantic:{status:string}; settings:{deepseek_configured:boolean; share_content_snippets:boolean}; knowledge:{enabled:boolean;include_codex:boolean;counts:Record<string,number>;state:{running:boolean;phase:string;error:string|null};sources:{id:string;coverage:string;last_sync:number|null;error:string|null}[]}}
export interface SearchDetail {name?:string;title?:string;path?:string;last_sync?:number;limited?:boolean;chunks:{label:string;text:string;ref?:string;timestamp?:number}[]}
