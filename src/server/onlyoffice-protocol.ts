import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
import {constants,openSync,fstatSync,lstatSync,readFileSync,closeSync} from 'node:fs';
import {privatePath} from '../shared/private-files.mjs';
import {join} from 'node:path';
import {z} from 'zod';

export const failure=(status:number,message:string)=>Object.assign(new Error(message),{status});
export const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
export const maxOfficeBytes=50*1024*1024;
const urlSchema=z.string().url().max(2048).transform(value=>{
  const url=new URL(value);
  if(!/^https?:$/.test(url.protocol)||url.username||url.password||url.search||url.hash||/[%\\]/.test(url.pathname))
    throw failure(503,'ONLYOFFICE 配置中的服务地址无效。');
  return url.href.replace(/\/$/,'');
});
const configSchema=z.object({
  publicUrl:urlSchema,internalUrl:urlSchema.optional(),callbackBaseUrl:urlSchema,
  jwtSecret:z.string().min(32).max(1024),
}).strict();
export type OnlyOfficeConfig=z.infer<typeof configSchema>;

export function loadOnlyOfficeConfig(dataDir:string):OnlyOfficeConfig|undefined{
  const path=join(dataDir,'onlyoffice.json');
  let fd:number;
  try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw failure(503,'ONLYOFFICE 主机配置暂不可读。');}
  try{
    const stat=fstatSync(fd);
    const entry=lstatSync(path);
    if(!stat.isFile()||!entry.isFile()||stat.dev!==entry.dev||stat.ino!==entry.ino||stat.size>8192||stat.nlink!==1||!privatePath(path,entry)||!privatePath(dataDir))
      throw failure(503,'onlyoffice.json 需要使用当前用户的私有文件权限。');
    try{return configSchema.parse(JSON.parse(readFileSync(fd,'utf8')));}
    catch{throw failure(503,'ONLYOFFICE 服务地址或密钥配置无效。');}
  }finally{closeSync(fd);}
}

export function sign(payload:object,secret:string){
  const header=Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
  const claims=Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data=header+'.'+claims;
  return data+'.'+createHmac('sha256',secret).update(data).digest('base64url');
}

type Fields=Record<string,unknown>;
function object(value:unknown):value is Fields{return value!==null&&typeof value==='object'&&!Array.isArray(value);}
function verified(token:string,secret:string):Fields{
  const denied=failure(403,'ONLYOFFICE 签名无效或已过期。');
  if(token.length>512*1024)throw denied;
  const parts=token.split('.');
  if(parts.length!==3||parts.some(part=>!/^[-\w]+$/.test(part)))throw denied;
  const expected=createHmac('sha256',secret).update(parts[0]+'.'+parts[1]).digest();
  const supplied=Buffer.from(parts[2],'base64url');
  if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))throw denied;
  let header,claims;
  try{header=JSON.parse(Buffer.from(parts[0],'base64url').toString());claims=JSON.parse(Buffer.from(parts[1],'base64url').toString());}catch{throw denied;}
  const now=Date.now()/1000;
  if(!object(header)||header.alg!=='HS256'||!object(claims)||
    claims.exp!==undefined&&(typeof claims.exp!=='number'||claims.exp<=now)||
    claims.nbf!==undefined&&(typeof claims.nbf!=='number'||claims.nbf>now+30))throw denied;
  return claims;
}

function headerClaims(header:string|undefined,secret:string){
  const bearer=/^Bearer ([A-Za-z0-9._-]+)$/i.exec(header??'');
  if(!bearer)throw failure(403,'ONLYOFFICE 请求缺少有效签名。');
  return verified(bearer[1],secret);
}

export function assertDownload(header:string|undefined,secret:string,url:string){
  const claims=headerClaims(header,secret);
  if((claims.operation!==undefined&&claims.operation!=='download')||!object(claims.payload)||claims.payload.url!==url)
    throw failure(403,'文件下载签名与本次文件地址不匹配。');
}

