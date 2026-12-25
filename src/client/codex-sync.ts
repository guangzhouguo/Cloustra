import {uiText} from './language';
import type {SessionInputRequest,PreparedSessionInputs} from '../shared/session-files';
import {groupSupplyUnavailableMessage,groupQueueBlockedMessage} from '../shared/brain-inference';
import { isAbsoluteHostPath } from '../shared/host-files';
import {DIRECT_TOO_LARGE_CODE} from '../shared/direct-protocol';
import type { CodexDelivery, CodexSendRequest, DeliveryStatus } from '../shared/codex-sync';
import type { Attachment } from '../shared/types';
import type { UwDocument } from '../shared/uw-documents';
import { ApiResponseError, ApiTransportError, apiPost, errorText } from './api';
import type { UploadProgress } from './upload-transport';
import { applicationSessionPath } from './application-routing';

export interface CodexSubmission extends Omit<CodexSendRequest, 'attachmentIds'> {
  readonly threadId: string;
  readonly revision: number;
  readonly draftFingerprint?:string;
  readonly attachmentIds?: readonly string[];
}
export interface CodexDraftImage {
  centerKey?:string;centerSource?:string;
  sourceFile?: File;
  id: string;
  name: string;
  previewUrl: string;
  state: 'uploading' | 'ready' | 'failed';
  attachment?: Attachment;
  error?: string;
  progress?: UploadProgress;
}
export interface CodexDraft {
  text: string;
  images: CodexDraftImage[];
  files: CodexDraftFile[];
  revision: number;
  pending: boolean;
  error: string;
  attempt: CodexSubmission | null;
  imageError: string;
  awaitingConfirmation: boolean;
  preparation?:{body:SessionInputRequest;revision:number;fingerprint:string};
  resultStatus?: DeliveryStatus;
  resultUpdatedAt?: string;
  returned?: boolean;
}

export interface CodexDraftFile {
  centerKey?:string;centerSource?:string;
  sourceFile?: File;
  id:string;name:string;state:'uploading'|'ready'|'failed';
  document?:UwDocument;error?:string;progress?:UploadProgress;
}
export const CODEX_FILE_LIMIT=10;
export function isComposerImage(file:Pick<File,'type'|'name'>):boolean {
  return file.type.startsWith('image/')||!file.type&&/\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(file.name);
}
export function validateCodexDocumentFiles(files:readonly Pick<File,'size'|'name'>[],existing:number):string|null {
  if(files.length+existing>CODEX_FILE_LIMIT)return '每条消息最多可选 10 个文件。';
  for(const file of files){
    if(!file.size)return uiText('文件 {0} 是空文件。',file.name);
    if(file.size>50*1024*1024)return uiText('文件 {0} 超过 50 MiB，请选择较小的文件。',file.name);
  }
  return null;
}
function isAttachmentPath(path: unknown): path is string {
  return typeof path === 'string' && isAbsoluteHostPath(path) && !/[<>\r\n\0]/.test(path);
}

function draftMessage(draft:Readonly<CodexDraft>):string {
  if(!draft.files.length)return draft.text;
  const links=draft.files.flatMap(file=>file.document?[`[${file.name.replace(/[\r\n]/g,' ').replace(/[\\[\]]/g,'\\$&')}](<${file.document.sourcePath}>)`]:[]);
  return [draft.text.trim()||'请查看这些文件。','附件：',...links].join('\n\n');
}

