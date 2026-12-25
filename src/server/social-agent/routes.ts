import express,{type ErrorRequestHandler} from 'express';
import {join} from 'node:path';
import {z} from 'zod';
import {SocialAgent,SOCIAL_PEERS} from './core.js';
import {SocialError,type SocialConnection} from './model.js';
export function socialAgentRoutes(options:{dataDir:string;connection:()=>SocialConnection|Promise<SocialConnection>;configured:()=>boolean;modelName:()=>string}){
 const router=express.Router();let agent:SocialAgent|undefined;const get=()=>agent??=new SocialAgent({...options,directory:join(options.dataDir,'social-agent-prototype')});
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');if(res.locals.accessMode!=='local')return res.status(403).json({error:'社交实验版请先在主机的云舱中体验。'});next();});
 router.use(express.json({limit:'16kb',inflate:false}));
 router.get('/',(_req,res)=>res.json(get().view()));
 router.post('/chat',(req,res)=>{const body=z.object({requestId:z.uuid(),text:z.string().trim().min(1).max(3000)}).strict().parse(req.body);res.status(202).json(get().startChat(body.requestId,body.text));});
 router.post('/explore',(req,res)=>{const body=z.object({requestId:z.uuid(),peerIds:z.array(z.string().refine(id=>SOCIAL_PEERS.some(p=>p.id===id))).min(1).max(2).refine(ids=>new Set(ids).size===ids.length)}).strict().parse(req.body);res.status(202).json(get().startExplore(body.requestId,body.peerIds));});
 router.post('/stop',(_req,res)=>res.json(get().stop()));
 router.post('/memories/:id',(req,res)=>{const body=z.object({revision:z.number().int().nonnegative(),text:z.string().trim().min(1).max(240).optional(),confirmed:z.boolean().optional(),shared:z.boolean().optional(),remove:z.boolean().optional()}).strict().parse(req.body);res.json(get().updateMemory(z.uuid().parse(req.params.id),body));});
 router.post('/reports/:id/feedback',(req,res)=>{const body=z.object({revision:z.number().int().nonnegative(),feedback:z.enum(['interested','unsure','skip'])}).strict().parse(req.body);res.json(get().feedback(z.uuid().parse(req.params.id),body.feedback,body.revision));});
 const errors:ErrorRequestHandler=(error,_req,res,_next)=>{const status=error instanceof SocialError?error.status:error instanceof z.ZodError||error?.type==='entity.parse.failed'?400:error?.status===413?413:500;res.status(status).json({error:error instanceof SocialError?error.message:status===400?'请检查输入内容。':status===413?'输入内容过长。':'社交实验暂时无法处理请求。'});};router.use(errors);
 return {router,close:()=>agent?.close()};
}
