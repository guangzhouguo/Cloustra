import express from 'express';
import {z} from 'zod';
import {HostScreenService,type HostPasswordChange} from './service.js';
interface HostUnlockPolicy{
 hostUnlockCheck():Promise<()=>void>;
 changePassword:HostPasswordChange;
}
export function hostScreenRoutes(service:HostScreenService,authority:(req:express.Request,res:express.Response)=>{owner:string;authorize:()=>void},policy:HostUnlockPolicy){
 const router=express.Router();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 router.get('/status',async(req,res)=>{const auth=authority(req,res);auth.authorize();const value=await service.status();auth.authorize();res.json(value);});
 router.use(express.json({limit:'4kb',inflate:false}));
 router.post('/challenge',async(req,res)=>{
  const body=z.object({purpose:z.enum(['unlock','remember']).optional()}).strict().parse(req.body);
  if(body.purpose==='remember'&&res.locals.accessMode!=='local')return res.status(403).json({error:'一键解锁密码只能在主机本地设置。'});
  const auth=authority(req,res);auth.authorize();const value=await service.challenge(auth.owner,body.purpose);auth.authorize();res.json(value);
 });
 router.post('/unlock',async(req,res)=>{const auth=authority(req,res);auth.authorize();res.json(await service.unlock(auth.owner,req.body,auth.authorize));});
 router.post('/remember',async(req,res)=>{
  if(res.locals.accessMode!=='local')return res.status(403).json({error:'一键解锁密码只能在主机本地设置。'});
  const auth=authority(req,res);auth.authorize();
  res.json(await service.remember(auth.owner,req.body,auth.authorize,policy.changePassword));
 });
 router.post('/quick-unlock',async(req,res)=>{
  z.object({}).strict().parse(req.body);
  const auth=authority(req,res);auth.authorize();
  // Loopback is also available to local processes. Authenticated remote
  // controls retain their existing session-bound, interactive operation.
  if(res.locals.accessMode!=='local')return res.json(await service.quickUnlock(auth.authorize));
  const denied=()=>Object.assign(Error('请在个人密码串中核对主机及 Agent 解锁授权。'),{status:403});
  let check:()=>void;
  try{check=await policy.hostUnlockCheck();}catch{throw denied();}
  const authorize=()=>{
   auth.authorize();
   try{check();}catch{throw denied();}
  };
  authorize();
  res.json(await service.quickUnlock(authorize));
 });
 for(const action of ['lock','wake','permissions','forget'] as const)router.post('/'+action,async(req,res)=>{
  if((action==='permissions'||action==='forget')&&res.locals.accessMode!=='local')return res.status(403).json({error:'此设置需要在主机本地完成。'});
  z.object({}).strict().parse(req.body);const auth=authority(req,res);auth.authorize();
  const work=()=>service.action(action,auth.authorize);
  res.json(await (action==='forget'?policy.changePassword(work):work()));
 });
 // Never serialize a native exception or the credential-bearing request body.
 router.use((error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
  if(error instanceof z.ZodError)return res.status(400).json({error:'主机操作请求格式无效。'});
  const status=(error as {status?:number})?.status;
  if(error instanceof Error&&status&&[400,403,409,429].includes(status))return res.status(status).json({error:error.message});
  res.status(status===413?413:503).json({error:status===413?'主机操作请求过大。':'主机操作未完成，请重新读取状态。'});
 });
 return router;
}
