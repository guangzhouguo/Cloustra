import {BUSINESS_VERSION,businessFrameLimitSchema} from '../shared/direct-business-protocol.js';
import {directOfferSchema} from '../shared/direct-protocol.js';
import express from 'express';
import {z} from 'zod';
import {directCreatePeerSchema,directSignalSchema,directIdSchema,directRenewPeerSchema} from '../shared/direct-protocol.js';
import type {DirectManager,DirectPrincipal} from './direct-manager.js';
/** Mounted after the existing public-session/origin/CSRF middleware and JSON parser. */
export function directRoutes(manager:DirectManager,principal:(req:express.Request,res:express.Response)=>DirectPrincipal|null){
 const router=express.Router();
 const createSchema=z.union([directCreatePeerSchema,z.object({version:z.literal(BUSINESS_VERSION),maxFrameBytes:businessFrameLimitSchema,offer:directOfferSchema}).strict()]);
 const requirePrincipal=(req:express.Request,res:express.Response)=>{
  if(res.locals.accessMode!=='public'||!res.locals.publicSession)throw Object.assign(Error('请先在公网入口配对。'),{status:403});
  const value=principal(req,res);if(!value)throw Object.assign(Error('电脑直连身份暂不可用。'),{status:503});return value;
 };
 router.get('/capabilities',(req,res)=>{
  z.object({}).strict().parse(req.query);
  if(res.locals.accessMode!=='public')return res.json({...manager.capabilities(),enabled:false,stunServers:[],reason:'public-pairing-required'});
  if(!principal(req,res))return res.json({...manager.capabilities(),enabled:false,stunServers:[],reason:'computer-scope-unavailable'});
  return res.json(manager.capabilities());
 });
 router.post('/peers',async(req,res)=>{const p=requirePrincipal(req,res),body=createSchema.parse(req.body);res.status(201).json(await manager.create(p,body.offer,'version' in body?{version:body.version,maxFrameBytes:body.maxFrameBytes}:undefined));});
 router.post('/peers/:id/signal',async(req,res)=>{const p=requirePrincipal(req,res),id=directIdSchema.parse(req.params.id),body=directSignalSchema.parse(req.body);res.json(await manager.signal(p,id,body));});
 router.post('/peers/:id/renew',async(req,res)=>{const p=requirePrincipal(req,res),id=directIdSchema.parse(req.params.id);directRenewPeerSchema.parse(req.body);res.json(await manager.renew(p,id));});
 router.delete('/peers/:id',(req,res)=>{const p=requirePrincipal(req,res),id=directIdSchema.parse(req.params.id);manager.remove(p,id);res.status(204).end();});
 const quotaError:express.ErrorRequestHandler=(error,_req,res,next)=>{
  if(error?.status!==429)return next(error);
  res.status(429).json({error:'直连请求过多，请稍后重试。'});
 };
 router.use(quotaError);
 return router;
}
