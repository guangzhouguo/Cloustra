import express from 'express';
import {join,resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {MspaceShares,MSPACE_FILE_LIMIT} from './mspace-shares.js';
import {MspaceDocuments} from './mspace-documents.js';
import {officeSaveSchema} from './uw/office-content.js';
import {officeAssetHeaders} from './office-assets.js';
import type {UwDocuments} from './uw/documents.js';

const uuid=z.string().uuid();
export function mspaceShareRoutes(options:{dataDir:string;projectRoot:string;documents?:UwDocuments;publicBase?:string}){
 let instance:MspaceShares|undefined;
 const store=()=>instance??=new MspaceShares(join(options.dataDir,'mspace-shares.sqlite'));
 const live=()=>new MspaceDocuments(store(),options.documents);
 const guests=express.Router(),owners=express.Router();
 guests.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');next();});
 // The guest surface uses only its invitation, never a Butler owner session.
 guests.use('/api/:spaceId',(req,res,next)=>{
  uuid.parse(req.params.spaceId);
  // Preview gateways intentionally strip ordinary Authorization. This credential
  // is accepted only inside the capability-scoped guest router, never for owners.
  const bearer=/^Bearer ([a-f0-9]{64})$/.exec(req.header('Authorization')??'')?.[1];
  const supplied=req.header('X-Mspace-Token'),capability=/^[a-f0-9]{64}$/.test(supplied??'')?supplied:undefined;
  const token=bearer&&capability&&bearer!==capability?'':capability??bearer??'';
  store().manifest(req.params.spaceId,token);res.locals.mspaceToken=token;next();
 });
 guests.get('/api/:spaceId',async(req,res)=>res.json(await live().manifest(req.params.spaceId,res.locals.mspaceToken)));
 guests.get('/api/:spaceId/events',(req,res)=>res.json(store().events(req.params.spaceId,res.locals.mspaceToken,z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(req.query.after??0))));
 guests.post('/api/:spaceId/events',express.json({limit:'16kb',inflate:false}),(req,res)=>{
  const input=z.object({requestId:uuid,fileId:uuid,actor:z.string().trim().min(1).max(80),text:z.string().trim().min(1).max(4000)}).strict().parse(req.body);
  res.json(live().comment(req.params.spaceId,res.locals.mspaceToken,input));
 });
 guests.get('/api/:spaceId/files/:fileId/content',async(req,res)=>res.json(await live().content(req.params.spaceId,res.locals.mspaceToken,uuid.parse(req.params.fileId))));
 guests.post('/api/:spaceId/files/:fileId/content',express.json({limit:'512kb',inflate:false}),async(req,res)=>{
  const input=z.object({requestId:uuid,revision:z.number().int().min(1).max(2**31-1),changes:z.unknown(),actor:z.string().trim().min(1).max(80).optional(),note:z.string().trim().min(1).max(4000).optional()}).strict().parse(req.body);
  const parsed=officeSaveSchema.parse({requestId:input.requestId,revision:input.revision-1,changes:input.changes});
  res.json(await live().saveContent(req.params.spaceId,res.locals.mspaceToken,uuid.parse(req.params.fileId),{...parsed,revision:input.revision,actor:input.actor,note:input.note}));
 });
 guests.get('/api/:spaceId/files/:fileId/pages/:page',async(req,res)=>{
  const image=await live().preview(req.params.spaceId,res.locals.mspaceToken,uuid.parse(req.params.fileId),z.coerce.number().int().min(1).max(10000).parse(req.params.page),req.query.revision===undefined?undefined:z.coerce.number().int().min(1).max(2**31-1).parse(req.query.revision));
  res.type('image/png').send(image.bytes);
 });
 guests.get('/api/:spaceId/files/:fileId',async(req,res)=>{
  const file=await live().read(uuid.parse(req.params.spaceId),res.locals.mspaceToken,uuid.parse(req.params.fileId));
  res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(file.file.name.split('/').at(-1)!)}`);
  res.type('application/octet-stream').send(file.bytes);
 });
 guests.put('/api/:spaceId/files/:fileId',express.raw({type:()=>true,limit:MSPACE_FILE_LIMIT,inflate:false}),async(req,res)=>{
  const revision=z.coerce.number().int().min(1).max(2**31-2).parse(req.query.revision);
  res.json(await live().write(uuid.parse(req.params.spaceId),res.locals.mspaceToken,uuid.parse(req.params.fileId),revision,Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0),req.query.requestId===undefined?undefined:uuid.parse(req.query.requestId)));
 });
 guests.post('/api/:spaceId/files',express.raw({type:()=>true,limit:MSPACE_FILE_LIMIT,inflate:false}),(req,res)=>{
  res.json(store().add(uuid.parse(req.params.spaceId),res.locals.mspaceToken,{name:z.string().parse(req.query.name),bytes:Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0)}));
 });
 guests.use('/api',(_req,res)=>res.status(404).json({error:'空间接口不存在。'}));
 const clientRoot=resolve(options.projectRoot,'dist/client');
 guests.get('/office.html',(_req,res)=>{for(const [key,value] of Object.entries(officeAssetHeaders('/office.html')!))res.setHeader(key,value);res.sendFile('office.html',{root:clientRoot});});
 guests.get('/office-cache-sw.js',(_req,res)=>res.sendFile('office-cache-sw.js',{root:clientRoot}));
 guests.use('/assets',express.static(join(clientRoot,'assets'),{index:false,dotfiles:'deny'}));
 const assets=existsSync(join(options.projectRoot,'dist/client/mspace/index.html'))?resolve(options.projectRoot,'dist/client/mspace'):resolve(options.projectRoot,'public/mspace');
 guests.use(express.static(assets,{index:'index.html',dotfiles:'deny'}));
 guests.use((_req,res)=>res.status(404).json({error:'共享页面不存在。'}));
 owners.get('/',(_req,res)=>res.json({items:store().list()}));
 owners.post('/',async(req,res)=>{
  const input=z.object({threadId:uuid,title:z.string().trim().min(1).max(120),permission:z.enum(['read','edit']),documentIds:z.array(uuid).min(1).max(50)}).strict().parse(req.body);
  if(!options.documents)return res.status(503).json({error:'此主机尚不支持 M 空间分享。'});
  const listed=await options.documents.list(input.threadId),selected=input.documentIds.map(id=>listed.items.find(file=>file.id===id));
  if(selected.some(file=>!file))return res.status(404).json({error:'部分文件已不在当前 M 空间，请刷新后重试。'});
  const files=[];let total=0;
  for(const doc of selected){
   const file=await(doc!.originalKind?options.documents.downloadNative(input.threadId,doc!.id,doc!.revision):doc!.notabilityFormat?options.documents.downloadOriginal(input.threadId,doc!.id):options.documents.download(input.threadId,doc!.id,doc!.revision));
   total+=file.bytes.length;
   if(file.bytes.length>MSPACE_FILE_LIMIT||total>200*1024*1024)return res.status(413).json({error:'试验版单文件最多 50 MB，空间总计最多 200 MB。'});
   files.push({name:doc!.name.normalize('NFC'),bytes:file.bytes,...(doc!.originalKind==='docx'?{source:{threadId:input.threadId,documentId:doc!.id,...(doc!.sourceFileId?{sourceFileId:doc!.sourceFileId}:{})}}:{})});
  }
  const share=store().create({...input,files}),path=`/mspace/?space=${share.id}#key=${share.token}`;
  res.json({id:share.id,path,expiresAt:share.expiresAt,...(options.publicBase?{url:options.publicBase+path}:{})});
 });
 owners.post('/:spaceId/link',async(req,res)=>{
  const input=z.object({threadId:uuid,documentId:uuid,fileId:uuid}).strict().parse(req.body);if(!options.documents)return res.status(503).json({error:'主机没有文档服务。'});
  const doc=(await options.documents.list(input.threadId)).items.find(doc=>doc.id===input.documentId);if(!doc||doc.originalKind!=='docx')return res.status(404).json({error:'原 Word 不在当前 M 空间。'});
  const bytes=(await options.documents.downloadNative(input.threadId,doc.id,doc.revision)).bytes;
  store().bindSource(uuid.parse(req.params.spaceId),input.fileId,{threadId:input.threadId,documentId:doc.id,...(doc.sourceFileId?{sourceFileId:doc.sourceFileId}:{})},createHash('sha256').update(bytes).digest('hex'));res.json({linked:true});
 });
 owners.post('/:spaceId/revoke',(req,res)=>{store().revoke(uuid.parse(req.params.spaceId));res.json({revoked:true});});
 return {guests,owners,close:()=>instance?.close()};
}
