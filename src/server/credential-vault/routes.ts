import {createHash} from 'node:crypto';
import {PersonalLinkError} from './personal-links.js';
import {LinuxSecretError} from './linux-secret.js';
import express from 'express';import {z} from 'zod';import {CredentialClaimRequired,CredentialVaultService} from './service.js';import {CredentialControlError} from './control.js';import {controlAction} from '../../shared/credential-control.js';import {SessionToolError} from '../session-mcp/service.js';
export function credentialVaultRoutes(service:()=>CredentialVaultService,authority:(req:express.Request,res:express.Response)=>{owner:string;authorize:()=>void;matchesKeeper?:(binding:string)=>boolean}){
 const router=express.Router();router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
 const control=express.Router();
 control.use(express.json({limit:'24kb',inflate:false}));
 // Inventory, enrollment and terminal challenge issuance are synchronous
 // after the head check. Mutations recheck inside the service before use.
 const secured=(handler:(req:express.Request,res:express.Response,owner:string,binding:string)=>unknown)=>async(req:express.Request,res:express.Response)=>{
  const auth=authority(req,res);
  auth.authorize();
  const binding=await service().verifyKeeper(auth.matchesKeeper);
  auth.authorize();
  const result=handler(req,res,auth.owner,binding);
  auth.authorize();
  res.json(result);
 };
 control.get('/',secured((req,res,owner,binding)=>({...service().control.catalog(owner,res.locals.accessMode==='local',typeof req.query.deviceId==='string'?req.query.deviceId:undefined,binding),keeperVerified:true,keeperDigest:createHash('sha256').update(binding).digest('hex')})));
 control.post('/enroll',secured((req,_res,owner)=>service().control.enroll(owner,req.body)));
 control.post('/pause-local',secured((req,res)=>service().control.pauseLocal(res.locals.accessMode==='local',req.body)));
 control.post('/approve-local',secured((req,res,owner)=>service().control.approveLocal(owner,res.locals.accessMode==='local',req.body)));
 control.post('/challenge',secured((req,_res,owner)=>service().control.challenge(owner,req.body)));
 control.post('/mutate',async(req,res)=>{
  const auth=authority(req,res);
  auth.authorize();
  const input=z.object({action:controlAction,body:z.unknown(),proof:z.unknown()}).strict().parse(req.body);
  const result=await service().control.mutate(auth.owner,input.action,input.body,input.proof as any,auth.authorize,auth.matchesKeeper);
  auth.authorize();
  res.json(result);
 });
 router.use('/control',control);
 router.get('/',async(req,res)=>{
  const auth=authority(req,res);
  auth.authorize();
  try{
   const catalog=await service().list(auth.matchesKeeper,req.query.personal==='1');
   auth.authorize();
   res.json(catalog);
  }catch(error){
   if(!(error instanceof CredentialClaimRequired)||res.locals.accessMode!=='local')throw error;
   auth.authorize();
   res.status(409).json({code:'KEEPER_CLAIM_REQUIRED',keeperDigest:error.keeperDigest,error:error.message});
  }
 });
 router.use((req,res,next)=>{if(res.locals.accessMode!=='local')return res.status(403).json({error:'凭据管理只能在当前主机本机完成。'});next();});
 router.use(express.json({limit:'4kb',inflate:false}));
 router.post('/device-ssh',async(req,res)=>{
  const auth=authority(req,res);auth.authorize();
  const result=await service().manageDeviceSsh(req.body,auth.authorize);
  auth.authorize();res.json(result);
 });
 router.post('/mac-request-live',(req,res)=>{
  const auth=authority(req,res);auth.authorize();
  res.json({live:service().macRequestLive(req.body)});
 });
 router.post('/claim',async(req,res)=>{
  const auth=authority(req,res);
  auth.authorize();
  const result=await service().claim(res.locals.accessMode==='local',req.body,auth.authorize);
  auth.authorize();
  res.json(result);
 });
 router.post('/challenge',async(req,res)=>{const auth=authority(req,res);auth.authorize();const value=await service().challenge(auth.owner,req.body);auth.authorize();res.json(value);});
 router.post('/save',async(req,res)=>{const auth=authority(req,res);auth.authorize();const value=await service().save(auth.owner,req.body);auth.authorize();res.json(value);});
 router.post('/remove',async(req,res)=>{const {id}=z.object({id:z.string().uuid()}).strict().parse(req.body);const auth=authority(req,res);auth.authorize();const value=await service().remove(id);auth.authorize();res.json(value);});
 router.post('/agent',async(req,res)=>{const auth=authority(req,res);auth.authorize();const value=await service().setEnabled(req.body);auth.authorize();res.json(value);});
 router.use((error:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{if(error instanceof CredentialControlError)return res.status(error.status).json({error:error.message});if(error instanceof PersonalLinkError)return res.status(409).json({error:error.message});if(error instanceof LinuxSecretError)return res.status(503).json({error:error.message});if(error instanceof z.ZodError)return res.status(400).json({error:'凭据请求格式无效。'});if(error instanceof SessionToolError)return res.status(409).json({error:error.message});res.status((error as {status?:number})?.status===413?413:503).json({error:'主机凭据操作未完成，请在本机检查系统凭据库访问。'});});return router;
}
