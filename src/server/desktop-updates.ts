import {privatePath} from '../shared/private-files.mjs';
import {constants,openSync,closeSync,fstatSync,lstatSync,readFileSync,existsSync} from 'node:fs';
import {join,dirname,basename,resolve} from 'node:path';
import {desktopUpgradeWorkPending} from '../shared/desktop-update-work.mjs';
export {desktopUpgradeWorkPending} from '../shared/desktop-update-work.mjs';
import express from 'express';
import {z} from 'zod';
import {desktopModuleOfferSchema,fetchDesktopModule} from './desktop-module-update.js';
import {readReleaseInfo} from './developer-versions.js';

const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
const setupRestarts=new Set<string>();
function privateJSON(path:string,max=65536){const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||!privatePath(path,stat)||stat.size>max)throw fail('本机更新配置权限不正确。');return JSON.parse(readFileSync(fd,'utf8'));}finally{closeSync(fd);}}
/** Read-only boundary: the business server never imports the recovery mutators. */
export function desktopUpgradeBlocked(dataDir:string){
 if(setupRestarts.has(resolve(dataDir)))return true;
 const directory=join(dirname(resolve(dataDir)),basename(resolve(dataDir))+' Updates'),file=join(directory,'active.json');if(!existsSync(file))return false;
 try{const dir=lstatSync(directory);if(!dir.isDirectory()||dir.isSymbolicLink()||!privatePath(directory,dir))return true;const tx=privateJSON(file);return tx.format!==1||tx.dataDir!==resolve(dataDir)||!['committed','restored','cancelled'].includes(tx.phase);}catch{return true;}
}
/** Close the existing cross-protocol admission gate before inspecting all work.
 * A failed launcher cannot leave a live process blocked indefinitely. */
export function beginSetupRestart(dataDir:string,active:number){
 const key=resolve(dataDir);if(desktopUpgradeBlocked(key))throw fail('正在启用连接或更新应用，请稍候。');
 setupRestarts.add(key);
 try{if(desktopUpgradeWorkPending(key,active))throw fail('当前仍有任务或操作进行中，请结束后再启用连接。');}catch(error){setupRestarts.delete(key);throw error;}
 const timer=setTimeout(()=>setupRestarts.delete(key),30000);timer.unref();
 return()=>{clearTimeout(timer);setupRestarts.delete(key);};
}
export function desktopUpgradeStartupAllowed(dataDir:string,version:string|undefined){
 if(!desktopUpgradeBlocked(dataDir))return true;
 try{const tx=privateJSON(join(dirname(resolve(dataDir)),basename(resolve(dataDir))+' Updates','active.json'));return tx.format===1&&tx.dataDir===resolve(dataDir)&&(['installing','validating'].includes(tx.phase)||tx.phase==='preparing'&&typeof version==='string'&&tx.oldVersion===version);}catch{return false;}
}
const configSchema=z.object({origin:z.string().refine(v=>{try{return v.startsWith('https://')&&new URL(v).origin===v;}catch{return false;}}),secret:z.string().regex(/^[A-Za-z0-9_-]{43}$/),basePath:z.string().regex(/^\/computers\/[a-f0-9-]{36}$/i).optional()}).strict();
export async function localUpdateConfiguration(options:{projectRoot:string;dataDir:string;fetch?:typeof fetch}){
 const release=readReleaseInfo(join(options.projectRoot,'dist/server'));
 if(!existsSync(join(options.projectRoot,'installation.json')))throw fail('源码工作区由 Git 流程维护，请在个人分支开发并汇合；不进行安装包覆盖更新。');
 const installed=JSON.parse(readFileSync(join(options.projectRoot,'installation.json'),'utf8'));
 if(!release||installed.application!=='mac-butler'||installed.format!==1||installed.buildId!==release.buildId||installed.channel!==release.channel)throw fail('当前安装包的版本信息不完整。');
 let config:z.infer<typeof configSchema>;try{config=configSchema.parse(privateJSON(join(options.dataDir,'cloud-inbox.json')));}catch{throw fail('此安装尚未接入云端，请在首次接入完成后检查更新。');}
 const response=await(options.fetch??fetch)(config.origin+(config.basePath??'')+'/api/hub/updates/access?channel='+release.channel,{method:'POST',headers:{Authorization:'Bearer '+config.secret,'Content-Type':'application/json'},body:'{}',redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!response.ok)throw fail('暂时无法读取私有更新。原云端连接已保留，请稍后重试。',503);
 const text=await response.text();if(text.length>4096)throw fail('更新服务返回的数据不正确。');
 const grant=z.object({feedUrl:z.literal(config.origin+`/api/hub/updates/${release.channel}/appcast.xml`),token:z.string().min(40).max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),expiresAt:z.number().int().min(Date.now()+1000).max(Date.now()+30*60_000+10000)}).strict().parse(JSON.parse(text));
 return{...grant,channel:release.channel,origin:config.origin};
}
const moduleRequest=z.object({expected:desktopModuleOfferSchema.optional()}).strict();
export function desktopUpdateRoutes(options:{connector?:Parameters<typeof fetchDesktopModule>[0]['connector'];projectRoot:string;dataDir:string;token:string;active:()=>number;idleReceipts?:()=>Promise<Set<string>>}){
 const router=express.Router();router.use((_req,res,next)=>res.locals.accessMode==='local'?next():res.status(403).json({error:'请在本机应用内更新。'}));
 router.get('/config',async(_req,res)=>{res.json(await localUpdateConfiguration(options));});
 // The common local POST middleware verifies Origin and X-Butler-Token.
 // Return no hub credentials or asset URLs to the desktop client.
 let downloading=false;
 router.post('/module',express.json({limit:'4kb',inflate:false}),async(req,res)=>{
  res.set('Cache-Control','no-store');
  const input=moduleRequest.safeParse(req.body);
  if(!input.success)return res.status(400).json({error:'更新请求无效。'});
  if(!options.connector)return res.status(409).json({error:'此安装尚未接入云端。'});
  const {expected}=input.data;
  if(downloading)return res.status(409).json({error:'正在下载更新包。'});
  if(expected)downloading=true;
  try{
   const {update,bytes}=await fetchDesktopModule({projectRoot:options.projectRoot,connector:options.connector},expected);
   if(!expected)return res.json({update});
   if(!bytes)throw fail('可用更新已变化，请重新检查更新。');
   return res.type('application/octet-stream').send(bytes);
  }finally{if(expected)downloading=false;}
 });
 router.get('/status',(_req,res)=>{
  const release=readReleaseInfo(join(options.projectRoot,'dist/server'));let record:{pid?:number;root?:string;launchId?:string;buildId?:string}={};try{record=privateJSON(join(options.dataDir,'server-process.json'));}catch{}
  res.json({...release,projectRoot:options.projectRoot,quarantined:desktopUpgradeBlocked(options.dataDir),owned:record.pid===process.pid&&record.root===options.projectRoot&&record.buildId===release?.buildId,launchId:record.launchId,csrfToken:options.token});
 });
 router.post('/drain',async(_req,res)=>{const idle=await options.idleReceipts?.();res.json({busy:desktopUpgradeWorkPending(options.dataDir,options.active(),idle),liveReceiptsChecked:!!options.idleReceipts});});
 return router;
}
