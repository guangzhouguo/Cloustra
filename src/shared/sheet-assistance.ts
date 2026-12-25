import {z} from 'zod';
import {officeStyleSchema} from './office-format.js';
export const sheetValueSchema=z.object({text:z.string().max(20000),valueType:z.enum(['string','number','formula']),style:officeStyleSchema}).strict();
const cellId=z.string().regex(/^sheet:[1-9]\d*:cell:[A-Z]{1,3}[1-9]\d{0,6}$/);
export const sheetContextSchema=z.object({id:z.string().uuid(),sectionId:z.string().regex(/^sheet:[1-9]\d*$/),title:z.string().max(200),range:z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/),worksheets:z.array(z.object({id:z.string(),title:z.string().max(200)}).strict()).max(256),cells:z.array(z.object({id:cellId,address:z.string(),value:sheetValueSchema}).strict()).min(1).max(500)}).strict().refine(v=>new Set(v.cells.map(c=>c.id)).size===v.cells.length&&v.cells.every(c=>c.id===v.sectionId+':cell:'+c.address),'单元格必须属于所选工作表且不能重复');
export const sheetSuggestionSchema=z.object({id:z.string().min(1).max(128),type:z.literal('cells'),snapshotId:z.string().uuid(),title:z.string().min(1).max(200),description:z.string().max(2000).optional(),changes:z.array(z.object({cellId,before:sheetValueSchema,after:sheetValueSchema}).strict()).min(1).max(500)}).strict().refine(v=>new Set(v.changes.map(c=>c.cellId)).size===v.changes.length,'同一单元格不能重复修改');
export const analysisSuggestionSchema=z.object({id:z.string().min(1).max(128),type:z.literal('analysis'),title:z.string().min(1).max(200),text:z.string().min(1).max(20000)}).strict();
export type SheetContext=z.infer<typeof sheetContextSchema>;
export type SheetSuggestion=z.infer<typeof sheetSuggestionSchema>;
