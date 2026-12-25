import type {NativeChatSelection} from '../../shared/uw-native-chat.js';
import {nativeSelectionBody} from '../../shared/remote/extensions.js';
import {Router,type ErrorRequestHandler} from 'express';
import {z} from 'zod';
import type {ChatGptProvider} from '../chatgpt/provider.js';
import type {UwChatGptService} from './service.js';
const uuid=z.string().uuid();
const model=z.string().trim().min(1).max(150).regex(/^[a-zA-Z0-9._:-]+$/);
const empty=z.object({}).strict();
/** Authenticated host passthrough only; never routed through the cloud task inbox. */
export type UwChatServicePort=Pick<UwChatGptService,'get'|'send'|'stop'>&{watch?:UwChatGptService['get'];select?:(id:string,input:NativeChatSelection)=>Promise<unknown>};
export function uwChatGptRoutes(chat?:UwChatServicePort,provider?:ChatGptProvider){
 const router=Router();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');if(!chat)return res.status(503).json({error:'当前主机尚未启用 UW ChatGPT，请更新主机服务。'});next();});
 router.use('/connection',(_req,res,next)=>{if(chat?.select)return res.status(410).json({error:'此讨论使用主机已登录的原生 ChatGPT，无需独立 API 配置。'});if(!provider)return res.status(503).json({error:'连接暂不可用。'});next();});
 router.post('/sessions/:id/native',async(req,res)=>{const id=uuid.parse(req.params.id),input=nativeSelectionBody.parse(req.body);if(!chat?.select)return res.status(503).json({error:'此主机版本尚未接通原生会话。'});res.json(await chat.select(id,input));});
 router.get('/connection',async(req,res)=>{empty.parse(req.query);res.json(await provider!.status());});
 router.post('/connection/api-key',async(req,res)=>{const input=z.object({apiKey:z.string().trim().min(1).max(4096),model:model.optional()}).strict().parse(req.body);res.json(await provider!.configureApiKey(input));});
 router.post('/connection/settings',async(req,res)=>{const input=z.object({model,reasoningEffort:z.enum(['low','medium','high','xhigh']).optional()}).strict().parse(req.body);res.json(await provider!.updateSettings(input));});
 router.post('/connection/sign-in',async(req,res)=>{empty.parse(req.body);res.json(await provider!.beginSignIn());});
 router.post('/connection/disconnect',async(req,res)=>{empty.parse(req.body);await provider!.disconnect();res.json(await provider!.status());});
 router.get('/sessions/:id',async(req,res)=>{const id=uuid.parse(req.params.id);empty.parse(req.query);res.json(await (chat!.watch?chat!.watch(id):chat!.get(id)));});
 router.post('/sessions/:id/messages',async(req,res)=>{const id=uuid.parse(req.params.id),input=z.object({requestId:uuid,text:z.string().min(1).max(50000).refine(value=>value.trim().length>0)}).strict().parse(req.body);res.status(202).json(await chat!.send(id,input));});
 router.post('/sessions/:id/requests/:requestId/stop',async(req,res)=>{const id=uuid.parse(req.params.id),requestId=uuid.parse(req.params.requestId);empty.parse(req.body);res.json(await chat!.stop(id,requestId));});
 const errors:ErrorRequestHandler=(error,_req,res,next)=>{
  if(error instanceof Error&&'safeForDisplay'in error&&error.safeForDisplay===true)return res.status('status'in error&&typeof error.status==='number'?error.status:409).json({error:error.message});
  next(error);
 };
 router.use(errors);return router;
}