export const CODEX_IMAGE_LIMIT = 10;
export const CODEX_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export function validateCodexImageFiles(files: readonly Pick<File, 'name' | 'type' | 'size'>[], existing: number): string | null {
  if (files.length + existing > CODEX_IMAGE_LIMIT) return '每条消息最多可选 10 张图片。';
  for (const file of files) {
    if (!file.size) return uiText('图片 {0} 是空文件。',file.name);
    if (file.size > CODEX_IMAGE_MAX_BYTES) return uiText('图片 {0} 超过 20 MiB，请选择较小的图片。',file.name);
    if (!file.type.startsWith('image/') && (file.type || !/\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(file.name))) return uiText('请选择图片文件：{0}',file.name);
  }
  return null;
}
const sameIds = (left?: readonly string[], right?: readonly string[]) => (left?.length ?? 0) === (right?.length ?? 0) && (left ?? []).every((id, index) => id === right?.[index]);
const receivedStatuses = new Set<DeliveryStatus>(['queued', 'accepted', 'running', 'completed', 'cancelled']);
const failureStatuses = new Set<DeliveryStatus>(['failed', 'interrupted', 'delivery_unknown']);
// A managed execution failure with a bound turn is still proof of submission.
function received(submission:CodexSubmission,delivery:CodexDelivery){
  return receivedStatuses.has(delivery.status)||!!(submission.agent&&delivery.turnId);
}
const terminalStatuses = new Set<DeliveryStatus>(['failed', 'interrupted', 'completed', 'cancelled']);
function canReplaceDelivery(current: { status: DeliveryStatus; updatedAt?: string }, incoming: CodexDelivery): boolean {
  const currentTime = Date.parse(current.updatedAt || '');
  const incomingTime = Date.parse(incoming.updatedAt);
  if (Number.isFinite(currentTime) && (!Number.isFinite(incomingTime) || incomingTime < currentTime)) return false;
  if (Number.isFinite(currentTime) && Number.isFinite(incomingTime) && incomingTime > currentTime) return true;
  return !terminalStatuses.has(current.status) || incoming.status === current.status;
}
export function mergeCodexDelivery(items: CodexDelivery[], incoming: CodexDelivery): CodexDelivery[] {
  const current = items.find(item => item.id === incoming.id);
  if (!current) return [incoming, ...items];
  if (current.turnId && !incoming.turnId || !canReplaceDelivery(current, incoming)) return items;
  return items.map(item => item.id === incoming.id ? incoming : item);
}
/** Merge independent receipt reads without letting a late snapshot undo acceptance. */
export function mergeCodexDeliverySnapshot(current:CodexDelivery[],incoming:CodexDelivery[]):CodexDelivery[] {
  return [...incoming.reduce(mergeCodexDelivery,current)].sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,300);
}
export function mergeThreadDeliveries(current:Record<string,CodexDelivery[]>,threadId:string,incoming:CodexDelivery[]):Record<string,CodexDelivery[]> {
  validateCodexDeliveries(threadId,incoming);
  return {...current,[threadId]:mergeCodexDeliverySnapshot(current[threadId]??[],incoming)};
}
export function isNativeDeliverySettled(receipt:CodexDelivery):boolean {
  return !receipt.id.startsWith('cloud:') && (!!receipt.turnId || receipt.status==='cancelled');
}
const draftImageIds = (draft: Readonly<CodexDraft>) => draft.images.flatMap(image => image.attachment ? [image.attachment.id] : []);
const draftFingerprint=(draft:Readonly<CodexDraft>)=>JSON.stringify([draft.text,draftImageIds(draft),draft.files.map(file=>[file.id,file.document?.id,file.document?.revision])]);
type SubmissionTarget=Pick<CodexSubmission,'agent'|'model'|'zcodeSettings'|'steerTarget'>;
function snapshotTarget(target?:SubmissionTarget){
  return target?.zcodeSettings?{...target,zcodeSettings:Object.freeze({...target.zcodeSettings})}:target;
}
function sameSettings(a:SubmissionTarget['zcodeSettings'],b:SubmissionTarget['zcodeSettings']){
  return a===b||!!a&&!!b&&a.model===b.model&&a.reasoningLevel===b.reasoningLevel&&a.access===b.access;
}
export function isCodexRetry(draft: Readonly<CodexDraft>,target?:SubmissionTarget): boolean {
  // An ambiguous send must still look up the exact request. Once refused,
  // changing a setting is a new intent, including a switch to host default.
  if(target&&draft.attempt&&!draft.awaitingConfirmation&&
    (target.agent!==draft.attempt.agent||target.steerTarget!==draft.attempt.steerTarget||target.model!==draft.attempt.model||
     !sameSettings(target.zcodeSettings,draft.attempt.zcodeSettings)))return false;
  return !!draft.attempt&&(draft.attempt.draftFingerprint?draft.attempt.draftFingerprint===draftFingerprint(draft):draft.attempt.text===draftMessage(draft)&&sameIds(draft.attempt.attachmentIds,draftImageIds(draft)));
}
export function canSubmitCodexDraft(draft: Readonly<CodexDraft>): boolean {
  return !draft.pending && draft.files.every(file=>file.state==='ready') && draft.images.every(image => image.state === 'ready') && (!!draft.text.trim() || draft.images.length > 0 || draft.files.length>0);
}
export function codexSendFailure(error: unknown, dispatched=true): { message: string; uncertain: boolean } {
  if(!dispatched)return {message:uiText('消息尚未发送：{0}',uiText(errorText(error))),uncertain:false};
  const uncertain = error instanceof ApiTransportError || error instanceof ApiResponseError && error.status >= 500;
  return { uncertain, message: error instanceof ApiResponseError&&error.code===DIRECT_TOO_LARGE_CODE?error.message:uncertain ? '待送达' : errorText(error) };
}
export function codexDraftNotice(draft: Readonly<CodexDraft>): string {
  if(draft.returned)return uiText(draft.error);
  if (draft.resultStatus === 'delivery_unknown') return uiText('待送达');
  if (draft.resultStatus === 'failed') return uiText('执行失败：{0}',uiText(draft.error));
  if (draft.resultStatus === 'interrupted') return uiText('任务已中断：{0}',uiText(draft.error));
  return uiText(draft.error);
}

/**
 * One active turn per managed session, shared across the office and room.
 * Keep the editor free while waiting for the host and its history snapshot.
 * Never infer acceptance from the presence of a bubble.
 */
