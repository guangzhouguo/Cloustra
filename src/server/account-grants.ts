import type {IncomingMessage,ServerResponse} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {isPublicRequest,type PublicAccess} from './public-access.js';
const same=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
export async function handleAccountGrant(req:IncomingMessage,res:ServerResponse,options:{publicAccess?:PublicAccess;connector:()=>{origin:string;secret:string;basePath?:string}|null}):Promise<boolean>{
 const path=(req.url??'').split('?')[0];if(path!=='/api/account-grants'&&path!=='/api/account-grants/revoke')return false;
 const reply=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
 try{
  const access=options.publicAccess,config=options.connector();
  if(!isPublicRequest(req)||!access||!config||access.origin!==config.origin||access.basePath!==(config.basePath??'')||req.method!=='POST'||req.headers.origin!==config.origin||req.headers.host!==new URL(config.origin).host||!same(req.headers.authorization??'','Bearer '+config.secret))return reply(403,{error:'主机连接器未授权。'}),true;
  if(!req.headers['content-type']?.startsWith('application/json')||req.headers['content-encoding'])return reply(415,{error:'请求格式不正确。'}),true;
  let size=0;const chunks:Buffer[]=[];for await(const chunk of req){size+=chunk.length;if(size>2048){reply(413,{error:'内容过大。'});return true;}chunks.push(chunk);}
  const body=JSON.parse(Buffer.concat(chunks).toString());
  if(path.endsWith('/revoke')){access.revokeAccountGrant(z.object({accountId:z.string().uuid(),sessionId:z.string().uuid()}).strict().parse(body));reply(200,{revoked:true});}
  else reply(200,access.accountGrant(body));
 }catch{reply(400,{error:'帐号主机授权未完成。'});}return true;
}
