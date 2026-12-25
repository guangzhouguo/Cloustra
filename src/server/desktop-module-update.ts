import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {computerOriginSchema,computerTokenSchema} from '../shared/computer-connection.js';
import {readReleaseInfo} from './developer-versions.js';

const version=z.string().max(80).regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
const build=z.string().regex(/^development-[A-Za-z0-9][A-Za-z0-9._-]{0,83}$/);
export const desktopModuleOfferSchema=z.object({
 version,buildId:build,channel:z.literal('development'),platform:z.enum(['darwin','linux']),arch:z.enum(['x64','arm64']),fromBuildId:build,
 name:z.string().max(181).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\.cloustra-update$/),
 size:z.number().int().positive().max(64*1024*1024),sha256:z.string().regex(/^[a-f0-9]{64}$/)
}).strict();
export type DesktopModuleOffer=z.infer<typeof desktopModuleOfferSchema>;
type Options={connector:()=>{origin:string;secret:string;basePath?:string}|null;projectRoot:string;fetch?:typeof fetch;platform?:string;arch?:string};
const connectorSchema=z.object({origin:computerOriginSchema,secret:computerTokenSchema,
 basePath:z.string().regex(/^\/computers\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i).optional()}).strict();
const resultSchema=z.union([
 z.object({update:z.null()}).strict(),
 z.object({update:desktopModuleOfferSchema,token:z.string().min(40).max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
  expiresAt:z.number().int().positive()}).strict()
]);
const unavailable=()=>Object.assign(Error('更新服务暂不可用，请稍后重试。'),{status:503});
const changed=()=>Object.assign(Error('可用更新已变化，请重新检查更新。'),{status:409});
function newer(candidate:string,current:string){
 const parts=current.split('.').map(BigInt);
 for(const [index,part] of candidate.split('.').map(BigInt).entries())if(part!==parts[index])return part>parts[index];
 return false;
}

async function bounded(response:Response,limit:number,exact=false){
 const length=response.headers.get('content-length');
 if(response.status!==200||!response.body||length!==null&&(!/^\d+$/.test(length)||Number(length)>limit||exact&&Number(length)!==limit)){
  await response.body?.cancel();throw unavailable();
 }
 // Bound even chunked responses, without retaining an extra copy of a large package.
 const bytes=Buffer.alloc(limit);let offset=0;
 for await(const chunk of response.body){
  if(chunk.byteLength>limit-offset)throw unavailable();
  bytes.set(chunk,offset);offset+=chunk.byteLength;
 }
 if(exact&&offset!==limit)throw unavailable();
 return bytes.subarray(0,offset);
}

async function download(get:typeof fetch,origin:string,token:string,update:DesktopModuleOffer){
 const signal=AbortSignal.timeout(20*60_000);
 let response=await get(origin+'/api/hub/updates/development/modules/'+update.name,{
  method:'GET',headers:{Authorization:'Bearer '+token},redirect:'manual',signal});
 if([301,302,303,307,308].includes(response.status)){
  await response.body?.cancel();
  const url=new URL(response.headers.get('location')??'');
  if(url.protocol!=='https:'||!['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(url.hostname)
   ||url.username||url.password||url.port||url.hash)throw unavailable();
  // Follow at most one signed GitHub asset URL, using neither device nor grant credentials.
  response=await get(url.href,{method:'GET',redirect:'error',signal});
 }
 const bytes=await bounded(response,update.size,true);
 if(createHash('sha256').update(bytes).digest('hex')!==update.sha256)throw unavailable();
 return bytes;
}

/** A check exposes only the offer. Confirmation must reselect exactly that package for the running build. */
export async function fetchDesktopModule(options:Options,expected?:DesktopModuleOffer):Promise<{update:DesktopModuleOffer|null;bytes?:Buffer}>{
 const release=readReleaseInfo(join(options.projectRoot,'dist/server'));
 const platform=options.platform??process.platform,arch=options.arch??process.arch;
 if(!release)throw Object.assign(Error('当前安装包的版本信息不完整。'),{status:409});
 if(release.channel!=='development'||!['darwin','linux'].includes(platform)||!['arm64','x64'].includes(arch)){
  if(expected!==undefined)throw changed();
  return {update:null};
 }
 if(!version.safeParse(release.version).success||!build.safeParse(release.buildId).success)throw changed();
 let connection:z.infer<typeof connectorSchema>;
 try{connection=connectorSchema.parse(options.connector());}
 catch{throw Object.assign(Error('此安装尚未接入云端，请在首次接入完成后检查更新。'),{status:409});}
 const get=options.fetch??fetch;
 const query=new URLSearchParams({channel:release.channel,platform,arch,fromBuildId:release.buildId});
 let response:Response;
 try{
  response=await get(connection.origin+(connection.basePath??'')+'/api/hub/updates/module?'+query,{
   method:'POST',headers:{Authorization:'Bearer '+connection.secret,'Content-Type':'application/json'},body:'{}',
   redirect:'error',signal:AbortSignal.timeout(10_000)});
 }catch{throw unavailable();}
 // Distinguish a missing hub route from a missing local route (404). Never forward upstream bodies.
 if([401,403,404,405,501].includes(response.status)){
  await response.body?.cancel().catch(()=>{});
  if(response.status===401||response.status===403)throw Object.assign(Error('此电脑的更新授权未通过。'),{status:403});
  throw Object.assign(Error('云端尚未提供开发版更新服务。'),{status:501});
 }
 let result:z.infer<typeof resultSchema>;
 try{
  result=resultSchema.parse(JSON.parse((await bounded(response,8192)).toString('utf8')));
 }catch{throw unavailable();}
 const {update}=result;
 if(!update||update.platform!==platform||update.arch!==arch||update.fromBuildId!==release.buildId
  ||update.buildId===release.buildId||!newer(update.version,release.version)){
  if(expected!==undefined)throw changed();
  return {update:null};
 }
 const now=Date.now();
 if(result.expiresAt<=now||result.expiresAt>now+30*60_000+10_000)throw unavailable();
 if(expected===undefined)return {update};
 if(!isDeepStrictEqual(update,expected))throw changed();
 try{return {update,bytes:await download(get,connection.origin,result.token,update)};}
 catch{throw unavailable();}
}
