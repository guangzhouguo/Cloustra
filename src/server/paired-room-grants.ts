import type {IncomingMessage,ServerResponse} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {isPublicRequest,PublicAccessError,pairedRoomGrantSchema,pairedRoomRevokeSchema,type PublicAccess} from './public-access.js';

export {pairedRoomGrantSchema,pairedRoomIdentitySchema,pairedRoomRevokeSchema} from './public-access.js';
const same=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const paths=new Set(['/api/paired-room-grants','/api/paired-room-grants/revoke','/api/paired-room-grants/capabilities']);
const empty=z.object({}).strict();

/** Internal target-connector RPC, not a public pairing or account-login route.
 * Capability advertisement and grant issuance stay disabled until the caller
 * supplies its installed receiver policy. Cloud ownership/pairing validation is
 * separate and must precede invoking this target-authenticated endpoint. */
export async function handlePairedRoomGrant(req:IncomingMessage,res:ServerResponse,options:{
 publicAccess?:PublicAccess;
 connector:()=>{origin:string;secret:string;basePath?:string}|null;
 receiverPolicyReady?:()=>boolean;
}):Promise<boolean>{
 const path=(req.url??'').split('?')[0];if(!paths.has(path))return false;
 const reply=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
 try{
  const access=options.publicAccess;
  const authorized=()=>{
   const config=options.connector();
   if(!isPublicRequest(req)||!access||!config||options.receiverPolicyReady?.()!==true||req.method!=='POST'||
    access.origin!==config.origin||access.basePath!==config.basePath||!/^\/computers\/[a-f0-9-]{36}$/.test(config.basePath??'')||
    req.headers.origin!==config.origin||req.headers.host!==new URL(config.origin).host||!config.secret||
    !same(req.headers.authorization??'','Bearer '+config.secret))return null;
   return config;
  };
  const config=authorized();if(!config)return reply(403,{error:'协作房间连接器未授权。'}),true;
  if(req.headers['content-type']?.split(';',1)[0].trim().toLowerCase()!=='application/json'||req.headers['content-encoding'])return reply(415,{error:'请求格式不正确。'}),true;
  let size=0;const chunks:Buffer[]=[];
  for await(const chunk of req.iterator({destroyOnReturn:false})){size+=chunk.length;if(size>2048){reply(413,{error:'内容过大。'});req.resume();return true;}chunks.push(chunk);}
  const current=authorized();
  if(!current||current.origin!==config.origin||current.basePath!==config.basePath||!same(current.secret,config.secret))return reply(403,{error:'协作房间连接器已变化。'}),true;
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(path.endsWith('/capabilities')){empty.parse(body);reply(200,{scope:'collaboration-rooms',version:1});}
  else{
   const identity=(path.endsWith('/revoke')?pairedRoomRevokeSchema:pairedRoomGrantSchema).parse(body);
   if(current.basePath!==`/computers/${identity.targetHostId}`)return reply(403,{error:'协作授权目标与本机不符。'}),true;
   if(path.endsWith('/revoke')){const {token,...scope}=pairedRoomRevokeSchema.parse(identity);access!.revokePairedRoomGrant(scope,token);reply(200,{revoked:true});}
   else reply(200,access!.pairedRoomGrant(pairedRoomGrantSchema.parse(identity)));
  }
 }catch(error){reply(error instanceof PublicAccessError?error.status:400,{error:'协作房间授权未完成。'});}
 return true;
}
