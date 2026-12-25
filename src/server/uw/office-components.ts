import {createRequire} from 'node:module';
import {join,dirname,basename} from 'node:path';
import {realpath,lstat,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import express from 'express';
import {z} from 'zod';
import {secureDirectory} from '../../shared/private-files.mjs';
import type {OfficeAction,OfficeComponent,OfficeEngine} from '../../shared/office-components.js';
import {diskBytes,downloadAsset,target,unpackOffice,type Progress} from './office-install.js';
import {executable,kitName,officeBinary,officeRoot} from './office-paths.js';
import {resolveOfficeExecutable} from './office-preview.js';

const receipt=z.object({owner:z.literal('cloustra'),id:z.enum(['office','kit']),version:z.string(),bytes:z.number()});
const command=z.object({id:z.enum(['office','kit']),action:z.enum(['install','update','remove'])}).strict();
const measurements=new Map<string,Promise<number|undefined>>();
function measured(dir:string){
 const key=measurements.get(dir);
 if(key)return key;
 const value=diskBytes(dir).catch(()=>undefined);
 measurements.set(dir,value);
 return value;
}
async function existing(id:OfficeEngine):Promise<{source:'external';version?:string;bytes?:number}|undefined>{
 if(id==='office'){
  const file=await resolveOfficeExecutable(undefined,false).catch(()=>undefined);
  if(file){
   const bin=dirname(await realpath(file));
   const config=await readFile(join(bin,process.platform==='win32'?'bootstrap.ini':'bootstraprc'),'utf8').catch(()=>'');
   const version=config.match(/ProductKey=LibreOffice(?:Dev)? ([0-9.]+)/)?.[1];
   const dir=dirname(bin);
   const bytes=basename(bin)==='program'&&version?await measured(dir):undefined;
   return {source:'external' as const,version,bytes};
  }
 }else{
  try{
   const file=createRequire(import.meta.url).resolve(kitName()+'/package.json');
   const pkg=JSON.parse(await readFile(file,'utf8'));
   await lstat(join(dirname(file),'prebuilds.json'));
   return {source:'external' as const,version:String(pkg.version),bytes:await measured(dirname(file))};
  }catch{/* The lightweight adapter may be present without an engine. */}
 }
}
export class OfficeComponents{
 private jobs=new Map<OfficeEngine,Progress>();
 private errors=new Map<OfficeEngine,string>();
 constructor(private root=officeRoot(),private detect=existing,private download=downloadAsset,private unpack=unpackOffice){}
 get busy(){return this.jobs.size;}
 async status(id:OfficeEngine):Promise<OfficeComponent>{
  const dir=join(this.root,id),info=target(id);
  const common={id,supportsPreview:id==='office'||process.platform==='darwin',available:info?.version,progress:this.jobs.get(id),error:this.errors.get(id),
   downloadSize:info?.asset.size||undefined,installedSize:info?.asset.unpacked};
  const entry=await lstat(dir).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e;});
  if(entry){
   if(!entry.isDirectory())throw Error('组件目录无效');
   const data=receipt.parse(JSON.parse(await readFile(join(dir,'cloustra-install.json'),'utf8')));
   if(data.id!==id)throw Error('组件标识不符');
   const file=id==='office'?officeBinary(dir):join(dir,'node_modules',kitName(),'prebuilds.json');
   const ok=id==='office'?await executable(file):await lstat(file).then(f=>f.isFile(),()=>false);
   return {...common,source:'managed',bytes:data.bytes,version:ok?data.version:undefined,error:common.error??(ok?undefined:'组件不完整，请重新安装。')};
  }
  return {...common,...(await this.detect(id)??{source:'missing' as const})};
 }
 async list(){return Promise.all([this.status('office'),this.status('kit')]);}
 async start(id:OfficeEngine,action:OfficeAction){
  const found=await this.status(id),info=target(id);
  if(this.jobs.has(id)||found.source==='external'||(action==='install')!==(found.source==='missing')||
   (action!=='remove'&&(!info||found.version===info.version)))return false;
  const progress={phase:action==='remove'?'正在卸载':'正在下载',received:0};
  this.jobs.set(id,progress);
  this.errors.delete(id);
  void this.change(id,action,progress).catch(()=>{
   this.errors.set(id,progress.phase==='正在下载'?'下载或校验失败，请检查网络并重试。':'操作未完成，请检查磁盘空间、系统依赖及组件占用后重试。');
  }).finally(()=>this.jobs.delete(id));
  return true;
 }
 private async change(id:OfficeEngine,action:OfficeAction,progress:Progress){
  secureDirectory(this.root);
  const dir=join(this.root,id),work=await mkdtemp(join(this.root,'.stage-'));
  const out=join(work,'new'),backup=join(work,'previous');
  let preserve=false;
  try{
   if(action!=='remove'){
    const {asset,version}=target(id)!;
    const file=join(work,'download.'+asset.url.split('.').pop());
    await this.download(asset,file,progress);
    progress.phase='正在安装';
    await this.unpack(id,file,work,out,version);
    await writeFile(join(out,'cloustra-install.json'),JSON.stringify({owner:'cloustra',id,version,bytes:await diskBytes(out)}),{flag:'wx',mode:0o600});
   }
   const now=await this.status(id);
   if(action==='install'){
    if(now.source!=='missing')throw Error('安装状态已变化');
    await rename(out,dir);
   }else{
    if(now.source!=='managed')throw Error('组件不受管理');
    await rename(dir,backup);
    if(action==='update'){
     try{await rename(out,dir);}catch(error){
      preserve=true;await rename(backup,dir);preserve=false;throw error;
     }
    }
   }
  }finally{if(!preserve)await rm(work,{recursive:true,force:true});}
 }
}
export function officeComponentRoutes(service:OfficeComponents){
 const router=express.Router();
 router.use((_req,res,next)=>{
  res.set('Cache-Control','no-store');
  if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在目标电脑本机管理组件。'});
  next();
 });
 router.get('/',async(_req,res)=>{res.json(await service.list());});
 router.post('/',express.json({limit:'1kb',inflate:false}),async(req,res)=>{
  const input=command.safeParse(req.body);
  if(!input.success)return res.status(400).json({error:'组件请求无效。'});
  if(!await service.start(input.data.id,input.data.action))return res.status(409).json({error:'组件状态已变化，请刷新。'});
  return res.status(202).json(await service.list());
 });
 return router;
}
