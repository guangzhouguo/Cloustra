import express from 'express';
import {readFileSync} from 'node:fs';
import {basename,dirname,resolve} from 'node:path';
import {z} from 'zod';
import {setClientCacheHeaders} from './response-delivery.js';
import {DeveloperVersions,readBuildInfo,readReleaseInfo} from './developer-versions.js';
import {buildInfoSchema,releaseInfoSchema,type DeveloperStatus} from '../shared/build-info.js';
import type {ComputerAccess} from './computer-access.js';
import {cacheablePreviewAsset,previewAssetCacheControl} from '../shared/preview-cache.js';

export function createDeveloperStatusReader(versions:DeveloperVersions,computer:ComputerAccess){
 const runningRelease=readReleaseInfo(resolve(versions.installedDirectory,'../server'));
 const running=runningRelease?buildInfoSchema.parse(Object.fromEntries(Object.entries(runningRelease).filter(([key])=>!['channel','tag'].includes(key)))):null;
 return async(accessMode:string):Promise<DeveloperStatus>=>{
  let publicUrl:string|null=null,previewUrl:string|null=null,published:DeveloperStatus['published']=null;
  let publishedRelease:NonNullable<DeveloperStatus['channels']>['published']=null;
  let previewNote='此电脑尚未配置公网连接。';
  try{
   const setup=computer.status();publicUrl=setup.url??null;
   if(publicUrl){
    const result=await Promise.allSettled([
     fetch(new URL('build-info.json',publicUrl),{redirect:'error',signal:AbortSignal.timeout(3000)}).then(async response=>{
      if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return null;
      const text=await response.text();if(text.length>4096)return null;const value=buildInfoSchema.safeParse(JSON.parse(text));return value.success?value.data:null;
     }),computer.previewConnection(),
     fetch(new URL('release-info.json',publicUrl),{redirect:'error',signal:AbortSignal.timeout(3000)}).then(async response=>{
      if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return null;
      const text=await response.text();if(text.length>4096)return null;const value=releaseInfoSchema.safeParse(JSON.parse(text));return value.success?value.data:null;
     }),
    ]);
    if(result[0].status==='fulfilled')published=result[0].value;
    if(result[2].status==='fulfilled'&&result[2].value?.buildId===published?.buildId)publishedRelease=result[2].value;
    if(result[1].status==='fulfilled'){previewUrl=result[1].value.url;previewNote=result[1].value.note;}
    else previewNote='公网预览网关尚未接通；本机预览可正常使用。';
   }
  }catch{previewNote='公网版本暂时无法读取；本机预览可正常使用。';}
  let previewBuild:DeveloperStatus['previewBuild']=null;
  if(previewUrl)try{
   const response=await fetch(new URL('build-info.json',previewUrl),{redirect:'error',signal:AbortSignal.timeout(3000)});
   if(response.ok&&response.headers.get('content-type')?.includes('application/json')){
    const text=await response.text();if(text.length<=4096){const parsed=buildInfoSchema.safeParse(JSON.parse(text));if(parsed.success)previewBuild=parsed.data;}
   }
  }catch{ /* An unverified mobile build must not be presented as synchronized. */ }
  const backendRelease=readReleaseInfo(resolve(versions.installedDirectory,'../server')),backendInstalled=backendRelease?buildInfoSchema.parse(Object.fromEntries(Object.entries(backendRelease).filter(([key])=>!['channel','tag'].includes(key)))):null;
  await versions.settled();
  const value:DeveloperStatus={...versions.status(),backendInstalled,running,installed:readBuildInfo(versions.installedDirectory),published,publicUrl,previewUrl,previewNote,previewBuild,canManage:versions.allowed&&accessMode==='local',channels:{running:runningRelease,installed:readReleaseInfo(versions.installedDirectory),published:publishedRelease}};
  return value;
 };
}
export function developerRoutes(versions:DeveloperVersions,computer:ComputerAccess,onDisable:()=>void=()=>{},includeStatus=true){
 const router=express.Router();
 if(includeStatus){const readStatus=createDeveloperStatusReader(versions,computer);router.get('/status',async(_req,res)=>res.json(await readStatus(res.locals.accessMode)));}

 router.use((_req,res,next)=>versions.allowed&&res.locals.accessMode==='local'?next():res.status(403).json({error:'请在开发版主机上管理开发预览。'}));
 router.use(express.json({limit:'2kb',inflate:false}));
 router.post('/latest',async(req,res)=>{
  z.object({}).strict().parse(req.body);
  await versions.refresh(true);
  res.json(versions.status());
 });
 router.post('/releases',async(req,res)=>{z.object({}).strict().parse(req.body);const release=await versions.refresh();res.status(201).json(release);});
 router.post('/selection',(req,res)=>{const {buildId}=z.object({buildId:z.string()}).strict().parse(req.body);res.json(versions.select(buildId));});
 router.post('/enabled',(req,res)=>{const {enabled}=z.object({enabled:z.boolean()}).strict().parse(req.body);const value=versions.enable(enabled);if(!enabled)onDisable();res.json(value);});
 return router;
}

