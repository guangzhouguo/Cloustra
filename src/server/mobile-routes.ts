import express from 'express';
import { z } from 'zod';
import { MobileAccess, MobileAccessError, mobileSessionCookie, clearMobileSessionCookie } from './mobile-access.js';

export interface MobileNetworkPort {
  status(): Promise<{state:string;message:string}>;
  enable(): Promise<{state:string;message:string}>;
}

/** Mounted after transport classification, before private API/CSRF middleware. */
export function mobileRoutes(access:MobileAccess, network:MobileNetworkPort|undefined, checkToken:(value:string|undefined)=>boolean, onRevoke:()=>void) {
  const router=express.Router();
  router.get('/access',(req,res)=>res.json({mode:res.locals.accessMode,paired:res.locals.accessMode==='local'||!!access.getSession(req.headers.cookie),enabled:!!access.remoteConfig()}));
  router.post('/pair',express.json({limit:'2kb'}),(req,res,next)=>{
    try {
      if(res.locals.accessMode!=='remote')return res.status(403).json({error:'请在手机上输入配对码。'});
      if(!req.is('application/json'))return res.status(415).json({error:'配对请求格式不正确。'});
      const value=z.object({code:z.string().max(32),deviceName:z.string().trim().min(1).max(80).optional()}).strict().parse(req.body);
      const result=access.pair(value.code,value.deviceName??'移动设备');
      res.setHeader('Set-Cookie',mobileSessionCookie(result.token));
      res.json({paired:true});
    } catch(error) { next(error); }
  });
  router.use('/admin',(req,res,next)=>{
    if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在主机上管理手机连接。'});
    if(req.method!=='GET'&&!checkToken(req.header('X-Butler-Token')))return res.status(403).json({error:'授权已失效，请刷新云舱。'});
    next();
  });
  const admin=async(networkState?:{state:string;message:string})=>{
    const state=networkState??await network?.status(); onRevoke();
    const config=access.remoteConfig();
    return {enabled:!!config,url:config?`https://${config.host}/`:undefined,devices:access.listDevices(),network:state,...access.pairingStatus()};
  };
  router.get('/admin',async(_req,res)=>res.json(await admin()));
  router.use('/admin',express.json({limit:'2kb'}));
  router.post('/admin/enable',async(req,res)=>{
    z.object({}).strict().parse(req.body);
    if(!network)return res.status(503).json({error:'手机网络连接尚未准备好。'});
    const state=await network.enable(); onRevoke(); res.json(await admin(state));
  });
  router.post('/admin/code',(req,res)=>{
    z.object({}).strict().parse(req.body);
    if(!access.remoteConfig())return res.status(409).json({error:'请先启用手机连接。'});
    res.json(access.createCode());
  });
  router.post('/admin/fixed-code',(req,res)=>{
    const {code}=z.object({code:z.string().regex(/^(?:\d{6}|\d{8})$/).nullable()}).strict().parse(req.body);
    res.json(access.setFixedCode(code));
  });
  router.post('/admin/revoke',(req,res)=>{
    const {id}=z.object({id:z.string().uuid()}).strict().parse(req.body);
    access.revoke(id); onRevoke();res.json({revoked:true});
  });
  router.post('/logout',(req,res)=>{
    if(!checkToken(req.header('X-Butler-Token')))return res.status(403).json({error:'授权已失效，请刷新。'});
    const session=access.getSession(req.headers.cookie);
    if(session)access.revoke(session.id);
    onRevoke();res.setHeader('Set-Cookie',clearMobileSessionCookie());res.json({paired:false});
  });
  router.use((error:unknown,_req:express.Request,res:express.Response,next:express.NextFunction)=>{
    if(error instanceof MobileAccessError)return res.status(error.status).json({error:error.message,code:error.code});
    next(error);
  });
  return router;
}
