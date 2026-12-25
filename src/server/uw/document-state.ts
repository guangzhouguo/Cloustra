import type {UwDocumentEdit,UwDocumentMark,UwDocumentComment} from '../../shared/uw-documents.js';
import type {CodexSendRequest} from '../../shared/codex-sync.js';
import type {DocumentSourceExpectation} from './document-source-commit.js';

export interface Revision { officePreviewKey?:string;nativeSource?:boolean;nativeHistoryBackground?:boolean;nativeHistoryAsset?:string; sessionSource?:boolean;historyAsset?:string; inkFile?:string; file:string; edits:UwDocumentEdit[]; nativeFile?:string; sourceEdited?:boolean; pageCount?:number; marks?:UwDocumentMark[]; comments?:UwDocumentComment[] }
export interface SaveReceipt {hash:string;revision:number;resultMetadata?:{updatedAt:string;sourceMissing:boolean;sourceError?:string}}
export interface RecordData {
  version:1; storageVersion?:2;sourceFileId?:string;legacySourcePath?:string; id:string; threadId:string; name:string; kind:'pdf'|'image'|'file'; pageCount:number; sourcePath:string;
  revision:number; createdAt?:string; updatedAt:string; revisions:Record<string,Revision>;
  sourceSeenAt?:string; sourceMissing?:boolean; sourceError?:string; sourceNotDownloaded?:true;
  sourceExternal?:boolean;
  linkedProjectOriginal?:true;
  sourceDigest?:string; sourceObservation?:string; sourceIdentity?:DocumentSourceExpectation; transientSourceKey?:string;
  historyVersionId?:string;
  transient?:boolean;
  lineageKey?:string;
  originalKind?:'doc'|'docx'|'ppt'|'pptx'|'xlsx'; originalFile?:string;
  notabilityFormat?:'note'|'ntb'; notabilityWarnings?:string[];
  saves:Record<string,SaveReceipt>;
  dispatches:Record<string,{hash:string;request:CodexSendRequest;wordAssistance?:boolean;targetThreadId?:string}>;
}
export interface ResultLink {autoApplyDisabled?:boolean;requestId?:string;order?:number;occurrence?:number;legacyDocuments?:string[];version:1;threadId:string;sourceKey:string;name:string;kind:'pdf'|'image'|'file';originalKind?:'doc'|'docx'|'ppt'|'pptx'|'xlsx';targetPath:string;observedHash:string;documentId:string;basisVersionId?:string;sourceExpectation?:DocumentSourceExpectation;lastAppliedVersionId?:string;candidateId?:string;candidateDigest?:string;conflict?:string}
export interface ResultLedger {version:2;threadId:string;sourceKey:string;nextOrder:number;acceptedOrder:number;documentId:string;acceptedDocuments?:string[];links:ResultLink[]}
