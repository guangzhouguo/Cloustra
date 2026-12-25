import express from 'express';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';
import {convertOfficeToPdf,officePreviewReady} from './office-preview.js';

type Proof={accountId:string;sessionId:string;brainId:string;csrfToken:string};
type Authority=(res:express.Response)=>Promise<Proof|undefined>;
const format=z.enum(['doc','docx','ppt','pptx','xlsx']);

// A preview is one explicit transfer, not a workspace upload. Do not persist
// filenames, converted output or a document record on the receiving computer.
export function officePreviewRoutes(authority:Authority){
 const router=express.Router();
 let busy=false;
 router.use(async(req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(req.method!=='GET'&&req.method!=='POST')return res.sendStatus(405);
  if(res.locals.accessMode!=='local'){
   const proof=await authority(res).catch(()=>undefined);
   if(!proof)return res.sendStatus(403);
   if(req.method==='POST'&&(req.header('X-Office-Brain')!==proof.brainId||req.header('X-Office-Account')!==proof.accountId||req.header('X-Office-Session')!==proof.sessionId))return res.sendStatus(403);
   res.locals.officeProof=proof;
  }
  const ready=await officePreviewReady();
  if(req.method==='GET')return res.json({...res.locals.officeProof,ready});
  if(!ready)return res.status(503).json({error:'请在主机的应用中心安装办公预览组件。'});
  if(busy)return res.status(409).json({error:'正在转换其他文档。'});
  busy=true;
  const finish=()=>{busy=false;};
  res.once('close',finish);
  next();
 });
 router.post('/',express.raw({type:'application/octet-stream',limit:'50mb',inflate:false}),async(req,res)=>{
  const kind=format.safeParse(req.header('X-Office-Format'));
  if(!kind.success||!Buffer.isBuffer(req.body))return res.sendStatus(400);
  const proof=res.locals.officeProof as Proof|undefined;
  const allowed=async()=>{
   if(!proof)return res.locals.accessMode==='local';
   const current=await authority(res).catch(()=>undefined);
   return current?.brainId===proof.brainId&&current.accountId===proof.accountId&&current.sessionId===proof.sessionId;
  };
  if(!await allowed())return res.sendStatus(403);
  const temp=await mkdtemp(join(tmpdir(),'cloustra-preview-')),abort=new AbortController();
  res.once('close',()=>abort.abort());
  try{
   const file=join(temp,'input.'+kind.data);
   await writeFile(file,req.body,{mode:0o600,flag:'wx'});
   const output=await convertOfficeToPdf(file,temp,kind.data,{signal:abort.signal});
   if(!await allowed())return res.sendStatus(403);
   res.set({'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="preview.pdf"'}).send(await readFile(output));
  }finally{await rm(temp,{recursive:true,force:true});}
 });
 return router;
}