export class WorkspaceSubmissions {
  private turns=new Map<string,{requestId:string;retry:boolean;accepted:boolean;steerTarget?:string}>();
  stage(id:string){
    const turn=this.turns.get(id);
    return turn?(turn.accepted?'accepted':'submitting'):undefined;
  }
  blocks(id:string,steerTarget?:string){
    const turn=this.turns.get(id);
    // Even after acknowledgement wait for a fresh native user step before
    // offering another follow-up. Old hosts never supply a steering target.
    return !!turn&&(!turn.accepted||!steerTarget||turn.steerTarget===steerTarget);
  }
  begin(input:CodexSubmission,retry:boolean){
    this.turns.set(input.threadId,{requestId:input.requestId,retry,accepted:false,steerTarget:input.steerTarget});
  }
  failed(id:string,requestId:string){
    const turn=this.turns.get(id);
    if(turn?.requestId===requestId&&!turn.accepted)this.turns.delete(id);
  }
  // A retry reuses its original ID. Until its own response arrives a failure
  // in a concurrent poll can still describe the previous, rejected attempt.
  observe(id:string,rows:CodexDelivery[],poll=false){
    const turn=this.turns.get(id);
    if(!turn)return rows;
    const row=rows.find(item=>item.threadId===id&&item.requestId===turn.requestId);
    if(!row||row.status==='submitting')return rows;
    if(poll&&turn.retry&&!row.turnId&&failureStatuses.has(row.status))return rows.filter(item=>item!==row);
    if(terminalStatuses.has(row.status)||row.status==='delivery_unknown')this.turns.delete(id);
    else turn.accepted=true;
    return rows;
  }
}

