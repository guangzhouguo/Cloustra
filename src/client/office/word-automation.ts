import {createBrowserAutomationHost,type DocxEditorInstance} from '@docx-editor.dev/core/editor';
import type {AutomationHost,AutomationOperation,AutomationHandle} from '@docx-editor.dev/core/automation';
import type {Editor,EditorCommand} from '@docx-editor.dev/core';
import {WORD_OPERATION_CATALOG,wordEndpointsAreStamped,wordOperationNeedsFreshSnapshot,wordContextSchema,wordSuggestionSchema,wordActionPreviewSchema,type WordContext,type WordExecutableSuggestion,type WordActionPreview,type WordParagraph} from '../../shared/word-assistance';

type Json=Record<string,unknown>;
type Capture={host:AutomationHost;context:WordContext;refs:Set<string>;previews:Map<string,{suggestion:string;revision:number}>;applied:Set<string>;inFlight:Map<string,Promise<void>>;nativeParagraphs:Set<string>};
const lastAssistance=new WeakMap<Editor,number>();
export function wordEditorRevision(editor:Editor){(editor as DocxEditorInstance).surface?.flushPendingInput();const host=createBrowserAutomationHost(editor as DocxEditorInstance);try{return host.revision();}finally{host.dispose();}}
export function rememberWordAssistance(editor:Editor,before:number){const after=wordEditorRevision(editor);if(after!==before)lastAssistance.set(editor,after);}
export function undoWordAssistance(editor:Editor){if(lastAssistance.get(editor)!==wordEditorRevision(editor))throw Error('此后还有其他修改，请使用 Word 的逐步撤销，避免丢失后续输入。');const result=editor.exec({type:'undo'});if(!result.ok)throw Error(result.reason);lastAssistance.delete(editor);}
const captures=new WeakMap<Editor,Capture[]>();
const commandNames=new Set<string>(WORD_OPERATION_CATALOG.commands);
function handles(value:unknown,result:AutomationHandle[]=[]):AutomationHandle[]{
 if(Array.isArray(value))for(const child of value)handles(child,result);
 else if(value&&typeof value==='object'){
  const o=value as Json;if(typeof o.ref==='string'&&typeof o.kind==='string')result.push(o as unknown as AutomationHandle);
  else for(const child of Object.values(o))handles(child,result);
 }
 return result;
}
function query(host:AutomationHost,operation:Json){
 try{const response=host.execute({operations:[operation as unknown as AutomationOperation]});return JSON.parse(JSON.stringify(response.results[0]));}
 catch(error){return {status:'error' as const,error:{code:'unsupported-capability',message:'读取 '+operation.op+' 不可用：'+(error instanceof Error?error.message:'该对象无法读取。')}};}
}
export function wordAutomationQueries(h:AutomationHandle):Json[]{
 const span={body:h};
 switch(h.kind){
  case 'document':return [{op:'getBody',document:h},{op:'getSections',document:h},{op:'getNotes',document:h,noteKind:'footnote'},{op:'getNotes',document:h,noteKind:'endnote'},{op:'getChangeTrackingMode'}];
  case 'body':return [{op:'getParagraphs',body:h},{op:'getText',target:h,projection:'model'},{op:'getRange',span,location:'Whole'},{op:'getFont',span},{op:'getTables',scope:span},{op:'getInlinePictures',span},{op:'getShapes',span},{op:'getFields',span},{op:'getLists',body:h},{op:'getBookmarks',scope:span},{op:'getComments',scope:span},{op:'getRevisions',body:h},{op:'getContentControls',scope:{body:h}}];
  case 'paragraph':return [{op:'getText',target:h,projection:'model'},{op:'getParagraphId',paragraph:h},{op:'getFont',span:{paragraph:h}},{op:'getParagraphFormat',paragraph:{paragraph:h}},{op:'getStyle',span:{paragraph:h}},{op:'getRange',span:{paragraph:h},location:'Whole'}];
  case 'section':return [{op:'getPageSetup',section:h},...(['header','footer'] as const).flatMap(kind=>(['default','first','even'] as const).map(variant=>({op:'getFurniture',section:h,kind,variant})))];
  case 'table':return [{op:'getTable',table:h},{op:'getTableRows',table:h}];
  case 'tableRow':return [{op:'getTableCells',row:h}];
  case 'tableCell':return [{op:'getTableCellProperties',cell:h},{op:'getTableCellBody',cell:h}];
  case 'inlinePicture':return [{op:'getInlinePicture',picture:h}];
  case 'shape':return [{op:'getShape',shape:h},{op:'getShapeBody',shape:h}];
  case 'field':return [{op:'getField',field:h}];
  case 'note':return [{op:'getNoteBody',note:h},{op:'getNoteKind',note:h},{op:'getNoteText',note:h,projection:'model'}];
  case 'bookmark':return [{op:'getBookmarkName',bookmark:h},{op:'getBookmarkRange',bookmark:h}];
  case 'comment':return [{op:'getCommentText',comment:h},{op:'getCommentAuthor',comment:h},{op:'getCommentRange',comment:h},{op:'getCommentReplies',comment:h},{op:'getCommentResolved',comment:h}];
  case 'revision':return [{op:'getRevisionType',revision:h},{op:'getRevisionAuthor',revision:h},{op:'getRevisionRange',revision:h}];
  case 'list':return [{op:'getListId',list:h},{op:'getListParagraphs',list:h}];
  case 'contentControl':return [{op:'getContentControlText',contentControl:h},{op:'getContentControlRange',contentControl:h,location:'whole'},{op:'getContentControlParagraphs',contentControl:h},{op:'getContentControlLock',contentControl:h}];
 }
}
export function wordAutomationSnapshot(editor:Editor,nativeParagraphs:WordParagraph[]=[]):WordContext{
 // The embedded React adapter creates this concrete instance. The host borrows
 // its existing canonical document and transaction/history authority.
 const host=createBrowserAutomationHost(editor as DocxEditorInstance),first=query(host,{op:'getDocument'});
 if(first?.status!=='ok'||first.value.kind!=='handle'){host.dispose();throw Error('当前编辑器尚不能提供文档自动化能力。');}
 const document=first.value.handle,records:WordContext['records']=[{query:{op:'getDocument'},result:first}],queue=[document],refs=new Set<string>();let body:unknown=null;
 try{
  for(let cursor=0;cursor<queue.length;cursor++){
   const h=queue[cursor];if(refs.has(h.ref))continue;refs.add(h.ref);
   if(refs.size>1100)throw Error('文档结构超过当前协作快照上限，请拆分后处理。');
   for(const q of wordAutomationQueries(h)){
    const result=query(host,q);records.push({query:q,result});if(q.op==='getBody'&&result?.status==='ok'&&result.value.kind==='handle')body=result.value.handle;
    if(result?.status==='ok')for(const child of handles(result.value))if(!refs.has(child.ref))queue.push(child);
   }
  }
  const context=wordContextSchema.parse({version:2,id:crypto.randomUUID(),revision:host.revision(),engineVersion:WORD_OPERATION_CATALOG.engineVersion,capabilities:host.capabilities,document,body,records});
  if(new TextEncoder().encode(JSON.stringify(context)).length>1300*1024)throw Error('文档结构快照过大，请拆分后处理。');
  const list=captures.get(editor)??[];while(list.length>=5)list.shift()!.host.dispose();list.push({host,context,refs,previews:new Map(),applied:new Set(),inFlight:new Map(),nativeParagraphs:new Set(nativeParagraphs.map(p=>p.id))});captures.set(editor,list);return context;
 }catch(error){host.dispose();throw error;}
}
function captureFor(editor:Editor,suggestion:WordExecutableSuggestion){
 (editor as DocxEditorInstance).surface?.flushPendingInput();
 const capture=captures.get(editor)?.find(c=>c.context.id===suggestion.snapshotId);
 if(!capture)throw Error('编辑器已重新打开或快照已过期，请重新发送要求。');
 if(!capture.applied.has(JSON.stringify(suggestion))&&capture.host.revision()!==capture.context.revision&&wordOperationNeedsFreshSnapshot(suggestion))throw Error('这条建议会替换或删除内容，发送后文档已有变化。请重新发送要求生成新建议；当前输入均已保留。');
 if(suggestion.type==='operation'){
  if(!suggestion.operations.some(op=>commandNames.has(String(op.op))))throw Error('该建议没有文档修改操作。');
 }
 if(suggestion.type==='editor-command'&&suggestion.target&&'paragraphId' in suggestion.target&&!capture.nativeParagraphs.has(suggestion.target.paragraphId))throw Error('目标不在本次快照中，请重新发送要求。');
 if(!wordEndpointsAreStamped(suggestion,capture.context.revision))throw Error('数值范围缺少本次快照版本，未修改文档，请重新生成建议。');
 for(const h of handles(suggestion))if(!capture.refs.has(h.ref))throw Error('操作包含本次快照之外的对象，未修改文档。');
 return capture;
}
export function previewWordOperation(editor:Editor,input:WordExecutableSuggestion):WordActionPreview{
 const suggestion=wordSuggestionSchema.parse(input) as WordExecutableSuggestion,capture=captureFor(editor,suggestion),revision=capture.host.revision(),id=crypto.randomUUID();
 const referenced=new Set(handles(suggestion).map(h=>h.ref));
 const current:unknown[]=[];
 for(const record of capture.context.records){
  if(current.length>=12)break;
  if(handles(record.query).some(h=>referenced.has(h.ref))&&['getText','getFont','getParagraphFormat','getTable','getTableCellProperties','getPageSetup','getInlinePicture'].includes(String(record.query.op))){
   const result=query(capture.host,record.query);current.push({query:record.query,result});
  }
 }
 if(suggestion.type==='editor-command')current.push({target:suggestion.target??'文档级命令',selection:editor.query({type:'selectedText'}),watermark:editor.query({type:'watermark'})});
 const value=wordActionPreviewSchema.parse({id,revision,changedSinceRequest:revision!==capture.context.revision,title:suggestion.title,operations:suggestion.type==='operation'?suggestion.operations:[suggestion.command],current});
 if(capture.previews.size>=100)capture.previews.delete(capture.previews.keys().next().value!);capture.previews.set(id,{suggestion:JSON.stringify(suggestion),revision});return value;
}
const documentCommands=new Set(['setWatermark','setHeaderFooterOptions','removeHeaderFooter','linkHeaderFooterToPrevious','unlinkHeaderFooterFromPrevious','setNoteProperties','resolveAllReviewChanges','setReviewChangesAuthor','acceptAllRevisions','rejectAllRevisions','toggleDocumentProtection','setVariable','applyVariables']);
export async function applyWordOperation(editor:Editor,input:WordExecutableSuggestion,previewId?:string){
 const suggestion=wordSuggestionSchema.parse(input) as WordExecutableSuggestion,capture=captureFor(editor,suggestion),fingerprint=JSON.stringify(suggestion);
 if(capture.applied.has(fingerprint))return;
 const pending=capture.inFlight.get(fingerprint);if(pending)return pending;
 const run=async()=>{
 const preview=previewId?capture.previews.get(previewId):undefined;
 if(previewId&&(!preview||preview.suggestion!==fingerprint))throw Error('旧预览已过期，请重新应用修改。');
 const expectedRevision=preview?.revision??capture.host.revision();
 if(capture.host.revision()!==expectedRevision)throw Error('文档已有新修改，请重新应用；当前内容均已保留。');
 if(suggestion.type==='operation'){
  const batch={operations:suggestion.operations as unknown as AutomationOperation[],expectedRevision};
  await capture.host.prepare?.(batch);
  const result=capture.host.execute(batch);
  if(!result.ok){const failed=result.results.find(r=>r.status==='error');throw Error(failed?.status==='error'?'编辑器未执行此操作：'+failed.error.message:'编辑器拒绝该批修改，文档保持原样。');}
 }else{
  const surface=(editor as DocxEditorInstance).surface,scope=editor.getActiveScope(),selection=surface?.state().selection;
  let command={...suggestion.command} as unknown as EditorCommand;
  const restoreSelection=()=>{if(selection){editor.setActiveScope(scope);const result=editor.exec({type:'setSelection',range:selection});if(!result.ok){const current=(editor as DocxEditorInstance).surface?.state().selection;if(current)editor.exec({type:'setSelection',range:{anchor:current.head,head:current.head}});}}};
  try{
  const positional=(value:unknown):boolean=>Array.isArray(value)?value.some(positional):!!value&&typeof value==='object'&&(Object.keys(value).some(k=>['offset','selectionOffset','path','paragraphIndex','expectedPackageRevision'].includes(k))||Object.values(value).some(positional));
  if(positional(command)&&capture.host.revision()!==capture.context.revision)throw Error('该命令使用发送时的具体位置，文档已变化，请重新发送要求；当前草稿已保留。');
  if(command.type==='setWatermark'&&command.watermark&&typeof command.watermark.imageData==='string'){const encoded=command.watermark.imageData as string;if(encoded.length>4*1024*1024)throw Error('水印图片超过 3 MB。');command={...command,watermark:{...command.watermark,imageData:Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))}};}
  if(!suggestion.target&&!documentCommands.has(command.type))throw Error('该编辑器操作需要指定快照中的目标段落及开头/结尾，未修改文档。');
  if(suggestion.target&&'span' in suggestion.target){
   const selected=capture.host.execute({operations:[{op:'selectSpan',span:suggestion.target.span,mode:suggestion.target.at==='whole'?'select':suggestion.target.at} as unknown as AutomationOperation],expectedRevision});
   if(!selected.ok)throw Error('无法定位当前目标，文档未修改，请重新发送要求。');
  }else if(suggestion.target&&'paragraphId' in suggestion.target){
   const target=suggestion.target;
   // Native-only commands explicitly target an engine paragraph; no DOM focus,
   // keyboard interception, or global root scrolling is added.
   const index=Number(/^paragraph:(\d+)$/.exec(target.paragraphId)?.[1]);
   const values=editor.query({type:'paragraphs'}),terms=values.map(p=>p.text),found=editor.findMatches(terms,{matchCase:true});
   const p=values.map((v,i)=>({v,match:found[i]?.find(m=>!m.scope&&m.paragraphIndex===i&&m.start===0&&m.length===v.text.length)})).find((p,i)=>p.match&&'block:'+p.match.blockId===target.paragraphId||Number.isFinite(index)&&i===index);
   if(!p?.match)throw Error('目标段落无法精确定位，请重新发送要求。');
   const offset=target.at==='start'?0:p.v.text.length,position={paragraphId:p.match.blockId,offset};
   const select=editor.exec({type:'setSelection',range:{anchor:position,head:position}});if(!select.ok)throw Error('目标位置不可编辑。');
  }
  if(command.type==='insertImage'||command.type==='replaceImage'){
   const encoded=(suggestion.command as Json).data;if(typeof encoded!=='string'||encoded.length>4*1024*1024)throw Error('图片须使用不超过 3 MB 的 base64 数据。');
   const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0)),image={...command,data:bytes,expectedPackageRevision:expectedRevision};
   const can=editor.canExecuteImageCommand(image);if(!can.ok)throw Error(can.reason);const pending=editor.executeImageCommand(image);restoreSelection();const result=await pending;if(!result.ok)throw Error(result.reason);
  }else{const can=editor.can(command);if(!can.ok)throw Error(can.reason);const result=editor.exec(command);if(!result.ok)throw Error(result.reason);}
  }finally{if(command.type!=='insertImage'&&command.type!=='replaceImage')restoreSelection();}
 }
 rememberWordAssistance(editor,expectedRevision);capture.applied.add(fingerprint);capture.previews.delete(previewId!);
 };
 const task=Promise.resolve().then(run);capture.inFlight.set(fingerprint,task);
 try{await task;}finally{capture.inFlight.delete(fingerprint);}
}
export function disposeWordAutomation(editor:Editor){for(const value of captures.get(editor)??[])value.host.dispose();captures.delete(editor);}
