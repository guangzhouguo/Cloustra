import {readAgentTaskOverview,type TaskCenterServices} from './task-center.js';
import {fileURLToPath} from 'node:url';
import express from 'express';
import {orchestrationAccess,localOperation,remoteLeadSelection} from './remote-access.js';
import {z} from 'zod';
import {disabledOrchestrationCapabilities,type OrchestrationService} from './service.js';

const identifier=z.string().min(1).max(200).regex(/^[A-Za-z0-9_.:-]+$/);
const create=z.object({requestId:identifier.refine(v=>!/^smart-codex-/i.test(v),'Reserved host request identity'),objective:z.string().trim().min(1).max(16000),parallelWorkers:z.number().int().min(1).max(4)}).strict();
const resume=z.object({requestId:identifier,mode:z.enum(['continuous','step','reconcile'])}).strict();
const retry=z.object({requestId:identifier,commandId:identifier,reason:z.string().trim().min(1).max(8000)}).strict();
const userInput=z.object({requestId:identifier,questionId:identifier,expectedSubmissionCount:z.number().int().min(0).max(1),text:z.string().trim().min(1).max(8000)}).strict();
const pause=z.object({requestId:identifier}).strict();
const cancel=z.object({requestId:identifier,reason:z.string().trim().min(1).max(8000)}).strict();
const acceptance=z.object({requestId:identifier,expectedRevision:z.number().int().min(0).max(1000),reportDigest:z.string().regex(/^[a-f0-9]{64}$/),
  decision:z.enum(['accept','request_changes']),reason:z.string().trim().min(1).max(8000)}).strict();