/** Drafts and in-flight requests stay bound to their original session. */
export class CodexDrafts {
  private drafts = new Map<string, CodexDraft>();
  private unsent=new Map<string,Map<string,Readonly<CodexDraft>>>();
  private handoffs=new Map<string,Map<string,{draft:Readonly<CodexDraft>;submission:CodexSubmission;acceptedAt:number;receipt:CodexDelivery;returned:boolean}>>();
  // One immutable snapshot per send. Responses may arrive after a later send or in another view.
  private presented = new Map<CodexSubmission,Readonly<CodexDraft>>();
  get(threadId: string): Readonly<CodexDraft> {
    return this.drafts.get(threadId) ?? { text: '', images: [], files: [], revision: 0, pending: false, error: '', imageError: '', attempt: null, awaitingConfirmation: false };
  }
  /** The selected session's normal monitor stops on navigation. Check only its
   * outstanding local acknowledgements without consuming drafts or retry state.
   * Receipt identity binds each result to this capture and invalidates stale reads. */
  async completedForUpdate(read:(threadId:string,requestIds:string[])=>Promise<CodexDelivery[]>){
    const completed=new Set<CodexDelivery>();
    await Promise.all([...this.handoffs].map(async([threadId,entries])=>{
      const pending=[...entries.values()].filter(h=>!h.returned&&h.receipt.status!=='delivery_unknown')
        .map(({submission,receipt})=>({submission,receipt}));
      if(!pending.length)return;
      const rows=await read(threadId,pending.map(h=>h.submission.requestId));
      if(rows.length!==pending.length)return;
      for(const {submission,receipt} of pending){
        const row=rows.find(r=>r.requestId===submission.requestId);
        if(row?.status==='completed'&&row.id===receipt.id&&!row.id.startsWith('cloud:')&&row.createdAt===receipt.createdAt&&
          typeof row.turnId==='string'&&row.turnId.trim()&&(!receipt.turnId||receipt.turnId===row.turnId)&&row.error===null&&
          Date.parse(row.updatedAt)>=Date.parse(receipt.updatedAt)&&acknowledgementMatches(submission,row))completed.add(receipt);
      }
    }));
    return completed;
  }
  /** A restart can carry unsent text, never a receipt, retry token or pending mutation. */
  updateTexts(completed?:ReadonlySet<CodexDelivery>):[string,string][]|null {
    if(this.presented.size||[...this.unsent.values()].some(attempts=>attempts.size))return null;
    for(const entries of this.handoffs.values()){
      for(const handoff of entries.values())if(handoff.returned||!completed?.has(handoff.receipt))return null;
    }
    const result:[string,string][]=[];
    for(const [id,draft] of this.drafts){
      if(draft.pending||draft.preparation||draft.attempt||draft.awaitingConfirmation||draft.returned||draft.files.length||draft.images.length)return null;
      if(draft.text)result.push([id,draft.text]);
    }
    return result;
  }
  discard(threadId:string){this.drafts.delete(threadId);for(const attempt of this.presented.keys())if(attempt.threadId===threadId)this.presented.delete(attempt);this.unsent.delete(threadId);this.handoffs.delete(threadId);}
  unsubmitted(threadId:string){return [...(this.unsent.get(threadId)??[])].map(([requestId,draft])=>({requestId,text:draft.text,awaitingConfirmation:draft.awaitingConfirmation,error:draft.error}));}
  retainedImages(threadId:string){
    const drafts=[this.get(threadId),...[...this.presented.values()].filter(draft=>draft.attempt?.threadId===threadId),...(this.unsent.get(threadId)?.values()??[]),
      ...[...(this.handoffs.get(threadId)?.values()??[])].map(handoff=>handoff.draft)];
    return drafts.flatMap(draft=>draft?.images??[]);
  }
  private putReturnedDraft(threadId:string,draft:Readonly<CodexDraft>){
    const revision=this.get(threadId).revision+1;
    this.drafts.set(threadId,{...draft,revision,attempt:draft.attempt?Object.freeze({...draft.attempt,revision}):null});
  }
  private returnDraft(threadId:string,requestId:string,draft:Readonly<CodexDraft>){
    const current=this.get(threadId);
    if(!current.pending&&(!current.text.trim()&&!current.images.length&&!current.files.length||
       current.attempt?.requestId===requestId&&isCodexRetry(current))){
      this.unsent.get(threadId)?.delete(requestId);
      this.putReturnedDraft(threadId,draft);
      return;
    }
    const saved=this.unsent.get(threadId)??new Map<string,Readonly<CodexDraft>>();
    saved.set(requestId,draft);this.unsent.set(threadId,saved);
  }
  restoreUnsubmitted(threadId:string,requestId:string):boolean {
    const current=this.get(threadId),saved=this.unsent.get(threadId)?.get(requestId);
    if(!saved||current.pending||current.text.trim()||current.images.length||current.files.length)return false;
    this.putReturnedDraft(threadId,saved);this.unsent.get(threadId)!.delete(requestId);return true;
  }
  /** Retain the exact outgoing draft separately while the next draft is edited. */
  present(submission:CodexSubmission):void {
    const draft=this.get(submission.threadId);
    if(draft.attempt!==submission||draft.revision!==submission.revision||this.presented.has(submission))return;
    this.presented.set(submission,draft);
    this.drafts.set(submission.threadId,{text:'',images:[],files:[],revision:draft.revision+1,pending:false,
      error:'',imageError:'',attempt:null,awaitingConfirmation:false});
  }
  edit(threadId: string, text: string) {
    const draft = this.get(threadId);
    this.drafts.set(threadId, { ...draft, text, revision: draft.revision + 1 });
  }
  // Claim the failed slot synchronously so repeated clicks cannot enqueue it twice.
  retryUpload(threadId:string,id:string,kind:'image'|'file'):File|undefined {
    const draft=this.get(threadId);
    const item=(kind==='image'?draft.images:draft.files).find(item=>item.id===id);
    if(draft.pending||item?.state!=='failed'||!item.sourceFile)return;
    const file=item.sourceFile;
    const queued={state:'uploading' as const,error:undefined,progress:{phase:'queued' as const,loaded:0,total:file.size}};
    const replace=<T extends CodexDraftImage|CodexDraftFile>(current:T)=>current===item?{...current,...queued}:current;
    const changed=kind==='image'?{images:draft.images.map(replace)}:{files:draft.files.map(replace)};
    this.drafts.set(threadId,{...draft,...changed,revision:draft.revision+1});
    return file;
  }
  beginFileUpload(threadId:string,file:Pick<CodexDraftFile,'id'|'name'|'sourceFile'|'centerKey'|'centerSource'>){
    const draft=this.get(threadId);
    if(draft.files.length>=CODEX_FILE_LIMIT)throw new Error('每条消息最多可选 10 个文件。');
    if(draft.files.some(current=>current.id===file.id))throw new Error('此文件已在上传。');
    this.drafts.set(threadId,{...draft,files:[...draft.files,{...file,state:'uploading'}],revision:draft.revision+1,imageError:''});
  }
  private updateFile(threadId:string,id:string,update:(file:CodexDraftFile)=>CodexDraftFile,changed=true){
    const draft=this.get(threadId);
    if(!draft.files.some(file=>file.id===id&&file.state==='uploading'))return;
    this.drafts.set(threadId,{...draft,files:draft.files.map(file=>file.id===id?update(file):file),revision:draft.revision+(changed?1:0)});
  }
  updateFileUploadProgress(threadId:string,id:string,progress:UploadProgress){this.updateFile(threadId,id,file=>({...file,progress}),false);}
  completeFileUpload(threadId:string,id:string,document:UwDocument){
    if(document.threadId!==threadId)throw new Error('文件与当前会话不匹配。');
    if(!isAttachmentPath(document.sourcePath))throw new Error('文件上传路径无效，请重新上传。');
    this.updateFile(threadId,id,file=>({...file,state:'ready',document,error:undefined,progress:undefined}));
  }
  failFileUpload(threadId:string,id:string,error:string){this.updateFile(threadId,id,file=>({...file,state:'failed',error,progress:undefined}));}
  removeFile(threadId:string,id:string){
    const draft=this.get(threadId);
    if(!draft.files.some(file=>file.id===id))return;
    this.drafts.set(threadId,{...draft,files:draft.files.filter(file=>file.id!==id),revision:draft.revision+1,imageError:''});
  }
  beginImageUpload(threadId: string, image: Pick<CodexDraftImage, 'id' | 'name' | 'previewUrl' | 'sourceFile' | 'centerKey' | 'centerSource'>) {
    const draft = this.get(threadId);
    if (draft.images.length >= CODEX_IMAGE_LIMIT) throw new Error('每条消息最多可选 10 张图片。');
    if (draft.images.some(current => current.id === image.id)) throw new Error('此图片已在上传。');
    this.drafts.set(threadId, { ...draft, images: [...draft.images, { ...image, state: 'uploading' }], revision: draft.revision + 1, imageError: '' });
  }
  updateImageUploadProgress(threadId: string, id: string, progress: UploadProgress) {
    const draft = this.get(threadId);
    if (!draft.images.some(image => image.id === id && image.state === 'uploading')) return;
    this.drafts.set(threadId, { ...draft, images: draft.images.map(image => image.id === id ? { ...image, progress } : image) });
  }
  completeImageUpload(threadId: string, id: string, attachment: Attachment) {
    this.updateImage(threadId, id, image => ({ ...image, state: 'ready', attachment, error: undefined, progress: undefined }));
  }
  failImageUpload(threadId: string, id: string, error: string) {
    this.updateImage(threadId, id, image => ({ ...image, state: 'failed', error, progress: undefined }));
  }
  private updateImage(threadId: string, id: string, update: (image: CodexDraftImage) => CodexDraftImage) {
    const draft = this.get(threadId);
    if (!draft.images.some(image => image.id === id && image.state === 'uploading')) return;
    this.drafts.set(threadId, { ...draft, images: draft.images.map(image => image.id === id ? update(image) : image), revision: draft.revision + 1 });
  }
  removeImage(threadId: string, id: string) {
    const draft = this.get(threadId);
    if (!draft.images.some(image => image.id === id)) return;
    this.drafts.set(threadId, { ...draft, images: draft.images.filter(image => image.id !== id), revision: draft.revision + 1, imageError: '' });
  }
  setImageError(threadId: string, imageError: string) {
    this.drafts.set(threadId, { ...this.get(threadId), imageError });
  }
  async prepare(threadId:string,requestId:string,prepareInputs:(body:SessionInputRequest,lookupOnly:boolean)=>Promise<PreparedSessionInputs|undefined>,onPresent?:(submission:CodexSubmission)=>void,target?:SubmissionTarget):Promise<CodexSubmission>{
    const draft=this.get(threadId);if(!canSubmitCodexDraft(draft))throw Error('请等待上传完成后发送。');
    if(isCodexRetry(draft,target)&&draft.attempt){
      const attempt=draft.revision===draft.attempt.revision?draft.attempt:Object.freeze({...draft.attempt,revision:draft.revision});
      this.drafts.set(threadId,{...draft,attempt,pending:true,error:''});
      if(onPresent){this.present(attempt);onPresent(attempt);}
      return attempt;
    }
    if(!draft.images.length&&!draft.files.length){const submission=this.begin(threadId,requestId,target);if(onPresent){this.present(submission);onPresent(submission);}return submission;}
    target=snapshotTarget(target);
    const fingerprint=draftFingerprint(draft),old=draft.preparation?.fingerprint===fingerprint?draft.preparation:undefined;
    const preparation=old??{body:{requestId:crypto.randomUUID(),messageRequestId:requestId,imageIds:draftImageIds(draft),documentIds:draft.files.map(f=>f.document!.id)},revision:draft.revision,fingerprint};
    const preview:CodexSubmission|undefined=onPresent?Object.freeze({...target,threadId,requestId:preparation.body.messageRequestId,text:draftMessage(draft),revision:draft.revision,draftFingerprint:fingerprint,...(draft.images.length?{attachmentIds:Object.freeze(draftImageIds(draft))}:{})}):undefined;
    this.drafts.set(threadId,{...draft,pending:true,error:'',attempt:preview??null,preparation});
    try{
      if(preview){this.present(preview);onPresent!(preview);}
      const prepared=await prepareInputs(preparation.body,!!old),current=this.get(threadId);
      if(preview?!this.presented.has(preview):current.revision!==draft.revision||draftFingerprint(current)!==fingerprint)throw Error('草稿已更新，请重新发送。');
      if(!prepared){if(preview)return preview;this.drafts.set(threadId,{...current,pending:false,preparation:undefined});return this.begin(threadId,requestId,target);}
      const body=preparation.body;
      if(prepared.requestId!==body.requestId||prepared.messageRequestId!==body.messageRequestId||!Array.isArray(prepared.attachmentIds)||prepared.attachmentIds.length!==body.imageIds.length||new Set(prepared.attachmentIds).size!==prepared.attachmentIds.length||prepared.attachmentIds.some(id=>!/^[a-f0-9-]{36}$/i.test(id))
        ||!Array.isArray(prepared.files)||prepared.files.length!==body.documentIds.length
        ||prepared.files.some((file,i)=>file.documentId!==body.documentIds[i]||!isAttachmentPath(file.path)||!/^[a-f0-9]{64}$/.test(file.digest)))throw Error('附件准备结果与原会话不匹配，草稿已保留。');
      const withPaths={...draft,files:draft.files.map((file,i)=>({...file,document:{...file.document!,sourcePath:prepared.files[i].path}}))};
      const submission:CodexSubmission=Object.freeze({...target,threadId,requestId:body.messageRequestId,text:draftMessage(withPaths),revision:draft.revision,draftFingerprint:fingerprint,...(prepared.attachmentIds.length?{attachmentIds:Object.freeze([...prepared.attachmentIds])}:{})});
      if(preview){
        this.presented.delete(preview);
        this.presented.set(submission,{...draft,attempt:submission,preparation:undefined});
        return submission;
      }
      this.drafts.set(threadId,{...current,pending:true,error:'',attempt:submission,preparation:undefined,awaitingConfirmation:false,resultStatus:undefined,resultUpdatedAt:undefined,returned:false});return submission;
    }catch(error){
      const current=this.get(threadId);
      const uncertain=!!old||error instanceof ApiTransportError||error instanceof ApiResponseError&&error.status>=500;
      if(preview){
        if(this.presented.delete(preview))this.returnDraft(threadId,preview.requestId,{...draft,pending:false,
          attempt:null,awaitingConfirmation:false,preparation:uncertain?preparation:undefined,
          error:uncertain?'附件准备未完成，消息尚未发送。':errorText(error)});
        throw error;
      }
      this.drafts.set(threadId,{...current,pending:false,attempt:null,preparation:uncertain&&draftFingerprint(current)===fingerprint?preparation:undefined,error:uncertain?'附件准备中':errorText(error)});throw error;
    }
  }
  begin(threadId: string, requestId: string, target?:SubmissionTarget): CodexSubmission {
    const draft = this.get(threadId);
    if (draft.pending) throw new Error('此会话的消息正在提交，请等待结果。');
    if(draft.files.some(file=>file.state==='uploading'))throw new Error('请等待文件上传完成。');
    if(draft.files.some(file=>file.state==='failed'))throw new Error('请重试或移除上传失败的文件。');
    if (draft.images.some(image => image.state === 'uploading')) throw new Error('请等待图片上传完成。');
    if (draft.images.some(image => image.state === 'failed')) throw new Error('请重试或移除上传失败的图片。');
    if (!draft.text.trim() && !draft.images.length && !draft.files.length) throw new Error('请输入消息或选择图片、文件。');
    const attachmentIds = draftImageIds(draft);
    const retry=isCodexRetry(draft,target)?draft.attempt:null;
    const submission = retry?Object.freeze({...retry,revision:draft.revision}):Object.freeze({ ...snapshotTarget(target), threadId, text: draftMessage(draft), revision: draft.revision,
      ...(attachmentIds.length ? { attachmentIds: Object.freeze(attachmentIds) } : {}),
      requestId });
    this.drafts.set(threadId, { ...draft, pending: true, error: '', imageError: '', attempt: submission, awaitingConfirmation: false, resultStatus: undefined, resultUpdatedAt: undefined,returned:false });
    return submission;
  }
  private trackHandoff(draft:Readonly<CodexDraft>,submission:CodexSubmission,receipt:CodexDelivery,acceptedAt=Date.now()){
    if(terminalStatuses.has(receipt.status)||submission.agent&&receipt.status==='delivery_unknown'&&receipt.turnId||receipt.id.startsWith('cloud:')&&receipt.status!=='queued')return;
    const pending=this.handoffs.get(submission.threadId)??new Map();
    pending.set(submission.requestId,{draft,submission,acceptedAt,receipt,returned:false});
    this.handoffs.set(submission.threadId,pending);
  }
  accept(submission: CodexSubmission, delivery: CodexDelivery, now=Date.now()) {
    assertAcknowledgement(submission, delivery);
    const outgoing=this.presented.get(submission);
    const draft = outgoing??this.get(submission.threadId);
    if (draft.attempt !== submission) return;
    if (draft.resultStatus && !canReplaceDelivery({ status: draft.resultStatus, updatedAt: draft.resultUpdatedAt }, delivery)) return;
    if(delivery.status==='failed'&&delivery.id.startsWith('cloud:')&&!delivery.turnId&&!delivery.queueId){
      this.presented.delete(submission);
      this.returnDraft(submission.threadId,submission.requestId,{...draft,pending:false,attempt:null,returned:true,
        resultStatus:'failed',resultUpdatedAt:delivery.updatedAt,awaitingConfirmation:false,error:delivery.error||'消息未发送，已退回草稿。'});
      return;
    }
    // A direct submit response can acknowledge durable host storage before the
    // native queue exists. Background polls still require the stricter state
    // below in reconcile(), and this never marks native delivery as settled.
    if (delivery.status!=='submitting' && !received(submission,delivery)) {
      this.fail(submission, delivery.error || '此消息尚未确认完成，请查看发送记录。', delivery.status==='delivery_unknown'||!failureStatuses.has(delivery.status), delivery.status, delivery.updatedAt);
      return;
    }
    this.trackHandoff(draft,submission,delivery,now);
    if(this.presented.delete(submission))return;
    this.drafts.set(submission.threadId, { ...draft, text: draft.revision === submission.revision ? '' : draft.text, images: draft.revision === submission.revision ? [] : draft.images, files:draft.revision===submission.revision?[]:draft.files, pending: false, error: '', attempt: null, awaitingConfirmation: false, resultStatus: undefined, resultUpdatedAt: undefined,returned:false });
  }
  /** Managed providers acknowledge durable App storage, without a native receipt. */
  acceptStored(submission:CodexSubmission,receipt:{requestId:string;received:boolean}){
    if(receipt.requestId!==submission.requestId||!receipt.received)throw Error('消息回执不匹配。');
    const draft=this.get(submission.threadId);if(draft.attempt!==submission)return;
    this.drafts.set(submission.threadId,{...draft,...(draft.revision===submission.revision?{text:'',images:[],files:[],preparation:undefined}:{}),pending:false,error:'',attempt:null,awaitingConfirmation:false});
  }
  fail(submission: CodexSubmission, error: string, awaitingConfirmation = false, resultStatus?: DeliveryStatus, resultUpdatedAt?: string) {
    const outgoing=this.presented.get(submission);
    if(outgoing){
      this.presented.delete(submission);
      this.returnDraft(submission.threadId,submission.requestId,{...outgoing,pending:false,error,awaitingConfirmation,resultStatus,resultUpdatedAt});
      return;
    }
    const draft = this.get(submission.threadId);
    if (draft.attempt !== submission) return;
    // An authoritative server failure also wins over a late transport error.
    if (!resultStatus && draft.resultStatus && failureStatuses.has(draft.resultStatus)) return;
    this.drafts.set(submission.threadId, { ...draft, pending: false, error, awaitingConfirmation, resultStatus, resultUpdatedAt });
  }
  /** A definitive rejection leaves the draft editable for a new explicit send. */
  rejectUnsent(submission:CodexSubmission,error:string){
    if(this.get(submission.threadId).attempt!==submission)return;
    this.fail(submission,error);
    this.drafts.set(submission.threadId,{...this.get(submission.threadId),attempt:null,preparation:undefined});
  }
  nextReturnDeadline(threadId:string){
    let due:number|undefined;
    for(const h of this.handoffs.get(threadId)?.values()??[]){
      if(h.returned||h.receipt.status!=='submitting')continue;
      const deadline=h.acceptedAt+30_000;
      if(due===undefined||deadline<due)due=deadline;
    }
    return due;
  }
  returnExpired(threadId:string,now=Date.now()){
    const expired:string[]=[];
    for(const [id,handoff] of this.handoffs.get(threadId)??[]){
      if(handoff.returned||handoff.receipt.status!=='submitting'||now-handoff.acceptedAt<30_000)continue;
      handoff.returned=true;
      this.returnDraft(threadId,id,{...handoff.draft,attempt:handoff.submission,pending:false,returned:true,
        awaitingConfirmation:true,resultStatus:'delivery_unknown',error:'超时未收到送达确认，原消息已保留。'});
      expired.push(id);
    }
    return expired;
  }
  reconcile(threadId: string, deliveries: CodexDelivery[]): boolean {
    // A receipt poll can win the race with the original POST, including after an uncertain response.
    for(const delivery of deliveries){
      if(delivery.threadId!==threadId||delivery.status==='submitting')continue;
      const saved=this.unsent.get(threadId)?.get(delivery.requestId);
      if(saved?.attempt&&acknowledgementMatches(saved.attempt,delivery)&&received(saved.attempt,delivery)
         &&(!saved.resultStatus||canReplaceDelivery({status:saved.resultStatus,updatedAt:saved.resultUpdatedAt},delivery))){
        this.trackHandoff(saved,saved.attempt,delivery);
        this.unsent.get(threadId)!.delete(delivery.requestId);
      }
      for(const [submission,snapshot] of this.presented){
        if(!acknowledgementMatches(submission,delivery))continue;
        // An explicit retry reuses the request id. The prior failure is not a result for this attempt.
        if(snapshot.resultStatus===delivery.status&&snapshot.resultUpdatedAt===delivery.updatedAt)continue;
        this.accept(submission,delivery);
        break;
      }
    }
    const handoffs=this.handoffs.get(threadId);
    for(const delivery of deliveries){
      const handoff=handoffs?.get(delivery.requestId);
      const cloud=delivery.id.startsWith('cloud:');
      if(!handoff||cloud&&!handoff.receipt.id.startsWith('cloud:')||!acknowledgementMatches(handoff.submission,delivery)||
         !canReplaceDelivery(handoff.receipt,delivery)||delivery.status==='submitting')continue;
      const groupRefusal=delivery.status==='failed'&&(delivery.error===groupQueueBlockedMessage||delivery.error===groupSupplyUnavailableMessage);
      if(groupRefusal){
        this.returnDraft(threadId,delivery.requestId,{...handoff.draft,attempt:null,pending:false,returned:true,
          awaitingConfirmation:false,resultStatus:'failed',resultUpdatedAt:delivery.updatedAt,error:'群额度池未接单，消息已退回草稿。'});
        handoffs!.delete(delivery.requestId);
        continue;
      }
      const unconfirmed=delivery.status==='delivery_unknown';
      if((unconfirmed||delivery.status==='failed')&&!delivery.turnId&&!delivery.queueId){
        if(!handoff.returned||handoff.receipt.status!==delivery.status){
          this.returnDraft(threadId,delivery.requestId,{...handoff.draft,attempt:cloud&&!unconfirmed?null:handoff.submission,pending:false,returned:true,
            awaitingConfirmation:unconfirmed,resultStatus:delivery.status,resultUpdatedAt:delivery.updatedAt,
            error:delivery.error||(unconfirmed?'送达待确认，原消息已保留。':'消息未发送，已退回草稿。')});
          handoff.returned=true;
          handoff.receipt=delivery;
        }
        if(!unconfirmed)handoffs!.delete(delivery.requestId);
        continue;
      }
      if(terminalStatuses.has(delivery.status)||cloud&&delivery.status==='accepted')handoffs!.delete(delivery.requestId);
      else handoff.receipt=delivery;
      if(unconfirmed)continue;
      this.unsent.get(threadId)?.delete(delivery.requestId);
      const current=this.get(threadId),attempt=current.attempt;
      if(attempt?.requestId===delivery.requestId&&current.returned&&!current.pending&&isCodexRetry(current)){
        this.drafts.set(threadId,{...current,text:'',images:[],files:[],attempt:null,error:'',returned:false,
          awaitingConfirmation:false,resultStatus:undefined,resultUpdatedAt:undefined});
      }
    }
    if(handoffs?.size===0)this.handoffs.delete(threadId);
    const attempt = this.get(threadId).attempt;
    if (!attempt) return false;
    const delivery = deliveries.find(value => acknowledgementMatches(attempt, value));
    if (!delivery || delivery.status === 'submitting') return false;
    if (receivedStatuses.has(delivery.status) || failureStatuses.has(delivery.status)) this.accept(attempt, delivery);
    return receivedStatuses.has(delivery.status) && this.get(threadId).attempt !== attempt;
  }
}

