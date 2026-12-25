import express,{type ErrorRequestHandler} from 'express';
import type {ModelService} from './model-service.js';
import {ModelOperationError} from './model-service-storage.js';

/** HTTP only, mounted after the host's existing identity and CSRF checks. */
export function modelServiceRoutes(service:ModelService,onChange?:()=>void){
 const router=express.Router();
 router.use((_req,res,next)=>{if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在主机本地设置或测试模型服务。'});next();});
 router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 router.get('/',async(_req,res)=>{
  await service.refreshAccountModel(true);
  res.json(service.publicSettings(true));
 });
 // Verify before the request body is parsed or any old secrets are touched.
 router.use(async(_req,_res,next)=>{await service.ensureKeeper();next();});
 router.get('/connections',(_req,res)=>res.json(service.catalog()));
 router.get('/targets',(_req,res)=>res.json(service.targets()));
 router.use(express.json({limit:'16kb',inflate:false}));
 router.post('/keeper',async(req,res)=>{
  await service.confirmKeeper(req.body?.generation);
  res.json({verified:true});
 });
 router.post('/connections',async(req,res)=>{const catalog=await service.change(req.body);onChange?.();res.json(catalog);});
 router.post('/retry',async(_req,res)=>{await service.retryStorage();onChange?.();res.json(service.catalog());});
 router.post('/',async(req,res)=>{const settings=await service.save(req.body);onChange?.();res.json(settings);});
 router.post('/test',async(req,res)=>res.json(await service.test(req.body)));
 // JSON parser errors can contain a fragment of the submitted credential.
 // This boundary also keeps unexpected storage/transport errors out of replies.
 const safeError:ErrorRequestHandler=(error,_req,res,_next)=>{
  const status=[400,403,409,413,415,503].includes(error?.status)?error.status:500;
  const message=error instanceof ModelOperationError?error.message
   :status===400?'模型地址、模型 ID 或 API key 格式不正确。'
   :status===409?'模型配置暂时不能保存，请结束或停止相关任务后重试。'
   :status===413?'模型配置请求过大。'
   :status===415?'模型配置请求格式不支持。'
   :status===503?'模型服务暂时不可用，请稍后重试。'
   :'模型设置未能完成，请稍后重试。';
  res.status(status).json({error:message});
 };
 router.use(safeError);
 return router;
}
