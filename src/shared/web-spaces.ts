import {z} from 'zod';
export const spaceId=z.string().uuid();
const sourceIdentity=z.string().max(120).regex(/^\d+:\d+:-?\d+$/);
export const spacePath=z.string().max(240).refine(value=>value===''||value===value.normalize('NFC')&&value.split('/').length<=16&&value.split('/').every(p=>!!p&&!p.startsWith('.')&&!/[\\:\u0000-\u001f\u007f<>"|?*]/u.test(p)&&!/[. ]$/.test(p)&&!/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)),'文件路径无效');
export const spaceTheme=z.object({template:z.enum(['library','portfolio','project']).default('library'),accent:z.string().regex(/^#[0-9a-f]{6}$/i).default('#316d61'),background:z.string().regex(/^#[0-9a-f]{6}$/i).default('#f4f6f2'),columns:z.number().int().min(1).max(4).default(3),layout:z.enum(['cards','list']).default('cards')}).strict();

// A published page has its own canvas, including when embedded in a dark workspace.
export function spacePageColors(theme: Pick<z.infer<typeof spaceTheme>, 'background' | 'accent'>) {
 const luminance = (hex: string) => {
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
   .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
  return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
 };
 const background = luminance(theme.background);
 const contrast = (color: string) => {
  const other = luminance(color);
  return (Math.max(background, other) + .05) / (Math.min(background, other) + .05);
 };
 const dark = contrast('#ffffff') >= 4.5 && contrast('#20242c') < 4.5;
 const ink = dark ? '#ffffff' : contrast('#20242c') >= 4.5 ? '#20242c' : '#000000';
 return {ink, link: contrast(theme.accent) >= 4.5 ? theme.accent : ink, dark};
}
export const spaceBlock=z.object({id:spaceId,type:z.enum(['text','files','link','media']),title:z.string().max(200).default(''),text:z.string().max(12000).default(''),fileIds:z.array(spaceId).max(1000).default([]),pageId:spaceId.optional()}).strict();
export const spacePage=z.object({id:spaceId,parentId:spaceId.optional(),coverFileId:spaceId.optional(),title:z.string().trim().min(1).max(120),description:z.string().max(12000).default(''),blocks:z.array(spaceBlock).max(200)}).strict();
export const spaceFile=z.object({id:spaceId,sourceId:spaceId,sourceIdentity:sourceIdentity.optional(),path:spacePath,name:z.string().min(1).max(240),note:z.string().max(4000).default(''),tags:z.array(z.string().trim().min(1).max(80)).max(32).default([]),relations:z.array(z.object({fileId:spaceId,label:z.string().min(1).max(80)}).strict()).max(32).default([])}).strict();
export const spaceDocument=z.object({version:z.literal(1),id:spaceId,revision:z.number().int().nonnegative(),title:z.string().trim().min(1).max(120),description:z.string().max(12000).default(''),theme:spaceTheme,homePageId:spaceId,pages:z.array(spacePage).min(1).max(200),files:z.array(spaceFile).max(10000)}).strict().superRefine((v,c)=>{
 const pages=new Map(v.pages.map(p=>[p.id,p])),files=new Set(v.files.map(f=>f.id)),blocks=v.pages.flatMap(p=>p.blocks.map(b=>b.id));
 if(pages.size!==v.pages.length||files.size!==v.files.length||new Set(blocks).size!==blocks.length||!pages.has(v.homePageId))c.addIssue({code:'custom',message:'页面或文件身份无效'});
 for(const p of v.pages){if(p.coverFileId&&!files.has(p.coverFileId))c.addIssue({code:'custom',message:'封面文件不存在'});let parent=p.parentId;const seen=new Set([p.id]);while(parent){if(!pages.has(parent)||seen.has(parent)){c.addIssue({code:'custom',message:'页面层级无效'});break;}seen.add(parent);parent=pages.get(parent)?.parentId;}
  for(const b of p.blocks)if(b.fileIds.some(id=>!files.has(id))||b.type==='link'&&(!b.pageId||!pages.has(b.pageId)))c.addIssue({code:'custom',message:'页面引用不存在'});
 }
 for(const f of v.files)if(f.relations.some(r=>!files.has(r.fileId)))c.addIssue({code:'custom',message:'文件关系不存在'});
});
export type SpaceDocument=z.infer<typeof spaceDocument>;
export type SpaceFile=z.infer<typeof spaceFile>;
export type SpacePage=z.infer<typeof spacePage>;
export const sourceReference=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('registered'),threadId:spaceId,fileId:z.string().min(1).max(500)}).strict(),
 z.object({kind:z.literal('path'),path:z.string().min(1).max(4096),directory:z.boolean(),identity:sourceIdentity.optional()}).strict(),
]);
export type SpaceSource=z.infer<typeof sourceReference>;
export const shareSpaceInput=z.object({requestId:spaceId,pageIds:z.array(spaceId).max(200),fileIds:z.array(spaceId).max(1000),download:z.boolean(),includeChildren:z.boolean().default(false),expiresAt:z.number().int().positive().optional()}).strict();
export type ShareSpaceInput=z.input<typeof shareSpaceInput>;
export function safeSpacePath(value:string){return spacePath.parse(value);}
export function canonicalSpace(value:unknown):string{if(Array.isArray(value))return '['+value.map(canonicalSpace).join(',')+']';if(value&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+canonicalSpace(v)).join(',')+'}';return JSON.stringify(value);}
