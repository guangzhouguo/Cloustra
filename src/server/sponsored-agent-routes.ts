import express from'express';import{existsSync}from'node:fs';import{join,resolve}from'node:path';import{z}from'zod';import{SponsoredAgents,sponsoredReply}from'./sponsored-agent.js';
const uuid=z.string().uuid();
export function sponsoredAgentRoutes(options:{dataDir:string;projectRoot:string;publicBase?:string;linkBase?:()=>Promise<string|null>;service?:SponsoredAgents}){
 let instance=options.service;const service=()=>instance??=new SponsoredAgents({dataDir:options.dataDir});const guests=express.Router(),owners=express.Router();
 guests.use((req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');const origin=req.header('Origin');const expected=options.publicBase?new URL(options.publicBase).origin:undefined;
  const local=`${req.protocol}://${req.headers.host}`;if(origin&&origin!==expected&&origin!==local)return res.status(403).json({error:'来源未授权。'});next();});
 guests.use('/api',express.json({limit:'1mb',inflate:false}));
 guests.get('/api/:id/invite',(req,res)=>res.json(service().invitation(uuid.parse(req.params.id),req.header('X-Agent-Invite')??'')));
 guests.post('/api/:id/pair',(req,res)=>{const v=z.object({executor:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(req.body);res.json(service().pair(uuid.parse(req.params.id),req.header('X-Agent-Invite')??'',v.executor));});
 const key=(req:express.Request)=>req.header('X-Agent-Executor')??'';
 guests.get('/api/:id/state',(req,res)=>res.json(service().state(uuid.parse(req.params.id),key(req),z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(req.query.after??0))));
 guests.post('/api/:id/turn',(req,res)=>{const v=z.object({requestId:uuid,text:z.string().min(1).max(32_000)}).strict().parse(req.body);res.status(202).json(service().startTurn(uuid.parse(req.params.id),key(req),v.requestId,v.text));});
 guests.post('/api/:id/tools/:callId',(req,res)=>res.json(service().resolveTool(uuid.parse(req.params.id),key(req),uuid.parse(req.params.callId),sponsoredReply.parse(req.body))));
 guests.post('/api/:id/stop',async(req,res)=>{z.object({}).strict().parse(req.body);res.json(await service().stop(uuid.parse(req.params.id),key(req)));});
 guests.use('/api',(_req,res)=>res.status(404).json({error:'接入接口不存在。'}));
 const dist=join(options.projectRoot,'dist/client/agent-share'),assets=existsSync(join(dist,'index.html'))?dist:join(options.projectRoot,'public/agent-share');guests.use(express.static(resolve(assets),{index:'index.html',dotfiles:'deny'}));guests.use((_req,res)=>res.status(404).json({error:'接入页面不存在。'}));
 owners.get('/',(_req,res)=>res.json({items:service().list()}));
 owners.post('/',async(req,res)=>{const input=z.object({title:z.string().trim().min(1).max(120),maxTurns:z.number().int().min(1).max(100).optional(),maxTokens:z.number().int().min(100).max(2_000_000).optional()}).strict().parse(req.body);await service().ready();const invite=service().create(input),path=`/agent-share/?invite=${invite.id}#key=${invite.token}`;const base=await options.linkBase?.()??options.publicBase;res.json({id:invite.id,path,expiresAt:invite.expiresAt,...(base?{url:base.replace(/\/$/,'')+path}:{})});});
 owners.post('/:id/revoke',async(req,res)=>{z.object({}).strict().parse(req.body);res.json(await service().revoke(uuid.parse(req.params.id)));});
 const error:express.ErrorRequestHandler=(e,_req,res,_next)=>res.status(e instanceof z.ZodError?400:Number.isInteger(e.status)?e.status:503).json({error:e instanceof z.ZodError?'请求格式不正确。':e.status?e.message:'提供方服务暂不可用，请检查 Codex 登录与版本。'});guests.use(error);owners.use(error);
 return{guests,owners,close:async()=>{await instance?.close();}};
}
