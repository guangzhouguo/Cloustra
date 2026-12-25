import {createHash,createPublicKey,verify} from 'node:crypto';
import {unzipSync} from 'fflate';
export const CRX_LIMIT=40*1024*1024;
export function validateDownloadURL(value){
 const u=new URL(value);
 if(u.protocol!=='https:'||u.username||u.password||u.port||!(['clients2.google.com','clients2.googleusercontent.com'].includes(u.hostname)||u.hostname.endsWith('.gvt1.com')||u.hostname.endsWith('.googleusercontent.com')))throw Error('商店返回了不受支持的下载地址。');
 return u.href;
}
const bad=()=>Error('扩展安装包损坏或签名不匹配。');
function fields(bytes){
 let offset=0;const values=[];
 const varint=()=>{let n=0,m=1;for(let i=0;i<5;i++){if(offset>=bytes.length)throw bad();const b=bytes[offset++];n+=(b&127)*m;if(!(b&128))return n;m*=128;}throw bad();};
 while(offset<bytes.length){const key=varint(),wire=key&7;if(!key)throw bad();if(wire===0){varint();continue;}if(wire!==2)throw bad();const length=varint();if(offset+length>bytes.length)throw bad();values.push([key>>>3,bytes.subarray(offset,offset+length)]);offset+=length;}
 return values;
}
const one=(values,id)=>{const found=values.filter(([key])=>key===id);if(found.length!==1)throw bad();return found[0][1];};
export function verifyCRX(bytes,id){
 if(!Buffer.isBuffer(bytes)||bytes.length>CRX_LIMIT||bytes.length<12||bytes.toString('ascii',0,4)!=='Cr24'||bytes.readUInt32LE(4)!==3)throw bad();
 const size=bytes.readUInt32LE(8);if(size>1024*1024||12+size>=bytes.length)throw bad();
 const header=fields(bytes.subarray(12,12+size)),signed=one(header,10000),rawId=one(fields(signed),1);
 const actual=[...rawId].map(n=>String.fromCharCode(97+(n>>4),97+(n&15))).join('');if(rawId.length!==16||actual!==id)throw bad();
 const archive=bytes.subarray(12+size),length=Buffer.alloc(4);length.writeUInt32LE(signed.length);
 const data=Buffer.concat([Buffer.from('CRX3 SignedData\0'),length,signed,archive]);
 for(const [kind,proof]of header){if(kind!==2&&kind!==3)continue;try{
  const entries=fields(proof),key=one(entries,1),signature=one(entries,2);
  if(!createHash('sha256').update(key).digest().subarray(0,16).equals(rawId))continue;
  // Chromium's CRX3 RSA proofs use PKCS#1 v1.5; EC proofs use DER ECDSA.
  if(verify('sha256',data,createPublicKey({key,format:'der',type:'spki'}),signature))return {archive,key:key.toString('base64')};
 }catch{}}
 throw bad();
}
export function unpackExtension(archive){
 let size=0,count=0;
 const files=unzipSync(archive,{filter:file=>{
  if(++count>5000||file.originalSize>24*1024*1024||(size+=file.originalSize)>100*1024*1024)throw Error('扩展解压后超过大小限制。');
  if(!file.name||file.name.length>512||file.name.startsWith('/')||file.name.includes('\\')||file.name.includes('\0')||file.name.split('/').some(p=>p==='..'||p==='.'||p.includes(':')))throw Error('扩展包包含不安全的文件路径。');
  return !file.name.endsWith('/');
 }});
 const raw=files['manifest.json'];if(!raw||raw.length>1024*1024)throw Error('扩展缺少有效的 manifest.json。');
 let manifest;try{manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{throw Error('扩展清单无法读取。');}
 if(manifest.manifest_version!==3||manifest.app||manifest.theme)throw Error('当前仅支持 Manifest V3 浏览器扩展，不支持应用、主题或旧版扩展。');
 if(typeof manifest.name!=='string'||manifest.name.length>256||typeof manifest.version!=='string'||!/^\d+(\.\d+){0,3}$/.test(manifest.version))throw Error('扩展名称或版本无效。');
 if(manifest.default_locale&&/^[A-Za-z0-9_@-]+$/.test(manifest.default_locale)){
  const text=files[`_locales/${manifest.default_locale}/messages.json`];if(text&&text.length<1024*1024)try{const messages=JSON.parse(new TextDecoder().decode(text));manifest.name=manifest.name.replace(/__MSG_(\w+)__/g,(whole,key)=>typeof messages[key]?.message==='string'?messages[key].message:whole).slice(0,256);}catch{}
 }
 return {files,manifest};
}
export function extensionSummary(id,manifest){
 const strings=value=>Array.isArray(value)?value.filter(s=>typeof s==='string').slice(0,256):[];
 const permissions=[...new Set([...strings(manifest.permissions),...strings(manifest.host_permissions),...(Array.isArray(manifest.content_scripts)?manifest.content_scripts.flatMap(script=>strings(script.matches)):[])])];
 const optionalPermissions=[...new Set([...strings(manifest.optional_permissions),...strings(manifest.optional_host_permissions)])];
 const supported=new Set(['storage','tabs','webNavigation','webRequest','activeTab']);
 const uncertain=[...permissions,...optionalPermissions].filter(p=>!p.includes('://')&&p!=='<all_urls>'&&!supported.has(p));
 return {id,name:manifest.name,version:manifest.version,permissions,optionalPermissions,warnings:uncertain.length?['以下权限或 API 可能不兼容：'+uncertain.join('、')]:[],popup:typeof manifest.action?.default_popup==='string',options:!!(manifest.options_ui?.page||manifest.options_page)};
}
export async function downloadCRX(id,{fetcher=fetch,version=process.versions.chrome??'156.0.0.0'}={}){
 const url=new URL('https://clients2.google.com/service/update2/crx');url.search=new URLSearchParams({response:'redirect',prodversion:version,acceptformat:'crx3',x:`id=${id}&uc`}).toString();
 let target=url.href;const signal=AbortSignal.timeout(60000);
 for(let redirects=0;redirects<6;redirects++){
  validateDownloadURL(target);
  const response=await fetcher(target,{redirect:'manual',signal});
  if([301,302,303,307,308].includes(response.status)){const location=response.headers.get('location');await response.body?.cancel();if(!location)throw bad();target=new URL(location,target).href;continue;}
  if(!response.ok||!response.body)throw Error(`无法从 Chrome 商店下载扩展（${response.status}）。请确认扩展公开可用及网络连接正常。`);
  if(Number(response.headers.get('content-length'))>CRX_LIMIT){await response.body.cancel();throw Error('扩展安装包超过 40 MiB。');}
  const chunks=[];let total=0;try{for await(const chunk of response.body){if((total+=chunk.length)>CRX_LIMIT)throw Error('扩展安装包超过 40 MiB。');chunks.push(Buffer.from(chunk));}}catch(error){throw error;}
  return Buffer.concat(chunks,total);
 }
 throw Error('商店下载重定向过多。');
}
