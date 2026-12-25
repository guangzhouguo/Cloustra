import express from 'express';
import {z} from 'zod';
import {orchestrationAccess,localOperation} from './remote-access.js';
import {TaskFacade} from './task-facade.js';
import type {JevShadowPort} from './jev/shadow.js';
export function agentTaskRoutes(facade:TaskFacade,jev?:JevShadowPort){
 const r=express.Router();r.use(orchestrationAccess);r.use(express.json({limit:'32kb',inflate:false}));
 r.get('/capabilities',(req,res)=>{z.object({}).strict().parse(req.query);res.json(facade.capabilities(res.locals.accessMode==='local'));});
 r.get('/files',async(req,res)=>{
  if(!facade.fileLibrary){res.status(404).json({code:'TASK_FILES_UNAVAILABLE'});return;}
  const {q,offset}=z.object({q:z.string().max(200).default(''),offset:z.coerce.number().int().min(0).max(100000).default(0)}).strict().parse(req.query);
  res.json(await facade.fileLibrary.list(q,offset));
 });
 r.get('/',(req,res)=>{const query=z.object({summary:z.literal('true').optional()}).strict().parse(req.query);res.json(query.summary?facade.listSummary():facade.list());});
 r.get('/jev-shadow',(req,res)=>{
  if(!localOperation(req,res,false))return;
  z.object({}).strict().parse(req.query);res.json(jev?.report()??{mode:'shadow-only',enabled:false,reason:'DISABLED',records:[]});
 });
 r.post('/',async(req,res)=>{
  const task=await facade.create(req.body,res.locals.accessMode==='local');
  try{if(jev?.enabled)jev.observeRouting(structuredClone(task),req.body?.requiresVerification===true||task.kind==='plan');}catch{/* Advisory failure never changes the committed task response. */}
  res.status(201).json(task);
 });
 r.get('/:id',(req,res)=>{z.object({}).strict().parse(req.query);res.json(facade.snapshot(String(req.params.id)));});
 r.get('/:id/preview',(req,res)=>{z.object({}).strict().parse(req.query);res.json(facade.cardContent(String(req.params.id)));});
 r.get('/:id/events',(req,res)=>{z.object({}).strict().parse(req.query);res.json(facade.events(facade.canonicalId(String(req.params.id))));});
 r.get('/:id/sessions',(req,res)=>{z.object({}).strict().parse(req.query);res.json(facade.sessions(String(req.params.id)));});
 r.post('/:id/followups',(req,res)=>res.status(201).json(facade.prepareContinuation(String(req.params.id),req.body)));
 r.post('/:id/guidance',async(req,res)=>res.json(await facade.guidance(String(req.params.id),req.body)));
 r.post('/:id/actions',async(req,res)=>{
  if(!localOperation(req,res,req.body?.action!=='pause'))return;
  res.json(await facade.action(String(req.params.id),req.body,res.locals.accessMode==='local'));
 });
 r.use((_req,res)=>res.status(404).json({code:'TASK_ROUTE_NOT_FOUND'}));
 r.use(((e,_req,res,_next)=>{
  const invalid=e instanceof z.ZodError||e instanceof SyntaxError,status=invalid?400:e?.type==='entity.too.large'?413:[400,403,404,409,413,429,503].includes(e?.status)?e.status:500;
  const issues=e instanceof z.ZodError?e.issues.slice(0,32).map(v=>({path:v.path.join('.').slice(0,300),code:v.code,message:v.message.slice(0,400)})):undefined;
  const messages:Record<string,string>={TASK_FILE_SIZE_LIMIT:'每个任务最多共享 8 个文件，每个不超过 512 KiB，合计不超过 2 MiB。',TASK_FILE_CHANGED:'原文件已变化，请重新选择文件。',TASK_FILES_UNAVAILABLE:'当前主机或执行模式不支持共享文件。',SERVICE_BUSY:'另一项任务仍在执行，本次尚未开始；原任务关联已保留，请稍后明确开始。',TEXT_VERIFICATION_EXPERT_REQUIRED:'独立核查需要 Codex 专家，请核对负责人和专家选择。',TEXT_INDEPENDENT_VERIFICATION_UNAVAILABLE:'Codex 已是负责人，当前不提供第二位独立审查者。',CODE_ARTIFACT_REQUIREMENTS_FAILED:'最终文件未通过登记的结构或来源身份检查；产物保留，可提交修改意见。',TEXT_OUTPUT_CONTRACT_FAILED:'交付未通过声明的格式或计算检查；原结果保留，可提交修改意见。',RESULT_CONTRACT_FAILED:'交付未通过声明的格式或计算检查；原结果保留，可提交修改意见。',SMART_STALE_ACCEPTANCE:'结果或意见版本已变化，请刷新后核对。'};
  res.status(status).json({...issues?{issues}:{},code:invalid?'TASK_INVALID_INPUT':/^[A-Z][A-Z0-9_]{1,80}$/.test(e?.code??'')?e.code:'TASK_OPERATION_FAILED',error:messages[e?.code]??'操作未完成，请核对任务状态、合同与验收记录。'});
 }) as express.ErrorRequestHandler);return r;
}