/** Mount after the host's connection authentication and CSRF middleware. */
export function orchestrationRoutes(service?:OrchestrationService,related:Omit<TaskCenterServices,'orchestration'>={}){
  const router=express.Router();
  router.use(orchestrationAccess);
  router.use((req,res,next)=>{if(!localOperation(req,res,!['retry','inputs'].includes(req.path.split('/').at(-1)??'')))return;next();});
  router.get('/overview',(req,res)=>{z.object({}).strict().parse(req.query);res.json(readAgentTaskOverview({orchestration:service,...related}));});
  router.get('/capabilities',(req,res)=>{
    z.object({}).strict().parse(req.query);
    const cap=service?.capabilities()??disabledOrchestrationCapabilities();
    if(res.locals.accessMode!=='local'){const {recovery,userInput,...remote}=cap;res.json({...remote,localOnly:false,pairedRemote:true});}else res.json(cap);
  });
  router.use((_req,res,next)=>{
    if(!service)return res.status(503).json({error:'多 Agent 控制台尚未启用。',code:'ORCHESTRATION_DISABLED'});
    next();
  });
  router.use(express.json({limit:'128kb',inflate:false}));
  router.use('/smart',(_req,res,next)=>{if(!service?.smart)return res.status(503).json({code:'SMART_DISABLED',error:'当前主机尚未启用智能选择。'});next();});
  router.get('/smart/capabilities',(req,res)=>{z.object({}).strict().parse(req.query);const caps=service!.smart!.capabilities();res.json({...caps,...(caps.chatgpt?{chatgpt:{...caps.chatgpt,canConfigure:res.locals.accessMode==='local',...(res.locals.accessMode==='local'?{mcpConfig:{mcpServers:{'mac-butler':{command:process.execPath,args:[fileURLToPath(new URL('./chatgpt-mcp-entry.js',import.meta.url)),String(req.socket.localPort??4327)]}}}}:{})}}:{})});});
  router.post('/smart/chatgpt/settings',(req,res)=>{if(!localOperation(req,res,false))return;if(!service!.smart!.chatgpt)return res.status(503).json({code:'CHATGPT_DISABLED'});res.json(service!.smart!.chatgpt.configure(req.body));});
  router.post('/smart/chatgpt/disconnect',(req,res)=>{if(!localOperation(req,res,false))return;z.object({}).strict().parse(req.body);service!.smart!.chatgpt?.disconnect();res.json({ok:true});});
  router.post('/smart/preview',(req,res)=>{if(!remoteLeadSelection(req,res))return;res.json(service!.smart!.preview(req.body));});
  router.get('/smart/tasks',(req,res)=>{z.object({}).strict().parse(req.query);res.json({tasks:service!.smart!.list()});});
  router.post('/smart/tasks',(req,res)=>{if(!remoteLeadSelection(req,res))return;res.status(201).json(service!.smart!.create(req.body));});
  router.get('/smart/tasks/:id',(req,res)=>{z.object({}).strict().parse(req.query);res.json(service!.smart!.detail(z.string().uuid().parse(req.params.id)));});
  router.post('/smart/tasks/:id/actions',async(req,res)=>{const id=z.string().uuid().parse(req.params.id);if(res.locals.accessMode!=='local'&&req.body?.action==='start'){const d=service!.smart!.detail(id);if(!localOperation(req,res,!['failed','unknown'].includes(d.status)&&!d.codex?.run.control.lastError))return;}if(req.body?.action==='chatgpt_check'){z.object({requestId:z.string().uuid(),action:z.literal('chatgpt_check')}).strict().parse(req.body);if(!service!.smart!.detail(id).collaboration||!service!.smart!.chatgpt)return res.status(409).json({code:'CHATGPT_UNAVAILABLE'});await service!.smart!.chatgpt.check(id);return res.json(service!.smart!.detail(id));}if(['chatgpt_retry','reconcile','revalidate','handoff'].includes(req.body?.action)&&!localOperation(req,res,false))return;res.json(service!.smart!.action(id,req.body));});
  router.get('/runs',(req,res)=>{z.object({}).strict().parse(req.query);res.json({runs:service!.list()});});
  router.post('/runs',(req,res)=>{if(service!.smart?.leader)return res.status(409).json({code:'DSH_NEW_TASK_ENTRY',error:'请使用统一任务入口选择 Fast 或 Deep；旧任务仍可继续。'});res.status(201).json(service!.create(create.parse(req.body)));});
  router.get('/runs/:id',(req,res)=>{z.object({}).strict().parse(req.query);res.json(service!.detail(identifier.parse(req.params.id)));});
  router.post('/runs/:id/resume',(req,res)=>{if(!localOperation(req,res,req.body?.mode!=='reconcile'&&!service!.detail(identifier.parse(req.params.id)).run.control.lastError))return;res.status(202).json(service!.resume(identifier.parse(req.params.id),resume.parse(req.body)));});
  router.post('/runs/:id/pause',(req,res)=>res.json(service!.pause(identifier.parse(req.params.id),pause.parse(req.body))));
  router.post('/runs/:id/cancel',(req,res)=>res.json(service!.cancel(identifier.parse(req.params.id),cancel.parse(req.body))));
  router.post('/runs/:id/retry',(req,res)=>res.json(service!.retry(identifier.parse(req.params.id),retry.parse(req.body))));
  router.post('/runs/:id/inputs',(req,res)=>res.json(service!.submitInput(identifier.parse(req.params.id),userInput.parse(req.body))));
  router.post('/runs/:id/acceptance',(req,res)=>res.json(service!.accept(identifier.parse(req.params.id),acceptance.parse(req.body))));
  router.use((_req,res)=>res.status(404).json({error:'接口不存在。',code:'NOT_FOUND'}));
  const errors:express.ErrorRequestHandler=(error,_req,res,_next)=>{
    const invalid=error instanceof z.ZodError||error instanceof SyntaxError;
    const status=error?.type==='entity.too.large'?413:invalid?400:[400,403,404,409,413,415,503].includes(error?.status)?error.status:500;
    const code=invalid?'INVALID_INPUT':error?.type==='entity.too.large'?'INPUT_TOO_LARGE':
      typeof error?.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)?error.code:'ORCHESTRATION_ERROR';
    res.status(status).json({error:status===400?'请求参数不正确。':status===404?'运行不存在。':status===409?'当前状态不允许此操作，请刷新后重试。':'多 Agent 操作暂时不可用。',code});
  };
  router.use(errors);
  return router;
}
