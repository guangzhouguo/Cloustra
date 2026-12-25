export const DOCUMENT_HISTORY_LIMIT=5;
export const MAX_DOCUMENT_REVISION=2_147_483_647;
export type DocumentVersionCause='original'|'manual'|'codex'|'external'|'restore';
export interface DocumentHistoryScope {threadId:string;sourceKey:string}
export interface UwDocumentHistoryVersion {
 versionId:string;sequence:number;createdAt:string;cause:DocumentVersionCause;
 documentId:string;revision:number;name:string;kind:'image'|'pdf'|'file';pageCount:number;restoredFrom?:string;
}
export interface UwDocumentHistory {limit:5;currentVersionId:string;versions:UwDocumentHistoryVersion[]}
export interface UwDocumentRestore {requestId:string;expectedVersionId:string;targetVersionId:string;writeSource:boolean}
