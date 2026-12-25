import express,{Router} from 'express';
import {z} from 'zod';
import {appCatalog,appId,deskChange,calendarDraft} from './phone-apps.js';
import type {PublicAccess} from './public-access.js';
import type {PhoneDevices,PhonePrincipal} from './phone-devices.js';
import {deviceNameInput} from '../shared/computer-connection.js';
import {phoneChatPage} from './phone-chat-page.js';

const uuid=z.string().uuid(),proof=z.string().regex(/^[a-f0-9]{64}$/);
const enrollment=z.object({id:uuid,proof,name:z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/)}).strict();
const scoped=z.object({proof}).strict();
const catalogBody=scoped.extend({catalog:appCatalog});
const receipt=scoped.extend({requestId:uuid,ok:z.boolean(),text:z.string().min(1).max(2000)});
const message=z.object({requestId:uuid,message:z.string().trim().min(1).max(1800),app:appId.optional(),draft:calendarDraft.optional()}).strict();
export function phoneRoutes(store:PhoneDevices,access?:PublicAccess,hostDisplayName:()=>string|null=()=>null){
 const router=Router();
 router.use((req,res,next)=>{
  const principal=res.locals.accessMode==='public'&&access?.accountIdentity(res.locals.publicSession?.id);
  if(!principal)return res.status(403).json({error:'请从已登录的云舱账号进入手机设备。'});
  res.locals.phonePrincipal=principal;
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');next();
 });

 const auth=(res:express.Response):PhonePrincipal=>res.locals.phonePrincipal;
 router.get('/',(_req,res)=>res.json({phones:store.list(auth(res).accountId),hostDisplayName:hostDisplayName(),csrfToken:res.locals.publicSession.csrfToken}));
 router.post('/:id/catalog',express.json({limit:'1mb',inflate:false}),(req,res)=>{
  const body=catalogBody.parse(req.body);
  store.catalog(auth(res),req.params.id,body.proof,body.catalog);
  res.json({received:true});
 });
 router.use(express.json({limit:'12kb',inflate:false}));
 router.post('/:id/desk',(req,res)=>{
  store.configure(auth(res).accountId,req.params.id,deskChange.parse(req.body));res.json({updated:true});
 });
 router.post('/enroll',(req,res)=>{store.enroll(auth(res),enrollment.parse(req.body));res.json({registered:true});});
 router.param('id',(_req,_res,next,id)=>next(uuid.safeParse(id).success?undefined:Object.assign(Error('无效的手机编号。'),{status:400})));
 router.get('/:id/conversation',(req,res)=>{
  store.view(auth(res).accountId,req.params.id);
  const {html,policy}=phoneChatPage();
  res.setHeader('Content-Security-Policy',policy);res.type('html').send(html);
 });
 router.get('/:id/chat',(req,res)=>res.json({...store.view(auth(res).accountId,req.params.id,typeof req.query.known==='string'?req.query.known:undefined),csrfToken:res.locals.publicSession.csrfToken}));
 router.post('/:id/name',(req,res)=>res.json(store.rename(auth(res).accountId,req.params.id,deviceNameInput.parse(req.body).name)));
 router.post('/:id/chat',(req,res)=>{const body=message.parse(req.body);store.submit(auth(res).accountId,req.params.id,body.requestId,body.message,body.app,body.draft);res.status(202).json({accepted:true});});
 router.post('/:id/poll',(req,res)=>{const body=scoped.parse(req.body);res.json({task:store.poll(auth(res),req.params.id,body.proof),desk:store.deskHint(auth(res).accountId,req.params.id)});});
 router.post('/:id/receipt',(req,res)=>{const body=receipt.parse(req.body);store.receipt(auth(res),req.params.id,body.proof,body.requestId,body.ok,body.text);res.json({received:true});});
 router.post('/:id/pause',(req,res)=>{const body=scoped.parse(req.body);store.pause(auth(res),req.params.id,body.proof);res.json({paused:true});});
 return router;
}
