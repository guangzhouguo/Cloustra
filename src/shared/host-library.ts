import {z} from 'zod';
import {centerFormat,type CenterFormat} from './file-manager.js';
export {centerFormat,fileFormat,type CenterFormat} from './file-manager.js';
import {MAX_TEXT_BYTES,textEditableKind} from './uw-documents.js';

export const LIBRARY_TEXT_LIMIT=MAX_TEXT_BYTES;
export const LIBRARY_IMAGE_LIMIT=50*1024*1024;
export const LIBRARY_IMAGE_PIXELS=25_000_000;
export const libraryTextKind=(name:string)=>/\.markdown$/i.test(name)?'md':textEditableKind(name);
export function libraryImageFormat(name:string):'png'|'jpeg'|'webp'|undefined {
 if(/\.png$/i.test(name))return 'png';
 if(/\.jpe?g$/i.test(name))return 'jpeg';
 if(/\.webp$/i.test(name))return 'webp';
}

export const LIBRARY_UPLOAD_LIMIT=100*1024*1024;
export const LIBRARY_HISTORY_LIMIT=5;
const uuid=z.string().uuid();
export const libraryName=z.string().trim().min(1).max(180).refine(name=>name!=='.'&&name!=='..'&&!/[\\/:\u0000-\u001f\u007f]/u.test(name)&&!name.startsWith('.'),'请输入普通文件名，不含路径或隐藏文件前缀。');
const pickerFields={picker:z.enum(['normal','all']).optional(),collection:uuid.optional()};
export const centerFields={...pickerFields,fileOrigin:z.enum(['sessions','office']).optional(),projectOf:uuid.optional(),center:z.enum(['sessions','office','recent','favorites','search']).optional(),format:centerFormat.optional()};
export type CenterFilters=z.infer<z.ZodObject<typeof centerFields>>;
export const fileUse=z.object({requestId:uuid,id:z.string().min(1).max(100)}).strict();
export const bookmarkReference=z.object({requestId:uuid,id:z.string().min(1).max(100),enabled:z.boolean()}).strict();
export const libraryDraft=z.object({
 requestId:uuid,threadId:uuid,source:z.discriminatedUnion('kind',[
  z.object({kind:z.literal('library'),id:uuid,revision:z.number().int().positive()}).strict(),
  z.object({kind:z.literal('session'),id:z.string().min(1).max(100),version:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
 ]),
}).strict();
export type LibraryDraft=z.infer<typeof libraryDraft>;
export type DraftResult={threadId:string}&({document:import('./uw-documents.js').UwDocument}|{attachment:import('./types.js').Attachment});
export const draftImage=(name:string)=>/\.(jpe?g|png|gif|webp|heic|heif)$/i.test(name);
export const draftSizeLimit=(name:string)=>(draftImage(name)?20:50)*1024*1024;
export const libraryQuery=z.object({
 ...pickerFields,
 view:z.enum(['files','recent','favorites','photos','backups','trash']).default('files'),
 format:centerFormat.optional(),pick:z.literal('1').optional(),
 parentId:uuid.optional(),q:z.string().trim().max(200).default(''),offset:z.coerce.number().int().min(0).max(1000000).default(0),
}).strict();
export type LibraryQuery=z.input<typeof libraryQuery>;
const target=z.object({id:uuid,revision:z.number().int().positive()}).strict();
const targets=z.array(target).min(1).max(100).refine(items=>new Set(items.map(item=>item.id)).size===items.length,'文件不能重复选择。');
const request={requestId:uuid};
export const libraryAction=z.discriminatedUnion('action',[
 z.object({...request,action:z.literal('mkdir'),name:libraryName,parentId:uuid.optional()}).strict(),
 z.object({...request,action:z.literal('rename'),...target.shape,name:libraryName}).strict(),
 z.object({...request,action:z.literal('move'),items:targets,parentId:uuid.optional()}).strict(),
 z.object({...request,action:z.literal('copy'),items:targets,parentId:uuid.optional()}).strict(),
 z.object({...request,action:z.literal('trash'),items:targets}).strict(),
 z.object({...request,action:z.literal('restore'),items:targets}).strict(),
 z.object({...request,action:z.literal('favorite'),items:targets,enabled:z.boolean()}).strict(),
 z.object({...request,action:z.literal('restore-version'),...target.shape,versionId:uuid}).strict(),
]);
export type LibraryAction=z.infer<typeof libraryAction>;
export const libraryUploadQuery=z.object({...request,parentId:uuid.optional(),replaceId:uuid.optional(),revision:z.coerce.number().int().positive().optional(),
 category:z.enum(['file','backup']).default('file'),name:z.string().max(3000).optional(),mime:z.string().max(100).optional(),uploadId:uuid.optional(),
}).strict().refine(value=>!!value.replaceId===!!value.revision,'更新文件需要同时提供文件编号和版本。');
export interface LibraryEntry {
 collectionKey?:string;
 id:string;parentId:string|null;parentName?:string;name:string;kind:'file'|'folder';category:'file'|'backup';type:string;size:number;mime:string;
 revision:number;favorite:boolean;lastUsed?:string;createdAt:string;updatedAt:string;trashedAt:string|null;
}
export interface LibraryVersion {id:string;revision:number;size:number;createdAt:string}
export interface LibraryPage {items:LibraryEntry[];total:number;nextOffset:number|null;breadcrumbs:Array<{id:string;name:string}>;counts:{files:number;photos:number;backups:number;trash:number};uploadLimit:number;libraryOfficeEditing?:true;libraryTextEditing?:true;libraryImageEditing?:true;draftAttachments?:true}
export interface LibraryActionResult {items:LibraryEntry[]}
export interface LibraryPreview {entry:LibraryEntry;kind:'text'|'image'|'download';text?:string;truncated?:boolean}
export const libraryReferenceQuery=z.object({id:z.string().min(1).max(100),version:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict();
export const libraryImport=z.object({...request,parentId:uuid.optional(),path:z.string().min(1).max(4096).optional(),referenceId:z.string().min(1).max(100).optional()}).strict().refine(value=>Number(!!value.path)+Number(!!value.referenceId)===1,'请选择一个主机文件或已登记文件。');
export interface LibrarySourceStatus {id:string;name:string;state:'available'|'requires-client'|'requires-export';description:string}
export const libraryAttach=z.object({requestId:uuid,threadId:uuid,revision:z.number().int().positive()}).strict();
