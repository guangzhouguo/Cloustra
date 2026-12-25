import {collectionQuery} from './collection.js';
import {z} from 'zod';
import {contract} from './contracts.js';
import {hostPathSchema as pathSchema} from './extensions.js';
import type {PaintOverviewScale} from '../paint.js';
const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/);
export const sourceSchema=z.union([z.object({path:z.string().max(4096)}).strict(),z.object({paintId:uuid}).strict(),z.object({threadId:uuid,documentId:uuid,revision:z.number().int().min(0).max(100)}).strict()]);
export const rectSchema=z.object({x:z.number().int().min(0),y:z.number().int().min(0),width:z.number().int().min(1).max(2048),height:z.number().int().min(1).max(2048)}).strict();
export const sourceQuery=z.object({source:z.string().max(6000).transform((s,ctx)=>{try{return JSON.parse(s);}catch{ctx.addIssue({code:'custom',message:'文件选择无效'});return z.NEVER;}}).pipe(sourceSchema),revision:z.string().regex(/^[a-f0-9]{64}$/).optional(),live:z.literal('1').optional(),overviewSize:z.enum(['256','512','1024']).default('1024').transform(Number),overviewScale:z.enum(['0.1','0.2','0.3','0.4','0.5','0.6','0.7','0.8','0.9','1']).transform(v=>Number(v) as PaintOverviewScale).optional()}).strict();
export const requestSchema=z.object({source:sourceSchema,revision:z.string().regex(/^[a-f0-9]{64}$/),rect:rectSchema,syncOriginal:z.boolean().optional(),scale:z.union([z.literal(.25),z.literal(.5),z.literal(1)]).default(1)}).strict();
const noQuery=z.object({}).strict();
/** Public domain destinations; business validators remain shared with HTTP handlers. */
export const PAINT_CONTRACTS=[
 contract('paint.getPaintFiles','GET','/api/paint/files',{params:z.object({}).strict(),query:z.object({path:pathSchema.optional(),offset:z.coerce.number().int().min(0).max(1000000).default(0)}).strict(),bodyLimit:524288}),
 contract('paint.getPaintFile','GET','/api/paint/file',{params:z.object({}).strict(),query:z.object({path:pathSchema}).strict(),bodyLimit:524288,responseKind:'file'}),
 contract('paint.getPaintLibrary','GET','/api/paint/library',{params:z.object({}).strict(),query:collectionQuery,bodyLimit:524288}),
 contract('paint.postPaintLibraryOpen','POST','/api/paint/library/open',{params:z.object({}).strict(),query:noQuery,body:z.union([z.object({path:pathSchema,layered:z.literal(true)}).strict(),z.object({path:pathSchema}).strict()]),bodyLimit:8192}),
 contract('paint.postPaintLibraryUpload','POST','/api/paint/library/upload',{params:z.object({}).strict(),query:z.object({id:uuid.optional(),revision:hash.optional(),membership:z.literal('deferred').optional(),name:z.string().optional(),mime:z.string().optional()}).strict().refine(v=>!!v.id===!!v.revision),body:z.undefined(),bodyKind:'binary',bodyLimit:52428800}),
 contract('paint.getPaintLibraryByIdFile','GET','/api/paint/library/:id/file',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({revision:hash.optional()}).strict(),bodyLimit:524288,responseKind:'file'}),
 contract('paint.getPaintLibraryByIdThumbnail','GET','/api/paint/library/:id/thumbnail',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({revision:hash.optional()}).strict(),bodyLimit:524288,responseKind:'file'}),
 contract('paint.deletePaintLibraryById','DELETE','/api/paint/library/:id',{params:z.object({id:z.string().uuid()}).strict(),query:noQuery,body:z.unknown(),bodyLimit:524288}),
 contract('paint.postPaintCanvas','POST','/api/paint/canvas',{params:z.object({}).strict(),query:z.object({threadId:uuid.optional(),paintId:uuid.optional(),revision:hash.optional(),library:z.literal('1').optional(),membership:z.literal('deferred').optional(),name:z.string().optional(),mime:z.string().optional()}).strict().refine(v=>!!v.paintId===!!v.revision),body:z.undefined(),bodyKind:'binary',bodyLimit:52428800}),
 contract('paint.getPaintSource','GET','/api/paint/source',{params:z.object({}).strict(),query:sourceQuery,bodyLimit:524288}),
 contract('paint.getPaintOverview','GET','/api/paint/overview',{params:z.object({}).strict(),query:sourceQuery,bodyLimit:524288,responseKind:'file'}),
 contract('paint.postPaintRegions','POST','/api/paint/regions',{params:z.object({}).strict(),query:noQuery,body:requestSchema,bodyLimit:12288}),
 contract('paint.getPaintRegionsByIdImage','GET','/api/paint/regions/:id/image',{params:z.object({id:z.string().uuid()}).strict(),query:noQuery,bodyLimit:524288,responseKind:'file'}),
 contract('paint.postPaintRegionsByIdCompose','POST','/api/paint/regions/:id/compose',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({expectedRevision:hash.optional(),name:z.string().optional(),mime:z.string().optional()}).strict(),body:z.undefined(),bodyKind:'binary',bodyLimit:52428800}),
 contract('paint.getPaintLayeredRegionsByIdImage','GET','/api/paint/layered/regions/:id/image',{params:z.object({id:z.string().uuid()}).strict(),query:noQuery,bodyLimit:524288,responseKind:'file'}),
 contract('paint.getPaintLayeredByIdOverview','GET','/api/paint/layered/:id/overview',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({revision:hash,side:z.coerce.number().int().min(1).max(2048).default(1024)}).strict(),bodyLimit:524288,responseKind:'file'}),
 contract('paint.getPaintLayeredById','GET','/api/paint/layered/:id',{params:z.object({id:z.string().uuid()}).strict(),query:noQuery,bodyLimit:524288}),
 contract('paint.postPaintLayeredByIdExport','POST','/api/paint/layered/:id/export',{params:z.object({id:z.string().uuid()}).strict(),query:noQuery,body:z.unknown(),bodyLimit:524288}),
 contract('paint.getPaintLayeredByIdExport','GET','/api/paint/layered/:id/export',{params:z.object({id:z.string().uuid()}).strict(),query:noQuery,bodyLimit:524288}),
 contract('paint.getPaintLayeredByIdExportFile','GET','/api/paint/layered/:id/export/file',{params:z.object({id:z.string().uuid()}).strict(),query:z.object({revision:hash.optional()}).strict(),bodyLimit:524288,responseKind:'file'}),
];
