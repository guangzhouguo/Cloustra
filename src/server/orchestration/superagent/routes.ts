import express from 'express';
import {z} from 'zod';
import {orchestrationAccess,localOperation,remoteLeadSelection} from '../remote-access.js';
import type {SuperagentService} from './service.js';

export function superagentRoutes(service?:SuperagentService){
  const router=express.Router();
  router.use(orchestrationAccess);
  router.get('/capabilities',(_req,res)=>res.json(service?.capabilities()??{version:1,enabled:false,profiles:[],text:false,code:false,limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}));
  router.use((_req,res,next)=>{if(!service)return res.status(503).json({code:'SUPER_DISABLED',error:'当前主机尚未启用持续任务。'});next();});
  router.use(express.json({limit:'96kb',inflate:false}));
  router.get('/tasks',(req,res)=>{z.object({}).strict().parse(req.query);res.json({tasks:service!.list(),health:service!.health()});});
  router.get('/memory/sources',(_req,res)=>res.json({sources:service!.memory.sources()}));
  router.get('/tasks/:id/memory',async(req,res)=>{
    const q=z.object({query:z.string().max(200).optional(),ref:z.string().regex(/^[a-f0-9]{16}$/).optional(),offset:z.coerce.number().int().min(0).optional(),includeInactive:z.enum(['true','false']).optional()}).strict().parse(req.query);
    res.json(await service!.memory.recall(z.string().regex(/^[a-f0-9]{32}$/).parse(req.params.id),{...q,includeInactive:q.includeInactive==='true'}));
  });
  router.post('/preview',(req,res)=>{if(!remoteLeadSelection(req,res))return;res.json(service!.preview(req.body));});
  router.post('/tasks',(req,res)=>res.status(201).json(service!.create(req.body)));
  router.get('/tasks/:id',(req,res)=>res.json(service!.detail(z.string().regex(/^[a-f0-9]{32}$/).parse(req.params.id))));
  router.post('/tasks/:id/actions',async(req,res)=>{
    if(!localOperation(req,res,req.body?.action!=='reconcile'))return;
    res.json(await service!.action(z.string().regex(/^[a-f0-9]{32}$/).parse(req.params.id),req.body));
  });
  const errors:express.ErrorRequestHandler=(e,_req,res,_next)=>{
    if(e instanceof z.ZodError)return res.status(400).json({code:'SUPER_INVALID_INPUT',error:'请检查任务内容和参数。'});
    const code=/^[A-Z][A-Z0-9_]{2,80}$/.test(e?.code??'')?e.code:'SUPER_OPERATION_FAILED';
    res.status(Number.isInteger(e?.status)&&e.status>=400&&e.status<=599?e.status:409).json({code,error:code});
  };router.use(errors);return router;
}
