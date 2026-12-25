import {z} from 'zod';
export const FILE_APPS=[
 {id:'safari',name:'Safari',basis:'下载来源'},
 {id:'wps',name:'WPS',basis:'可打开格式'},
 {id:'nutstore',name:'坚果云',basis:'同步目录'},
 {id:'preview',name:'预览',basis:'可打开格式'},
 {id:'vscode',name:'VS Code',basis:'可打开格式'},
] as const;
export const fileApp=z.enum(['safari','wps','nutstore','preview','vscode']);
export const FILE_TYPES=[['all','全部'],['document','文档'],['sheet','表格'],['slides','演示'],['pdf','PDF'],['image','图片'],['media','音视频'],['code','代码'],['data','数据'],['archive','压缩包'],['other','其他']] as const;
export const fileType=z.enum(FILE_TYPES.map(([id])=>id));
export type FileType=z.infer<typeof fileType>;
export const centerFormat=z.enum(['document','sheet','slides','pdf','image','media','code','data','archive','other']);
export type CenterFormat=z.infer<typeof centerFormat>;
export function fileFormat(name:string):CenterFormat{
 if(/\.pdf$/i.test(name))return 'pdf';
 if(/\.(xlsx?|xlsm|ods|numbers|csv|tsv)$/i.test(name))return 'sheet';
 if(/\.(pptx?|odp|key)$/i.test(name))return 'slides';
 if(/\.markdown$/i.test(name))return 'document';
 const type=managedFileType(name);
 return type==='all'?'other':type;
}
const key=z.string().regex(/^[a-f0-9]{64}$/);
const unique=<T>(values:T[])=>new Set(values).size===values.length;
export const fileCollection=z.object({
 id:z.string().uuid(),name:z.string().trim().min(1).max(80),mode:z.enum(['manual','rules']),
 keywords:z.array(z.string().trim().min(1).max(80)).max(32),directory:z.string().trim().max(4096),
 app:z.union([fileApp,z.literal('')]),type:fileType,byFormat:z.literal(true).optional(),
 included:z.array(key).max(2000).refine(unique),excluded:z.array(key).max(2000).refine(unique),
}).strict().refine(s=>s.mode!=='rules'||!!(s.keywords.length||s.directory||s.app||s.type!=='all'),'请至少设置一条收录条件。');
export const fileManagerSettings=z.object({revision:z.number().int().nonnegative(),pins:z.array(fileApp).max(5).refine(unique),collections:z.array(fileCollection).max(32)}).strict()
 .refine(s=>unique(s.collections.map(c=>c.id))&&unique(s.collections.map(c=>c.name.toLocaleLowerCase())),'分类名称或编号重复。');
export type FileManagerSettings=z.infer<typeof fileManagerSettings>;
export type FileCollection=z.infer<typeof fileCollection>;
export const mspaceQueryFields={mspace:z.literal('1').optional(),owner:z.string().uuid().optional()};
export const managerQuery=z.object({...mspaceQueryFields,scope:z.enum(['session','project','computer']).default('session'),app:z.union([fileApp,z.literal('')]).default(''),collection:z.union([z.string().uuid(),z.literal('')]).default(''),type:fileType.default('all'),q:z.string().max(200).default(''),offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict();
export type ManagerQuery=z.input<typeof managerQuery>;
export interface ManagedFile {
 id:string;key:string;name:string;threadId:string;documentId?:string;sourcePath:string;available:boolean;previewUrl?:string;
 type:FileType;apps:string[];updatedAt?:string;size?:number;fileVersion?:string;metadataDeferred?:boolean;inSpace?:boolean;favorite?:boolean;lastUsed?:string;
 delivered?:boolean;processFile?:boolean;
}
export interface FileSession {threadId:string;count:number;title?:string;projectName?:string}
export interface FileManagerPage {
 picker?:'normal'|'all';processCount?:number;
 sessions?:FileSession[];projectOf?:string;
 items:ManagedFile[];total:number;nextOffset:number|null;settings:FileManagerSettings;
 apps:Array<{id:string;name:string;basis:string;count:number}>;
 collections:Array<{id:string;count:number}>;types:Array<{id:FileType;count:number}>;
 discoveryAvailable:boolean;
}
export function managedFileType(name:string):FileType{
 const ext=name.split('.').pop()?.toLowerCase()??'';
 if(/^(pdf|docx?|pptx?|xlsx?|odt|ods|odp|rtf|txt|md|epub|mobi|pages|numbers|key|tex|bib|bbl|note|ntb)$/.test(ext))return 'document';
 if(/^(png|jpe?g|gif|webp|heic|heif|tiff?|bmp|svg|raw|psd|avif)$/.test(ext))return 'image';
 if(/^(mp4|mov|mkv|webm|avi|m4v|mp3|m4a|wav|aac|flac|ogg|aiff)$/.test(ext))return 'media';
 if(/^(py|[cm]?[jt]sx?|sh|zsh|bash|go|rs|swift|c|h|cpp|hpp|java|rb|php|html?|css|scss|sql|ipynb)$/.test(ext)||/^(dockerfile|makefile)$/i.test(name))return 'code';
 if(/^(csv|tsv|jsonl?|yaml|yml|toml|xml|sqlite3?|db|parquet|hdf5|h5|npy|npz|mat)$/.test(ext))return 'data';
 if(/^(zip|7z|rar|tar|gz|bz2|xz|tgz)$/.test(ext))return 'archive';
 return 'other';
}
export function collectionMatches(file:ManagedFile,set:FileCollection){
 if(set.excluded.includes(file.key))return false;
 if(set.included.includes(file.key))return true;
 if(set.mode==='manual')return false;
 // Existing collections predate the sheet / PDF / slides split. Keep their
 // inclusion rules stable until the user explicitly changes the format.
 const type=set.byFormat?file.type:managedFileType(file.name);
 const base=set.directory.replace(/\/+$/,'');
 return (!base||file.sourcePath===base||file.sourcePath.startsWith(base+'/'))&&(!set.app||file.apps.includes(set.app))&&(set.type==='all'||type===set.type)&&(!set.keywords.length||set.keywords.some(k=>file.name.toLocaleLowerCase().includes(k.toLocaleLowerCase())));
}

export const fileManagerPreferences=z.object({revision:z.number().int().nonnegative(),grouping:z.enum(['apps','types','custom','all'])}).strict();
export type FileManagerPreferences=z.infer<typeof fileManagerPreferences>;
