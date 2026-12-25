import express from 'express';
import {orchestrationAccess,localOperation,remoteLeadSelection} from './remote-access.js';
import {z} from 'zod';
import type {CodeProductService} from './code-product.js';
export function codeProductRoutes(service?:CodeProductService){
 const r=express.Router();r.use(orchestrationAccess);
 r.get('/capabilities',(req,res)=>{z.object({}).strict().parse(req.query);const value=service?.capabilities()??{enabled:false,localOnly:true,profiles:[]};res.json(res.locals.accessMode==='local'?value:{...value,localOnly:false,pairedRemote:true});});
 r.use((_req,res,next)=>{if(!service)return res.status(503).json({code:'CODE_PRODUCT_DISABLED',error:'受控代码任务尚未启用。'});next();});
 r.use(express.json({limit:'128kb',inflate:false}));
 r.get('/jobs',(req,res)=>{z.object({}).strict().parse(req.query);res.json({jobs:service!.list()});});
 r.post('/previews',(req,res)=>{if(!remoteLeadSelection(req,res))return;z.object({}).strict().parse(req.query);res.status(201).json(service!.preview(res.locals.accessMode==='local'?req.body:{...req.body,leadMode:'auto',expertPolicy:'none',executionMode:'direct'}));});
 r.post('/jobs',(req,res)=>{z.object({}).strict().parse(req.query);res.status(201).json(service!.create(req.body));});
 r.get('/jobs/:id',(req,res)=>{z.object({}).strict().parse(req.query);res.json(service!.detail(z.string().uuid().parse(req.params.id)));});
 r.post('/jobs/:id/actions',async(req,res)=>{z.object({}).strict().parse(req.query);if(!localOperation(req,res,['execute','acceptance','cancel'].includes(req.body?.action)))return;if(res.locals.accessMode!=='local'&&req.body?.action==='execute'){const d=service!.detail(z.string().uuid().parse(req.params.id));if(!localOperation(req,res,!d.lastError&&!d.commands.some(c=>c.unresolvedFailure)))return;}res.status(202).json(await service!.action(z.string().uuid().parse(req.params.id),req.body));});
 r.use((_req,res)=>res.status(404).json({code:'NOT_FOUND',error:'接口不存在。'}));
 const errors:express.ErrorRequestHandler=(e,_req,res,_next)=>{const invalid=e instanceof z.ZodError||e instanceof SyntaxError,status=e?.type==='entity.too.large'?413:invalid?400:[400,403,404,409,503].includes(e.status)?e.status:/^(CODE_|RUN_|TASK_|COMMAND_|REQUEST_|RECONCILIATION_|STALE_|LEASE_|CONTROLLER_|SERVICE_)/.test(e.code??'')?409:500;res.status(status).json({code:invalid?'INVALID_INPUT':/^[A-Z][A-Z0-9_]{0,79}$/.test(e.code??'')?e.code:'CODE_OPERATION_FAILED',error:'代码操作未完成，请核对记录和当前状态。'});};r.use(errors);return r;
}
