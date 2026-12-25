import { createServer, type RequestListener } from 'node:http';
import express from 'express';
import { z } from 'zod';
import { PublicAccess, PublicAccessError, clearPublicSessionCookie, markPublicRequest, publicSessionCookie } from './public-access.js';

/** A dedicated loopback listener supplies provenance internally, never through headers. */
export function createPublicServer(app:RequestListener) {
  const server=createServer((request,response)=>{markPublicRequest(request);app(request,response);});
  server.prependListener('upgrade',request=>markPublicRequest(request));
  return server;
}

/** Mounted under /api after public auth checks and before the existing mobile routes. */
export function publicRoutes(access:PublicAccess|undefined,checkLocalToken:(value:string|undefined)=>boolean,onRevoke:()=>void,preferredEntry?:()=>Promise<string|null>) {
  const router=express.Router();
 const entry=async()=>{
  const fallback={origin:access?.origin,url:access?access.origin+access.basePath+'/':undefined};
  try{
   const value=await preferredEntry?.();if(!value)return fallback;const url=new URL(value);
   if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return fallback;
   return {origin:url.origin,url:url.href};
  }catch{return fallback;}
 };
  router.get('/mobile/access',(req,res,next)=>{
    if(res.locals.accessMode!=='public')return next();
    const renewed=access?.renewSessionCookie(req.headers.cookie);
    if(!renewed && req.headers['x-cloustra-require-host-session']==='1') {
      return res.status(401).json({error:'主机登录会话已失效。'});
    }
    if(renewed)res.setHeader('Set-Cookie',renewed);
    res.json({mode:'public',paired:!!renewed,enabled:true});
  });
  router.post('/mobile/pair',(req,res,next)=>{
    if(res.locals.accessMode!=='public')return next('route');
    next();
  },express.json({limit:'4kb',inflate:false}),async(req,res)=>{
    if(!req.is('application/json'))return res.status(415).json({error:'配对请求格式不正确。'});
    const deviceName=z.string().trim().min(1).max(80).optional();
    const input=z.union([z.object({invite:z.string().min(1).max(100),deviceName}).strict(),z.object({password:z.string(),deviceName}).strict()]).parse(req.body);
    const result='password' in input?await access!.pairWithPassword(input.password,input.deviceName??'新设备'):access!.pair(input.invite,input.deviceName??'新设备');
    res.setHeader('Set-Cookie',publicSessionCookie(result.token));res.json({paired:true});
  });
  router.post('/mobile/logout',(req,res,next)=>{
    if(res.locals.accessMode!=='public')return next();
    const session=access!.getSession(req.headers.cookie);
    if(session)access!.revoke(session.id);
    onRevoke();res.setHeader('Set-Cookie',clearPublicSessionCookie());res.json({paired:false});
  });
  router.use('/public/admin',(req,res,next)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在主机上管理公网连接。'});
    if(!['GET','HEAD'].includes(req.method)&&!checkLocalToken(req.header('X-Butler-Token')))return res.status(403).json({error:'授权已失效，请刷新云舱。'});
    next();
  });
  router.get('/public/admin',async(_req,res)=>res.json({enabled:!!access,...(access?{...await entry(),...access.passwordStatus()}:{}),devices:access?.listDevices()??[]}));
  router.use('/public/admin',express.json({limit:'2kb',inflate:false}));
  router.post('/public/admin/password',async(req,res)=>{
    const {password}=z.object({password:z.string().nullable()}).strict().parse(req.body);
    if(!access)return res.status(409).json({error:'公网连接尚未配置。'});
    res.json(await access.setPassword(password));
  });
  router.post('/public/admin/invite',async(req,res)=>{
    z.object({}).strict().parse(req.body);
    if(!access)return res.status(409).json({error:'公网连接尚未配置。'});
    const destination=await entry(),invite=access.createInvite();
    res.json({...invite,url:destination.url+'#invite='+invite.token});
  });
  router.post('/public/admin/revoke',(req,res)=>{
    const {id}=z.object({id:z.string().uuid()}).strict().parse(req.body);
    if(!access)return res.status(409).json({error:'公网连接尚未配置。'});
    access.revoke(id);onRevoke();res.json({revoked:true});
  });
  router.use((error:unknown,_req:express.Request,res:express.Response,next:express.NextFunction)=>{
    if(error instanceof PublicAccessError)return res.status(error.status).json({error:error.message,code:error.code});
    next(error);
  });
  return router;
}
