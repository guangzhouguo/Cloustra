import {sheetContextSchema,sheetSuggestionSchema,analysisSuggestionSchema} from './sheet-assistance.js';
import {z} from 'zod';
import catalog from './word-operation-catalog.json' with {type:'json'};
export const WORD_OPERATION_CATALOG=catalog;
const contracts=catalog.operations as Record<string,{parameters:string;variants:Array<{fields:string[];required:string[]}>}>;
/** JSON only: no executable values, prototype keys, non-finite values or unbounded nesting. */
export function safeWordJson(value:unknown):boolean{
 const queue:Array<[unknown,number]>=[[value,0]];let nodes=0;
 while(queue.length){const [item,depth]=queue.pop()!;if(++nodes>120000||depth>24)return false;
  if(item===null||typeof item==='boolean')continue;
  if(typeof item==='string'){if(item.length>4*1024*1024)return false;continue;}
  if(typeof item==='number'){if(!Number.isFinite(item))return false;continue;}
  if(typeof item!=='object')return false;
  if(Array.isArray(item)){if(item.length>10000)return false;for(const child of item)queue.push([child,depth+1]);}
  else{if(Object.getPrototypeOf(item)!==Object.prototype&&Object.getPrototypeOf(item)!==null)return false;for(const [key,child]of Object.entries(item)){if(['__proto__','prototype','constructor'].includes(key)||key.length>200)return false;queue.push([child,depth+1]);}}
 }
 return true;
}
/** Numeric positions must be stamped at capture time; semantic edges remain live. */
export function wordEndpointsAreStamped(value:unknown,revision:number):boolean{
 if(Array.isArray(value))return value.every(item=>wordEndpointsAreStamped(item,revision));
 if(!value||typeof value!=='object')return true;
 const object=value as Record<string,unknown>;
 if('paragraph' in object&&'offset' in object&&object.readAt!==revision)return false;
 return Object.values(object).every(item=>wordEndpointsAreStamped(item,revision));
}
const json=z.unknown().refine(safeWordJson,'操作必须是有界 JSON 数据');
export const wordOperationSchema=z.record(z.string(),z.unknown()).superRefine((value,ctx)=>{
 const schema=typeof value.op==='string'&&Object.hasOwn(contracts,value.op)?contracts[value.op]:undefined;
 if(!safeWordJson(value)||!schema||!schema.variants.some(v=>v.required.every(k=>k in value)&&Object.keys(value).every(k=>v.fields.includes(k))))ctx.addIssue({code:'custom',message:'文档操作不存在、参数缺失或含有未知字段。'});
});
export const wordContextSchema=z.object({version:z.literal(2),id:z.string().uuid(),revision:z.number().int().nonnegative(),engineVersion:z.string().max(40),capabilities:json,document:json,body:json,records:z.array(z.object({query:wordOperationSchema,result:json}).strict()).max(8000)}).strict();
export type WordContext=z.infer<typeof wordContextSchema>;
export const wordParagraphSchema=z.object({id:z.string().min(1).max(128),text:z.string().max(12000)}).strict();
export const wordSnapshotSchema=z.object({paragraphs:z.array(wordParagraphSchema).max(1000),context:wordContextSchema.optional(),sheet:sheetContextSchema.optional()}).strict();
export type WordSnapshot=z.infer<typeof wordSnapshotSchema>;
export const wordAssistanceRequestSchema=z.object({requestId:z.string().uuid(),revision:z.number().int().min(0),targetThreadId:z.string().uuid(),note:z.string().trim().min(1).max(12000),mode:z.enum(['edit','analyze']).optional(),paragraphs:z.array(wordParagraphSchema).max(1000),context:wordContextSchema.optional(),sheet:sheetContextSchema.optional()}).strict().superRefine((value,ctx)=>{
 if(value.context&&value.sheet||!value.context&&!value.sheet&&!value.paragraphs.length||new Set(value.paragraphs.map(p=>p.id)).size!==value.paragraphs.length||new TextEncoder().encode(JSON.stringify(value)).length>(value.context||value.sheet?1536*1024:192*1024))ctx.addIssue({code:'custom',message:'文档快照过大、为空或段落标识重复，请缩小文档后重试。'});
});
export const wordTextSuggestionSchema=z.object({id:z.string().min(1).max(128),paragraphId:z.string().min(1).max(128),before:z.string().max(12000),after:z.string().max(12000)}).strict().refine(v=>v.before!==v.after,'建议必须包含实际文字修改');
export const wordActionSuggestionSchema=z.object({id:z.string().min(1).max(128),type:z.literal('operation'),snapshotId:z.string().uuid(),title:z.string().min(1).max(200),description:z.string().max(2000).optional(),operations:z.array(wordOperationSchema).min(1).max(32)}).strict().refine(value=>value.operations.some(op=>(catalog.commands as string[]).includes(String(op.op))),'建议中须包含实际文档操作');
function validNativeFields(value:Record<string,unknown>){
 const entry=(catalog.nativeCommands as Record<string,{fields?:string[];required?:string[]}>)[String(value.type)];
 return !entry.fields||Object.keys(value).every(key=>entry.fields!.includes(key))&&entry.required!.every(key=>Object.hasOwn(value,key));
}
export const wordNativeSuggestionSchema=z.object({id:z.string().min(1).max(128),type:z.literal('editor-command'),snapshotId:z.string().uuid(),title:z.string().min(1).max(200),description:z.string().max(2000).optional(),command:z.record(z.string(),z.unknown()).refine(value=>safeWordJson(value)&&typeof value.type==='string'&&Object.hasOwn(catalog.nativeCommands,value.type)&&validNativeFields(value),'编辑器命令不在已发布的文档操作中'),target:z.union([z.object({paragraphId:z.string().min(1).max(128),at:z.enum(['start','end'])}).strict(),z.object({span:z.record(z.string(),z.unknown()).refine(safeWordJson),at:z.enum(['start','end','whole'])}).strict()]).optional()}).strict();
export const wordUnsupportedSuggestionSchema=z.object({id:z.string().min(1).max(128),type:z.literal('unsupported'),title:z.string().min(1).max(200),reason:z.string().min(1).max(2000)}).strict();
export const wordSuggestionSchema=z.union([wordTextSuggestionSchema,wordActionSuggestionSchema,wordNativeSuggestionSchema,wordUnsupportedSuggestionSchema,sheetSuggestionSchema,analysisSuggestionSchema]);
export const wordSuggestionFileSchema=z.object({suggestions:z.array(wordSuggestionSchema).max(100),summary:z.string().max(2000).optional()}).strict();
export type WordParagraph=z.infer<typeof wordParagraphSchema>;
export type WordTextSuggestion=z.infer<typeof wordTextSuggestionSchema>;
export type WordActionSuggestion=z.infer<typeof wordActionSuggestionSchema>;
export type WordNativeSuggestion=z.infer<typeof wordNativeSuggestionSchema>;
export type WordExecutableSuggestion=WordActionSuggestion|WordNativeSuggestion;
// Replacing/deleting content cannot be rebased merely by refreshing a preview.
// Formatting and semantic insertions preserve subsequent typing; destructive
// changes require a fresh capture. Legacy text proposals use three-way merging.
const destructiveOperations=new Set(['removeDocumentInformation','deleteInlinePicture','deleteField','updateFieldResult','proposeDeletion','proposeReplacement','replaceSpan','replaceStoryBlocks','deleteParagraph','deleteNote','deleteComment','acceptRevision','rejectRevision','resolveRevisionBatch','acceptAllRevisions','rejectAllRevisions','setContentControlValue','deleteContentControl','updateTable','updateTableCell']);
const destructiveNativeCommands=new Set(['replaceText','deleteText','proposeReplacement','proposeDeletion','replaceAllMatches','mergeParagraphs','deleteRow','deleteColumn','deleteTable','mergeCells','acceptRevision','rejectRevision','acceptAllRevisions','rejectAllRevisions','resolveAllReviewChanges','setContentControlValue','removeContentControl','removeRepeatingSectionItem','replaceImage','deleteImage','deleteNote','convertNote','convertAllNotes','applyVariables']);
export function wordOperationNeedsFreshSnapshot(suggestion:WordExecutableSuggestion):boolean{
 return suggestion.type==='operation'?suggestion.operations.some(op=>destructiveOperations.has(String(op.op))):destructiveNativeCommands.has(String(suggestion.command.type));
}
export type WordSuggestion=z.infer<typeof wordSuggestionSchema>;
export type WordAssistanceRequest=z.infer<typeof wordAssistanceRequestSchema>;
export const wordAssistanceResultSchema=z.object({requestId:z.string().uuid().optional(),status:z.enum(['idle','waiting','ready','failed','unknown']),note:z.string().max(12000).optional(),targetThreadId:z.string().uuid().optional(),suggestions:z.array(wordSuggestionSchema).max(100),summary:z.string().max(2000).optional()}).strict();
export type WordAssistanceResult=z.infer<typeof wordAssistanceResultSchema>;
export const wordActionPreviewSchema=z.object({id:z.string().uuid(),revision:z.number().int().nonnegative(),changedSinceRequest:z.boolean(),title:z.string(),operations:z.array(json),current:z.array(json)}).strict();
export type WordActionPreview=z.infer<typeof wordActionPreviewSchema>;
export interface WordAssistanceEditor {snapshot():Promise<WordSnapshot>;exportFile?():Promise<File>;undoLast?():Promise<void>;apply(suggestion:WordSuggestion,previewId?:string):Promise<void>}

/** Conservative three-way text edit. Concurrent edits on the same range are
 * refused; one disjoint user edit is retained. No approximate/fuzzy replacement. */
export function mergeWordSuggestion(base:string,proposed:string,current:string):{start:number;end:number;text:string}|null{
 const delta=(before:string,after:string)=>{const a=Array.from(before),b=Array.from(after);let prefix=0,end=a.length,tail=b.length;while(prefix<end&&prefix<tail&&a[prefix]===b[prefix])prefix++;while(end>prefix&&tail>prefix&&a[end-1]===b[tail-1]){end--;tail--;}return {start:a.slice(0,prefix).join('').length,end:a.slice(0,end).join('').length,text:b.slice(prefix,tail).join('')};};
 if(current===proposed)return {start:0,end:0,text:''};
 const ai=delta(base,proposed);if(current===base)return ai;
 const local=delta(base,current);
 // Boundary insertions are ambiguous too: keep both versions for manual review.
 if(ai.end<local.start)return ai;
 if(local.end<ai.start){const shift=local.text.length-(local.end-local.start);return {...ai,start:ai.start+shift,end:ai.end+shift};}
 return null;
}
