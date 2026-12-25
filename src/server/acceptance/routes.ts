import express from 'express';
import {z} from 'zod';
import {orchestrationAccess} from '../orchestration/remote-access.js';
import {validAgentTaskTarget} from '../../shared/agent-task-center.js';
import {acceptanceError,type AcceptanceService} from './service.js';

export function acceptanceRoutes(service:AcceptanceService,sync:()=>void=()=>{}){
 const router=express.Router();router.use(orchestrationAccess);
 router.use(express.json({limit:'24mb',inflate:false}));
 const target=(req:express.Request)=>{const t=validAgentTaskTarget(req.params.kind,req.params.id);if(!t)throw acceptanceError('ACCEPTANCE_TARGET_INVALID',400);return t;};
 router.get('/:kind/:id',(req,res)=>{sync();res.json(service.detail(target(req)));});
 router.get('/:kind/:id/evidence/:evidenceId',(req,res)=>res.json(service.evidence(target(req),z.string().uuid().parse(req.params.evidenceId))));
 router.post('/:kind/:id/plan',(req,res)=>res.json(service.plan(target(req),req.body)));
 router.post('/:kind/:id/rounds',(req,res)=>res.json(service.round(target(req),req.body)));
 router.post('/:kind/:id/reviews',async(req,res)=>{sync();res.json(await service.decide(target(req),req.body,res.locals.accessMode==='local'?'本机用户':`已配对用户:${res.locals.publicSession?.id??res.locals.mobileSession?.id??'unknown'}`));});
 router.post('/:kind/:id/repair',async(req,res)=>res.json(await service.repair(target(req),req.body)));
 router.use(((e,_req,res,_next)=>{
  const status=e?.type==='entity.too.large'?413:e instanceof z.ZodError||e instanceof SyntaxError?400:[400,403,404,409].includes(e?.status)?e.status:500;
  const code=/^ACCEPTANCE_[A-Z_]+$/.test(e?.code??'')?e.code:'ACCEPTANCE_INVALID_INPUT';
  res.status(status).json({code,error:code==='ACCEPTANCE_DELIVERY_PENDING'?'你的决定已保存，任务回执尚未确认；后台会继续核对，也可重试原操作。':status===400?'请检查验收内容或证据文件。':status===413?'证据过大，请缩短录屏或分批提交。':code==='ACCEPTANCE_EVIDENCE_REQUIRED'?'证据不足或任务尚未完成，不能接受。':code==='ACCEPTANCE_PLAN_FROZEN'?'已验证的检查标准不能覆盖，请新增检查项。':'验收状态已变化或操作未完成，请刷新核对。'});
 }) as express.ErrorRequestHandler);return router;
}

/** Existing task acceptance remains authoritative; optional checklists add a gate, not a second executor. */
export function acceptanceGate(service:AcceptanceService,sync:()=>void=()=>{}):express.RequestHandler {
 const check:express.RequestHandler=(req,res,next)=>{
  if(req.method!=='POST')return next();
  const match=req.path.match(/^\/(superagent\/tasks|smart\/tasks|code\/jobs|plans\/plans|runs)\/([^/]+)\/(actions|acceptance)$/);
  if(!match||!(match[3]==='acceptance'&&req.body?.decision==='accept'||match[3]==='actions'&&(req.body?.action==='accept'||req.body?.action==='acceptance'&&req.body?.decision==='accept')))return next();
  const kind=({'superagent/tasks':'super','smart/tasks':'text','code/jobs':'code','plans/plans':'plan',runs:'legacy'} as const)[match[1] as 'runs'];
  const target=validAgentTaskTarget(kind,match[2]);if(!target)return next();
  try{sync();service.assertAccepted(target);next();}catch(e){if((e as {code?:string}).code==='ACCEPTANCE_CHECKS_PENDING')return res.status(409).json({code:'ACCEPTANCE_CHECKS_PENDING',error:'请先打开“逐项验收”，核对并接受本版本的全部检查项。'});next(e);}
 };
 return(req,res,next)=>{
  if(req.method!=='POST'||!/^\/(superagent\/tasks|smart\/tasks|code\/jobs|plans\/plans|runs)\/[^/]+\/(actions|acceptance)$/.test(req.path))return next();
  const limit=req.path.startsWith('/superagent/')?'96kb':req.path.startsWith('/plans/')?'32kb':'128kb';
  express.json({limit,inflate:false})(req,res,e=>e?next(e):check(req,res,next));
 };
}