function acknowledgementMatches(submission: CodexSubmission, delivery: CodexDelivery) {
  return delivery.threadId === submission.threadId && delivery.requestId === submission.requestId && delivery.text === submission.text &&
    delivery.steerTarget===submission.steerTarget && sameIds(delivery.attachmentIds, submission.attachmentIds) && sameSettings(delivery.zcodeSettings,submission.zcodeSettings);
}
function assertAcknowledgement(submission: CodexSubmission, delivery: CodexDelivery) {
  if (!acknowledgementMatches(submission, delivery)) {
    throw new Error('发送结果与原会话或消息不匹配，草稿已保留。');
  }
}
export async function dispatchCodexMessage(submission: CodexSubmission, post: (path: string, body: CodexSendRequest) => Promise<CodexDelivery> = apiPost): Promise<CodexDelivery> {
  const delivery = await post(`${applicationSessionPath('codex', submission.threadId)}/messages`, {
    requestId:submission.requestId,text:submission.text,
    ...(submission.agent?{agent:submission.agent,model:submission.model}:{}),
    ...(submission.steerTarget?{steerTarget:submission.steerTarget}:{}),
    ...(submission.zcodeSettings?{zcodeSettings:submission.zcodeSettings}:{}),
    ...(submission.attachmentIds?.length?{attachmentIds:[...submission.attachmentIds]}:{})
  });
  assertAcknowledgement(submission, delivery);
  return delivery;
}
export function validateCodexDeliveries(threadId: string, deliveries: CodexDelivery[]) {
  if (!Array.isArray(deliveries) || deliveries.some(delivery => delivery.threadId !== threadId)) throw new Error('发送记录与当前会话不匹配。');
  return deliveries;
}
