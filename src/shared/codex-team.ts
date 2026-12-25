import {z} from 'zod';

export const teamCreateSchema=z.object({
  requestId:z.string().uuid(), goal:z.string().trim().min(1).max(6000),
  projectId:z.string().uuid().nullable().default(null), publicResearch:z.union([z.boolean(),z.literal('auto')]).optional(),
}).strict().refine(v=>!v.publicResearch||!v.projectId,'公开网页取数使用独立目录。');
const taskId=z.string().regex(/^t[1-8]$/);
const relativeFile=z.string().min(1).max(240).refine(p=>p.split('/').every(s=>s.length>0&&!s.startsWith('.')&&!/[\\:\x00-\x1f]/.test(s)));
const labels=z.array(z.string().trim().min(1).max(48)).max(12).refine(v=>new Set(v).size===v.length);
export const collectionSchema=z.object({
  segments:labels.pipe(z.array(z.string()).min(1)),fields:labels.pipe(z.array(z.string()).min(2)),
  windows:z.array(z.object({segment:z.string(),field:z.string(),start:z.iso.date(),end:z.iso.date()}).strict()).max(12).optional(),
  chart:z.object({x:z.string(),y:z.string(),series:z.string()}).strict().optional(),
}).strict().refine(v=>!v.windows||new Set(v.windows.map(w=>w.segment)).size===v.windows.length&&v.windows.every(w=>
  v.segments.includes(w.segment)&&v.fields.includes(w.field)&&w.start<=w.end&&Date.parse(w.end)-Date.parse(w.start)<=366*86400000),'采集日期范围或字段无效。')
.refine(v=>!v.chart||Object.values(v.chart).every(k=>v.fields.includes(k)),'图表字段必须出现在采集字段中。');
export type CollectionSpec=z.infer<typeof collectionSchema>;
export interface VerifiedCollection {counts:Record<string,number>; samples?:{segment:string;url:string;observedAt:string;values:Record<string,string>}[]; missingDates?:Record<string,string[]>; files:string[]}
export const workPlanSchema=z.object({
  mode:z.enum(['public_data','provided']).optional(),
  tasks:z.array(z.object({id:taskId, tier:z.enum(['hard','simple']), goal:z.string().trim().min(1).max(2000),
    acceptance:z.string().trim().min(1).max(1000),dependsOn:z.array(taskId).max(7),
    collect:collectionSchema.optional(),files:z.array(relativeFile).max(8).default([])}).strict()).max(8),
}).strict().superRefine(({tasks},ctx)=>{
  const seen=new Set<string>();
  for(const t of tasks){
    if(seen.has(t.id)||new Set(t.dependsOn).size!==t.dependsOn.length||t.dependsOn.some(d=>!seen.has(d)))
      ctx.addIssue({code:'custom',message:'任务编号必须唯一，依赖必须在本任务前列出。'});
    seen.add(t.id);
  }
});
// Preserve structured JSON evidence in the same bounded text format as older receipts.
const reportText=(limit:number)=>z.preprocess(value=>
  value&&typeof value==='object'&&Object.keys(value).length?JSON.stringify(value):value,
  z.string().trim().min(1).max(limit));
export const workerReportSchema=z.object({status:z.enum(['done','blocked']),result:reportText(8000),evidence:reportText(2000),gaps:z.array(z.object({segment:z.string().max(48),kind:z.enum(['tool_error','summary_only','no_records']),reason:z.string().trim().min(1).max(500)}).strict()).max(12).optional()}).strict();
export type WorkerReport=z.infer<typeof workerReportSchema>;
export type WorkItem=z.infer<typeof workPlanSchema>['tasks'][number];
export type TeamPhase='planning'|'workers'|'synthesis'|'completed'|'attention'|'stopped';
export interface TeamCall {
  id:string;sessionId:string|null;state:'queued'|'running'|'done'|'waiting'|'failed'|'unknown'|'stopped';
  error:string;output:string;
}
export interface TeamWorker extends WorkItem {provider:'codex'|'dsh';call:TeamCall;previous?:TeamCall;report?:WorkerReport;verified?:VerifiedCollection;clarification?:string;corrected?:boolean}
export interface TeamRun {
  id:string;goal:string;publicResearch?:boolean|'auto';projectId:string|null;revision:string|null;phase:TeamPhase;created:number;
  planCorrection?:string;lead:TeamCall;final:TeamCall;workers:TeamWorker[];error:string;result:string;
}
export const teamActionSchema=z.discriminatedUnion('action',[
  z.object({requestId:z.string().uuid(),action:z.literal('continue')}).strict(),z.object({requestId:z.string().uuid(),action:z.literal('stop')}).strict(),
  z.object({requestId:z.string().uuid(),action:z.literal('retry'),task:taskId}).strict(),
  z.object({requestId:z.string().uuid(),action:z.literal('promote'),task:taskId}).strict(),
]);
export type TeamAction=z.infer<typeof teamActionSchema>;
export const teamTerminal=(phase:TeamPhase)=>phase==='completed'||phase==='stopped';
