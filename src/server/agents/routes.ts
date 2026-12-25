import express from 'express';
import { z } from 'zod';
import type { AgentActor, AgentCapabilities } from '../../shared/agents.js';
import type { ModelId } from '../../shared/types.js';
import type { MobileAccess } from '../mobile-access.js';
import { HandoffService } from './handoffs.js';
import { fault, id, safeText } from './protocol.js';
export function agentRoutes(service:HandoffService,access:MobileAccess,config:{model:()=>ModelId;configured:()=>boolean;onChange?:()=>void}) {
 const router=express.Router(),store=service.store,harness=service.harness,waiters=new Map<string,number>();
 const actor=(req:express.Request,res:express.Response):AgentActor=>{if(res.locals.accessMode==='local')return 'local';if(res.locals.accessMode!=='remote')throw fault(403,'此入口不开放 Agent 控制。');const s=access.getSession(req.headers.cookie);if(!s)throw fault(403,'配对已失效，请重新配对。');return `device:${s.id}`;};
 router.use(['/agents','/harness','/handoffs'],(req,res,next)=>{try{const who=actor(req,res);res.locals.agentActor=who;if(req.method!=='GET'&&!store.canWrite(who))throw fault(403,'此设备仅可查看 Agent，请在主机授予控制权限。');next();}catch(e){next(e);}});
 router.use(['/agents','/harness','/handoffs'],express.json({limit:'36kb',inflate:false}));
 router.get('/agents/capabilities',async(req,res)=>{const who=actor(req,res),s=await service.codex.status();const value:AgentCapabilities={version:1,enabled:store.enabled(),experimental:true,canRead:true,canWrite:store.enabled()&&store.canWrite(who),canApprove:store.enabled()&&store.canWrite(who),configured:config.configured(),model:config.model(),streamMode:'assistant-message',automaticRouting:false,replyRouting:'manual',attachments:false,maxText:16000,maxSteps:12,runTimeoutMs:180000,maxQueued:16,codex:{...s,reason:safeText(s.reason)}};res.json(value);});
 router.post('/agents/feature',async(req,res)=>{if(res.locals.agentActor!=='local')throw fault(403,'只能在本机开启实验功能。');const {enabled}=z.object({enabled:z.boolean()}).strict().parse(req.body);store.setEnabled(enabled);config.onChange?.();if(!enabled)for(const run of store.list('runs'))if(['queued','running'].includes(run.status))await harness.stop('local',run.sessionId,run.id);res.json({enabled,experimental:true});});
 router.use(['/harness','/handoffs'],(req,_res,next)=>{if(req.method!=='GET'&&!store.enabled()&&!/\/(stop|cancel|reject)$/.test(req.path))return next(fault(403,'请先在主机设置中开启 Agent 实验功能。'));next();});
 router.get('/agents/devices',(_req,res)=>{if(res.locals.agentActor!=='local')throw fault(403,'请在本机管理权限。');res.json(access.listDevices().map(d=>({...d,agentWrite:store.canWrite(`device:${d.id}`)})));});
 router.post('/agents/devices/:id/permissions',async(req,res)=>{if(res.locals.agentActor!=='local')throw fault(403,'请在本机管理权限。');const device=id.parse(req.params.id),{write}=z.object({write:z.boolean()}).strict().parse(req.body);if(!access.isSessionValid(device))throw fault(404,'配对设备不存在。');store.grant(device,write);if(!write)await harness.revoke(`device:${device}`);res.json({id:device,write});});
 router.get('/harness/sessions',(_req,res)=>res.json(harness.list(res.locals.agentActor)));
 router.post('/harness/sessions',(req,res)=>res.status(201).json(harness.create(res.locals.agentActor,req.body)));
 router.get('/harness/sessions/:id',(req,res)=>res.json(service.view(id.parse(req.params.id),res.locals.agentActor)));
 router.post('/harness/sessions/:id/messages',(req,res)=>res.status(202).json(harness.send(res.locals.agentActor,id.parse(req.params.id),req.body)));
 router.post('/harness/sessions/:id/stop',async(req,res)=>{const body=z.object({runId:id}).strict().parse(req.body);res.json(await harness.stop(res.locals.agentActor,id.parse(req.params.id),body.runId));});
 router.get('/harness/sessions/:id/events',async(req,res)=>{
  const sessionId=id.parse(req.params.id),who=actor(req,res);harness.session(sessionId,who);
  const cursor=z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(req.query.cursor??0);
  const wait=z.coerce.number().int().min(0).max(20000).parse(req.query.wait??0);
  if((waiters.get(who)??0)>=4)throw fault(409,'此设备事件连接过多。');
  let result=store.events(sessionId,cursor);
  if(wait&&!result.reset&&!result.events.length){
   waiters.set(who,(waiters.get(who)??0)+1);
   try{await new Promise<void>(resolve=>{let done=false;const finish=()=>{if(done)return;done=true;clearTimeout(timer);store.changes.off('change',check);res.off('close',finish);resolve();};const check=()=>{const next=store.events(sessionId,cursor);if(next.reset||next.events.length)finish();};const timer=setTimeout(finish,wait);res.once('close',finish);store.changes.on('change',check);check();});}
   finally{waiters.set(who,(waiters.get(who)??1)-1);}
   if(res.destroyed)return;actor(req,res);result=store.events(sessionId,cursor);
  }
  res.json(result);
 });
 router.get('/handoffs',(req,res)=>{const sessionId=id.parse(req.query.sessionId);const list=service.view(sessionId,res.locals.agentActor).handoffs;res.json(req.query.correlationId?list.filter(h=>h.envelope.correlationId===id.parse(req.query.correlationId)):list);});
 router.post('/handoffs/:id/reply/approve',async(req,res)=>res.json(await service.replies.approve(res.locals.agentActor,id.parse(req.params.id),req.body)));
 router.post('/handoffs/:id/reply/reject',(req,res)=>{z.object({}).strict().parse(req.body);res.json(service.replies.reject(res.locals.agentActor,id.parse(req.params.id)));});
 router.post('/handoffs',async(req,res)=>res.status(201).json(await service.propose(res.locals.agentActor,req.body)));
 for(const action of ['approve','reject','cancel'] as const)router.post(`/handoffs/:id/${action}`,async(req,res)=>{z.object({}).strict().parse(req.body);const h=id.parse(req.params.id);res.json(action==='approve'?await service.approve(res.locals.agentActor,h):await service.action(res.locals.agentActor,h,action));});
 return router;
}