export function previewFiles(versions:DeveloperVersions){
 const router=express.Router();
 const document=(id:string,entry='index.html')=>{
  const prefix=`/_developer-preview/r/${id}`;
  const html=readFileSync(versions.file(id,entry),'utf8')
   .replace(/(\b(?:src|href)\s*=\s*["'])(?:\.\/|\/)(?!\/|tools\/|api\/)/g,`$1${prefix}/`);
  const metadata=`<meta name="butler-client-base" content="${prefix}">`;
  return /<head\b[^>]*>/i.test(html)?html.replace(/<head\b[^>]*>/i,match=>match+metadata):metadata+html;
 };
 router.use(async(req,res,next)=>{
  res.setHeader('Cache-Control','no-store');
  if(!['GET','HEAD'].includes(req.method))return res.status(405).end();
  if(!versions.allowed)return res.status(403).send('当前主机不提供开发入口。');
  await versions.settled();
  res.locals.previewId=versions.activePreview();
  if(!res.locals.previewId)return res.status(409).send('开发者预览已关闭，请在本机设置中启用。');
  next();
 });
 router.get('/',(req,res)=>{
  const selected=res.locals.previewId,query=req.originalUrl.includes('?')?'?'+req.originalUrl.split('?').slice(1).join('?'):'';
  // Existing isolated gateways probe HEAD for this redirect before proxying.
  // Keep that contract while serving daily GET navigation at its fixed URL.
  if(req.method==='HEAD')return res.redirect(302,`/_developer-preview/r/${selected}/${query}`);
  try{res.type('html').send(document(selected!));}
  catch{res.status(404).send('预览文件不存在，请重新打开预览。');}
 });
 router.get('/office.html',(_req,res)=>{
  try{res.type('html').send(document(res.locals.previewId,'office.html'));}
  catch{res.status(404).send('预览文件不存在，请重新打开预览。');}
 });
 router.get(/^\/r\/([A-Za-z0-9][A-Za-z0-9._-]{0,95})\/(.*)$/,(req,res)=>{
  try{
   const id=String(req.params[0]),path=String(req.params[1]||'index.html');
   const isDocument=path==='index.html'||path==='office.html';
   // Old bookmarks follow the latest document. Missing UI assets stay missing
   // to avoid mixing builds; file() retains only the original download runtime.
   if(isDocument&&id!==res.locals.previewId){
    const query=req.originalUrl.includes('?')?'?'+req.originalUrl.split('?').slice(1).join('?'):'';
    return res.redirect(302,'/_developer-preview/'+(path==='office.html'?'office.html':'')+query);
   }
   if(isDocument){
    res.type('html').send(document(id,path));
   // file() already rejects hidden/traversal paths and links. Scope sendFile to
   // its validated parent so the private .local storage root is not a dotfile.
   }else {
    let file=versions.file(id,path);
    if(cacheablePreviewAsset(`/_developer-preview/r/${id}/${path}`))res.setHeader('Cache-Control',previewAssetCacheControl);
    // This immutable script is compressed once at build time, before crossing the relay.
    if(/^assets\/frame-[A-Za-z0-9_-]+\.js$/.test(path)){
     res.vary('Accept-Encoding');
     if(!req.headers.range&&req.headers['accept-encoding']&&req.acceptsEncodings('br','identity')==='br'){
      try{file=versions.file(id,path+'.br');res.type('js').set('Content-Encoding','br');}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
     }
    }
    res.sendFile(basename(file),{root:dirname(file),cacheControl:false},error=>{
     if(!error)return;
     if(res.headersSent){res.destroy();return;}
     res.setHeader('Cache-Control','no-store');res.status(404).send('预览文件不存在，请重新打开预览。');
    });
   }
  }catch{res.setHeader('Cache-Control','no-store');res.status(404).send('预览文件不存在，请重新打开预览。');}
 });
 router.use((_req,res)=>res.status(404).send('预览文件不存在。'));
 return router;
}
