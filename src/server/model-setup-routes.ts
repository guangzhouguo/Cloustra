import express,{type ErrorRequestHandler} from 'express';
import {createPublicKey,verify} from 'node:crypto';
import {modelEditMessage,modelSetupBody,openModelEdit,openModelSetup,type ModelEdit} from '../shared/model-setup.js';
import {createFormOffer} from '../shared/website-fill.js';
import {managedResult,modelCommandMessage,openModelCommand,type ModelManagement} from '../shared/model-management.js';
import {ModelManagementError,type ModelService} from './model-service.js';
import {ModelOperationError} from './model-service-storage.js';

type Proof={accountId:string;brainId:string;sessionId:string;csrfToken:string};
type Authority={proof:Proof;assertAuthorized:()=>void;matchesSigner:(key:string)=>boolean};
type Ticket=Omit<Proof,'csrfToken'>&{
 generation:string;edit?:ModelEdit;management?:ModelManagement;privateKey:CryptoKey;expires:number;timer:NodeJS.Timeout;
};
const ttl=120_000,capacity=64;

/** Account-only HTTP control. A management offer alone discloses no catalog. */
export function modelSetupRoutes(service:ModelService,authorize:(req:express.Request,res:express.Response)=>Promise<Authority|undefined>,onChange?:()=>void){
 const router=express.Router(),tickets=new Map<string,Ticket>();
 function discard(id:string){
  const ticket=tickets.get(id);
  if(ticket){clearTimeout(ticket.timer);tickets.delete(id);}
 }
 router.all('/',async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(req.method!=='GET'&&req.method!=='POST')return res.sendStatus(405);
  if(res.locals.accessMode!=='public')return res.sendStatus(403);
  const authority=await authorize(req,res);
  if(!authority)return res.sendStatus(403);
  const {proof,assertAuthorized}=authority;
  assertAuthorized();
  if(req.method==='POST'){
   res.locals.modelSetup=authority;
   return next();
  }
  await service.ensureKeeper();
  assertAuthorized();
  // Old callers keep their strict first-use response. A missing opt-in
  // cannot silently turn setup into replacement of an active connection.
  const manage=req.header('X-Cloustra-Model-Manage')==='1';
  const allowEdit=req.header('X-Cloustra-Model-Edit')==='1';
  const lookup=()=>manage?service.managementTarget(proof):service.setupTarget(proof,allowEdit);
  const target=lookup();
  if(!target)return res.json({...proof,setup:{configured:true}});
  const {offer,privateKey}=await createFormOffer();
  assertAuthorized();
  const {generation}=target;
  if(lookup()?.generation!==generation)return res.sendStatus(409);
  const management=target.kind==='manage'?{offer,generation}:undefined;
  const edit=target.kind==='edit'?{offer,generation,activeId:target.activeId,baseUrl:target.baseUrl,model:target.model}:undefined;
  if(tickets.size>=capacity)discard(tickets.keys().next().value!);
  const {accountId,brainId,sessionId}=proof;
  const timer=setTimeout(()=>tickets.delete(offer.ticket),ttl).unref();
  tickets.set(offer.ticket,{accountId,brainId,sessionId,generation,edit,management,privateKey,expires:performance.now()+ttl,timer});
  const setup=target.kind==='manage'?{configured:true,management}:target.kind==='edit'?{configured:true,edit}:
   {configured:false,offer,...(allowEdit?{activeId:target.activeId}:{})};
  res.json({...proof,setup});
 });
 router.post('/',express.json({limit:'20kb',inflate:false}),async(req,res)=>{
  const call=modelSetupBody.safeParse(req.body);
  if(!call.success)return res.sendStatus(400);
  const {proof,assertAuthorized,matchesSigner}=res.locals.modelSetup as Authority;
  const {binding,sessionId,input}=call.data;
  if(binding.accountId!==proof.accountId||binding.brainId!==proof.brainId||sessionId!==proof.sessionId)return res.sendStatus(403);
  const ticket=tickets.get(input.ticket);
  if(!ticket)return res.sendStatus(409);
  if(ticket.accountId!==proof.accountId||ticket.brainId!==proof.brainId||ticket.sessionId!==sessionId)return res.sendStatus(403);
  // Consume before any asynchronous work, including failed decryption.
  discard(input.ticket);
  const guard=()=>{
   // Storage preserves only ModelOperationError across its commit boundary.
   try{assertAuthorized();}catch{throw new ModelOperationError('主机授权已过期。',403);}
   if(performance.now()>=ticket.expires)throw new ModelOperationError('设置请求已过期。',409);
  };
  guard();
  await service.ensureKeeper();
  guard();
  if(ticket.management){
   if(service.managementTarget(proof).generation!==ticket.generation)throw new ModelManagementError('MODEL_CHANGED');
  }else if(service.setupTarget(proof,!!ticket.edit)?.generation!==ticket.generation)return res.sendStatus(409);
  if('intent' in input){
   const {owner,...sealed}=input;
   if(sealed.intent==='manage'?!ticket.management:!ticket.edit)return res.sendStatus(409);
   try{
    const key=createPublicKey({key:Buffer.from(owner.publicKey,'base64'),type:'spki',format:'der'});
    const message=sealed.intent==='manage'?modelCommandMessage(binding,ticket.management!,sealed):
     modelEditMessage(binding,ticket.edit!,sealed);
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1'||
       key.export({type:'spki',format:'der'}).toString('base64')!==owner.publicKey||
       !verify('sha256',Buffer.from(message),{key,dsaEncoding:'ieee-p1363'},Buffer.from(owner.signature,'base64')))
     return res.sendStatus(403);
   }catch{return res.sendStatus(403);}
   const ownerGuard=()=>{
    guard();
    if(!matchesSigner(owner.publicKey))throw new ModelOperationError('主机授权已过期。',403);
   };
   ownerGuard();
   if(sealed.intent==='manage'){
    const command=await openModelCommand(ticket.privateKey,binding,ticket.management!,sealed).catch(()=>null);
    if(!command)return res.sendStatus(400);
    const managed=managedResult.parse(await service.manage(proof,ticket.generation,command,owner.publicKey,ownerGuard));
    if(command.kind==='change')onChange?.();
    ownerGuard();
    return res.json({configured:true,managed});
   }
   const replacement=await openModelEdit(ticket.privateKey,binding,ticket.edit!,sealed).catch(()=>null);
   if(!replacement)return res.sendStatus(400);
   await service.editActive(proof,ticket.edit!,replacement,owner.publicKey,ownerGuard);
  }else{
   if(ticket.edit||ticket.management)return res.sendStatus(409);
   const apiKey=await openModelSetup(ticket.privateKey,binding,input).catch(()=>null);
   if(!apiKey)return res.sendStatus(400);
   await service.setupInitial(proof,ticket.generation,input.model,apiKey,guard);
  }
  onChange?.();
  assertAuthorized();
  res.json({configured:true});
 });
 // Parser, key store and crypto errors can contain private input.
 const safeError:ErrorRequestHandler=(error,_req,res,_next)=>{
  if(error instanceof ModelManagementError){res.status(error.status).json({code:error.code});return;}
  res.sendStatus([400,403,409,413,415,429,503].includes(error?.status)?error.status:503);
 };
 router.use(safeError);
 return router;
}