const callbackSchema=z.object({
  key:z.string().min(1).max(128),status:z.number().int().refine(status=>[1,2,3,4,6,7].includes(status)),
  url:z.string().max(8192).optional(),filetype:z.string().max(12).optional(),lastsave:z.string().max(100).optional(),
});
export function signedCallback(header:string|undefined,body:unknown,secret:string){
  if(!object(body))throw failure(400,'ONLYOFFICE 保存回调格式无效。');
  // Header tokens wrap the request in payload; body tokens contain the claims directly.
  const inHeader=header!==undefined;
  if(!inHeader&&typeof body.token!=='string')throw failure(403,'ONLYOFFICE 回调缺少签名。');
  const claims=inHeader?headerClaims(header,secret):verified(body.token as string,secret);
  const signed=inHeader?claims.payload:claims;
  if(!object(signed)||(claims.operation!==undefined&&claims.operation!=='callback'))
    throw failure(403,'ONLYOFFICE 回调签名用途无效。');
  for(const field of ['key','status','url','filetype','lastsave']){
    if(Object.hasOwn(body,field)&&body[field]!==signed[field]||inHeader&&body[field]!==signed[field])
      throw failure(403,'ONLYOFFICE 保存参数与签名不符。');
  }
  const parsed=callbackSchema.safeParse(signed);
  if(!parsed.success)throw failure(400,'ONLYOFFICE 保存回调参数无效。');
  return parsed.data;
}

/** Keep a signed result URL on the configured Docs service, including when
 * its browser ingress and the host's internal address use different prefixes. */
export function validRelayOrigin(value:string){
 const match=/^http:\/\/[a-f0-9]{32}\.localhost:([1-9]\d{0,4})$/.exec(value);
 return !!match&&Number(match[1])>=1024&&Number(match[1])<=65535;
}
export function allowsRelay(config:OnlyOfficeConfig){
 const urls=[new URL(config.publicUrl),new URL(config.internalUrl??config.publicUrl)];
 return urls.every(url=>url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname))&&urls[0].pathname===urls[1].pathname;
}

export function resultUrl(value:string,config:OnlyOfficeConfig,relayOrigin?:string):URL{
  const denied=failure(403,'保存结果地址与配置的 ONLYOFFICE 服务不匹配。');
  let url:URL;
  try{url=new URL(value);}catch{throw denied;}
  if(url.username||url.password||url.hash||/%(?:25|2f|5c|2e)/i.test(url.pathname))throw denied;
  const internal=new URL(config.internalUrl??config.publicUrl);
  // Docs can return the browser-facing host used for this particular session.
  // The laptop must fetch the signed cache file from its own pinned service,
  // not connect to the client loopback host or any address from the callback.
  if(relayOrigin&&url.origin===relayOrigin&&validRelayOrigin(relayOrigin)&&allowsRelay(config)){
    const prefix=internal.pathname.replace(/\/$/,'')+'/cache/files/';
    if(!url.pathname.startsWith(prefix)||url.pathname.length<=prefix.length)throw denied;
    const target=new URL(internal.href);
    target.pathname=url.pathname;target.search=url.search;
    return target;
  }
  // A reverse proxy may expose a longer path on the same origin. Match the most specific one first.
  const bases=[new URL(config.publicUrl),internal].sort((a,b)=>b.pathname.length-a.pathname.length);
  for(const base of bases){
    const prefix=base.pathname.replace(/\/$/,'')+'/';
    if(url.origin!==base.origin||!url.pathname.startsWith(prefix))continue;
    const target=new URL(internal.href);
    target.pathname=internal.pathname.replace(/\/$/,'')+'/'+url.pathname.slice(prefix.length);
    target.search=url.search;
    return target;
  }
  throw denied;
}

export async function boundedBody(response:Response,limit:number){
  if(!response.ok||!response.body)throw failure(502,'ONLYOFFICE 服务未返回文件。');
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];let size=0;
  try{
    if(Number(response.headers.get('content-length')??0)>limit)throw failure(413,'ONLYOFFICE 响应超过大小限制。');
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;if(size>limit)throw failure(413,'ONLYOFFICE 响应超过大小限制。');
      chunks.push(value);
    }
    return Buffer.concat(chunks,size);
  }finally{await reader.cancel().catch(()=>{});}
}
