import {privatePath} from '../../shared/private-files.mjs';
import express from 'express';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {chmodSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {GptPlanService,planError} from './gpt-plan.js';
import {planMcpRoute} from './gpt-plan-mcp.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const callback=z.string().max(2048).url().refine(s=>{const u=new URL(s);return u.protocol==='https:'&&['chatgpt.com','chat.openai.com'].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&!u.hash;});
interface Client {client_id:string;client_name:string;redirect_uris:string[];createdAt:number;method:'none'|'client_secret_post'|'client_secret_basic';secretHash?:string}
interface Pending {id:string;clientId:string;redirectUri:string;challenge:string;state:string;expiresAt:number;approved:boolean}
/** Independent OAuth scope. It grants no phone pairing, arbitrary filesystem or existing-task access. */
export class GptPlanAuth {
 private db:DatabaseSync;
 readonly base:string;
 constructor(dataDir:string,base:string,readonly localUrl:string,private plans:GptPlanService){
  const u=new URL(base);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw planError('PLAN_PUBLIC_URL_INVALID');this.base=base.replace(/\/$/,'');
  const file=join(dataDir,'gpt-plan-auth.sqlite');try{const s=lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(file,s))throw planError('PLAN_UNSAFE_STORAGE');}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  this.db=new DatabaseSync(file);chmodSync(file,0o600);this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS codes(hash TEXT PRIMARY KEY,body TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY,body TEXT NOT NULL);`);
 }
 metadata(){return {issuer:this.base,authorization_endpoint:this.base+'/authorize',token_endpoint:this.base+'/token',registration_endpoint:this.base+'/register',response_types_supported:['code'],grant_types_supported:['authorization_code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none','client_secret_post','client_secret_basic'],scopes_supported:['plans:run']};}
 register(raw:unknown){const input=z.object({client_name:z.string().max(100).optional(),redirect_uris:z.array(callback).min(1).max(3),token_endpoint_auth_method:z.enum(['none','client_secret_post','client_secret_basic']).optional(),grant_types:z.array(z.enum(['authorization_code','refresh_token'])).optional(),response_types:z.array(z.literal('code')).optional()}).passthrough().parse(raw);
  if(Number(this.db.prepare('SELECT count(*) n FROM clients').get()!.n)>=100)throw planError('PLAN_CLIENT_LIMIT',429);
  const method=input.token_endpoint_auth_method??'none',secret=method==='none'?null:randomBytes(32).toString('base64url');
  const c:Client={client_id:randomUUID(),client_name:input.client_name??'ChatGPT',redirect_uris:input.redirect_uris,createdAt:Date.now(),method,...(secret?{secretHash:hash(secret)}:{})};this.db.prepare('INSERT INTO clients VALUES(?,?)').run(c.client_id,JSON.stringify(c));return {client_id:c.client_id,client_name:c.client_name,redirect_uris:c.redirect_uris,...(secret?{client_secret:secret,client_secret_expires_at:0}:{}),token_endpoint_auth_method:method,grant_types:['authorization_code'],response_types:['code']};
 }
 begin(raw:unknown){const p=z.object({client_id:z.string().uuid(),redirect_uri:callback,response_type:z.literal('code'),code_challenge:z.string().regex(/^[A-Za-z0-9_-]{43}$/),code_challenge_method:z.literal('S256'),state:z.string().min(1).max(2048),scope:z.literal('plans:run').optional(),resource:z.string().optional(),ui_locales:z.string().max(100).regex(/^[A-Za-z0-9 -]+$/).optional()}).strict().parse(raw);
  if(p.resource&&p.resource!==this.base+'/mcp')throw planError('PLAN_INVALID_RESOURCE',400);
  const row=this.db.prepare('SELECT body FROM clients WHERE id=?').get(p.client_id);const c=row?JSON.parse(String(row.body)) as Client:null;if(!c?.redirect_uris.includes(p.redirect_uri))throw planError('PLAN_INVALID_CLIENT',400);
  this.db.prepare('DELETE FROM pending WHERE json_extract(body,\'$.expiresAt\') < ?').run(Date.now());if(Number(this.db.prepare('SELECT count(*) n FROM pending').get()!.n)>=32)throw planError('PLAN_CONNECTION_LIMIT',429);
  const pending:Pending={id:randomUUID(),clientId:p.client_id,redirectUri:p.redirect_uri,challenge:p.code_challenge,state:p.state,expiresAt:Date.now()+10*60000,approved:false};this.db.prepare('INSERT INTO pending VALUES(?,?)').run(pending.id,JSON.stringify(pending));return pending.id;
 }
 pending(){return this.db.prepare('SELECT body FROM pending').all().map(v=>JSON.parse(String(v.body)) as Pending).filter(p=>p.expiresAt>Date.now()&&!p.approved).map(p=>({id:p.id,clientName:'ChatGPT',redirectOrigin:new URL(p.redirectUri).origin,expiresAt:p.expiresAt}));}
 approve(id:string){const row=this.db.prepare('SELECT body FROM pending WHERE id=?').get(z.string().uuid().parse(id)),p=row?JSON.parse(String(row.body)) as Pending:null;if(!p||p.approved||p.expiresAt<=Date.now())throw planError('PLAN_CONNECTION_EXPIRED');const owner=this.plans.owner(),token=randomBytes(32).toString('base64url');p.approved=true;
  this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('UPDATE pending SET body=? WHERE id=?').run(JSON.stringify(p),p.id);this.db.prepare('INSERT INTO codes VALUES(?,?)').run(hash(token),JSON.stringify({...p,owner,expiresAt:Date.now()+60000}));this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}
  const redirect=new URL(p.redirectUri);redirect.searchParams.set('code',token);redirect.searchParams.set('state',p.state);return {redirectUrl:redirect.href};
 }
 exchange(raw:unknown,authorization?:string){let basic=false;if(authorization){if(!/^Basic [A-Za-z0-9+/=]+$/.test(authorization)||authorization.length>1000)throw planError('PLAN_INVALID_CLIENT',401);const pair=Buffer.from(authorization.slice(6),'base64').toString('utf8').split(':');if(pair.length!==2||!raw||typeof raw!=='object'||'client_secret' in raw||'client_id' in raw&&(raw as any).client_id!==pair[0])throw planError('PLAN_INVALID_CLIENT',401);raw={...raw,client_id:pair[0],client_secret:pair[1]};basic=true;}
  const p=z.object({grant_type:z.literal('authorization_code'),code:z.string().regex(/^[A-Za-z0-9_-]{43}$/),client_id:z.string().uuid(),client_secret:z.string().max(200).optional(),redirect_uri:callback,code_verifier:z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),resource:z.string().optional()}).strict().parse(raw);
  const clientRow=this.db.prepare('SELECT body FROM clients WHERE id=?').get(p.client_id),client:Client|null=clientRow?JSON.parse(String(clientRow.body)):null;
  if(!client||client.method==='none'&&(p.client_secret||basic)||client.method!=='none'&&(!p.client_secret||basic!==(client.method==='client_secret_basic')||!timingSafeEqual(Buffer.from(hash(p.client_secret)),Buffer.from(client.secretHash??'0'.repeat(64)))))throw planError('PLAN_INVALID_CLIENT',401);
  const key=hash(p.code),row=this.db.prepare('SELECT body FROM codes WHERE hash=?').get(key),c=row?JSON.parse(String(row.body)) as Pending&{owner:string}:null;
  const actual=createHash('sha256').update(p.code_verifier).digest('base64url');if(!c||c.expiresAt<=Date.now()||c.clientId!==p.client_id||c.redirectUri!==p.redirect_uri||!timingSafeEqual(Buffer.from(actual),Buffer.from(c.challenge))||p.resource&&p.resource!==this.base+'/mcp')throw planError('PLAN_INVALID_GRANT',400);
  this.plans.authorizeOwner(c.owner);const token=randomBytes(32).toString('base64url'),expiresAt=Math.min(Date.now()+30*86400000,this.plans.capabilities().expiresAt!);
  this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('DELETE FROM codes WHERE hash=?').run(key);this.db.prepare('INSERT INTO tokens VALUES(?,?)').run(hash(token),JSON.stringify({owner:c.owner,clientId:c.clientId,expiresAt,resource:this.base+'/mcp'}));this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}
  return {access_token:token,token_type:'Bearer',expires_in:Math.floor((expiresAt-Date.now())/1000),scope:'plans:run'};
 }
 authorize(token:string){const r=this.db.prepare('SELECT body FROM tokens WHERE hash=?').get(hash(token));const t=r?JSON.parse(String(r.body)):null;if(!t||t.expiresAt<=Date.now()||t.resource!==this.base+'/mcp')throw planError('PLAN_ACCESS_DENIED',401);return this.plans.authorizeOwner(t.owner);}
 close(){this.db.close();}
}
export function planRemoteRoutes(auth?:GptPlanAuth,plans?:GptPlanService){const r=express.Router();r.use((_q,res,next)=>{res.setHeader('Cache-Control','no-store');if(!auth||!plans)return res.status(503).json({code:'PLAN_REMOTE_DISABLED'});next();});
 r.get('/resource',(_q,res)=>res.json({resource:auth!.base+'/mcp',authorization_servers:[auth!.base],scopes_supported:['plans:run'],bearer_methods_supported:['header']}));
 r.get('/.well-known/oauth-authorization-server',(_q,res)=>res.json(auth!.metadata()));
 r.get('/.well-known/openid-configuration',(_q,res)=>res.json(auth!.metadata()));
 r.post('/register',express.json({limit:'8kb',inflate:false}),(q,res)=>res.status(201).json(auth!.register(q.body)));
 r.get('/authorize',(q,res)=>{const id=auth!.begin(q.query);const target=new URL(auth!.localUrl);target.searchParams.set('app','butler');target.searchParams.set('planConnect',id);res.redirect(303,target.href);});
 r.post('/token',express.urlencoded({extended:false,limit:'8kb',inflate:false}),(q,res)=>res.json(auth!.exchange(q.body,q.header('authorization'))));
 r.use('/mcp',planMcpRoute(plans,{authorize:q=>auth!.authorize(q.headers.authorization?.replace(/^Bearer /,'')??''),challenge:`Bearer resource_metadata="${auth?.base}/resource", scope="plans:run"`}));
 r.use((_q,res)=>res.sendStatus(404));r.use(((e,_q,res,_n)=>res.status(e instanceof z.ZodError?400:[400,401,403,409,429].includes(e?.status)?e.status:500).json({error:e?.code==='PLAN_INVALID_GRANT'?'invalid_grant':'invalid_request'})) as express.ErrorRequestHandler);return r;
}
