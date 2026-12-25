import type {OfficeCellStyle} from './office-format.js';
export interface UwDocumentRect { x:number; y:number; width:number; height:number }
export interface UwDocumentPoint { x:number; y:number; width?:number }
/** Stable region identity, independent of rendered pixels or later revisions. */
export interface UwDocumentMark { id:string; page:number; type:'ink'|'highlight'|'rect'; rect:UwDocumentRect }
/** One comment owns all marks gathered before it is completed. */
export interface UwDocumentComment { id:string; text:string; markIds:string[] }
export interface UwDocument {
  id:string; threadId:string; name:string; kind:'pdf'|'image'|'file'; pageCount:number;
  sourceFileId?:string;
  revision:number; sourcePath:string; downloadUrl:string;
  /** Earliest revision using the same immutable background bytes. */
  backgroundRevision?:number;
  focusPageSupported?:true;
  historyCapability?:{limit:5;writeSource:boolean};
  historyVersionId?:string;
  sourceCommitState?:'saved'|'pending'|'conflict';
  pendingCommitId?:string;
  pendingResult?:{requestId:string;documentId:string;message:string};
  /** Text files retain the generic-file record and gain a lightweight editor. */
  textKind?:'md'|'txt';
  /** Explicit host capability; source previews alone never grant editing. */
  textEditing?:boolean;
  /** First-save receipt identity, present only on the creation response. */
  textCreationRequestId?:string;
  /** Derived PDF preview; native note is immutable and separately downloadable. */
  inkVersion?:1;
  /** Editable annotations are stored separately from the immutable page background. */
  documentFormat?:'ink-v1';
  ink?:UwDocumentInk;
  notabilityFormat?:'note'|'ntb'; notabilityWarnings?:string[];
  /** Office files are previewed/annotated as PDF; the original remains downloadable. */
  nativeEditing?:boolean; visualEditing?:boolean;
  originalKind?:'doc'|'docx'|'ppt'|'pptx'|'xlsx'; originalDownloadUrl?:string; nativeDownloadUrl?:string;
  updatedAt?:string; sourceKey?:string; latestSourceId?:string;
  sourceMissing?:boolean; sourceError?:string; sourceNotDownloaded?:true;
  marks?:UwDocumentMark[]; comments?:UwDocumentComment[];
}
export interface UwDocumentBlock { id:string; rect:UwDocumentRect; text:string; fontSize:number }
export interface UwDocumentPageSize { sourceBytes?:number; page:number; width:number; height:number }
export interface UwDocumentPage { page:number; width:number; height:number; imageUrl:string; blocks:UwDocumentBlock[] }
export interface UwDocumentEdit {
  id?:string;
  page:number; type:'replaceText'|'text'|'rect'|'ink'|'highlight'; blockId?:string; rect?:UwDocumentRect;
  text?:string; fontSize?:number; color?:string; points?:UwDocumentPoint[]; strokeWidth?:number;
}
export type UwDocumentObject=UwDocumentEdit&{id:string;type:'ink'|'highlight'|'rect'|'text'};
export interface UwDocumentInk {version:1;objects:UwDocumentObject[]}
export interface UwDocumentSave { requestId:string; revision:number; edits:UwDocumentEdit[]; comments?:UwDocumentComment[]; ink?:UwDocumentInk; writeSource?:boolean; expectedVersionId?:string }
export type UwDocumentDraft=Pick<UwDocumentSave,'edits'|'comments'|'ink'>;
export interface UwDocumentSend { requestId:string; revision:number; focusPage?:number; note?:string; draft?:UwDocumentDraft }
export interface UwOfficeBlock {
  id:string; text:string; style?:OfficeCellStyle; valueType?:'string'|'number'|'formula'; address?:string; rect?:UwDocumentRect;
}
export interface UwOfficeContent {
  kind:'docx'|'pptx'|'xlsx'; revision:number;
  sections:Array<{id:string;title:string;blocks:UwOfficeBlock[]}>; notice:string;
}
export interface UwOfficeChange {id:string;text:string;style?:OfficeCellStyle;valueType?:'string'|'number'|'formula';rect?:UwDocumentRect}
export interface UwOfficeSave {requestId:string;revision:number;changes:UwOfficeChange[]}

/** Inline transfer/presentation threshold, not a document-size admission limit. */
export const MAX_TEXT_BYTES=128*1024;
export const MAX_TEXT_SLICE_BYTES=768*1024;
export function isHtmlFile(name:string){return /\.html?$/i.test(name);}
export function textFileKind(name:string):'md'|'txt'|undefined {return /\.md$/i.test(name)?'md':/\.txt$/i.test(name)?'txt':undefined;}
// Source and structured text files can be read in either viewer.
// Editable managed documents additionally require an explicit host textEditing capability.
export function textPreviewKind(name:string):'md'|'txt'|undefined {
  return textFileKind(name)??(isHtmlFile(name)||/\.(?:[cm]?[jt]sx?|py|tex|bib|cls|sty|bst|json|ya?ml|toml|csv|tsv|xml|css|scss|less|sh|bash|zsh|sql|rs|go|java|c|h|cpp|hpp|swift|rb|php|ini|log)$/i.test(name)?'txt':undefined);
}
/** Only listed plain-text formats may enter the managed text-save path. */
export function textEditableKind(name:string):'md'|'txt'|undefined {return textPreviewKind(name);}
/** Versioned managed downloads are same-origin, scoped preview inputs. */
export function documentSnapshotLink(url:string){
  const match=/^\/api\/uw\/codex\/sessions\/([0-9a-f-]{36})\/documents\/([0-9a-f-]{36})\/(native\/)?download\?revision=(0|[1-9]\d{0,9})$/i.exec(url);
  return match?{threadId:match[1],documentId:match[2],native:!!match[3],revision:Number(match[4])}:null;
}
export interface UwTextContent {threadId:string;documentId:string;revision:number;kind:'md'|'txt';text:string;encoding:string;offset?:number;totalBytes?:number;nextOffset?:number}
export interface UwTextSave {requestId:string;revision:number;text:string}
