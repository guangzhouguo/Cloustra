import {privatePath} from '../../shared/private-files.mjs';
import express from 'express';
import {createServer,type Server} from 'node:http';
import {readFileSync,writeFileSync,lstatSync,renameSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {GptPlanAuth,planRemoteRoutes} from './gpt-plan-auth.js';
import {GptPlanService,planError} from './gpt-plan.js';
import {GptIntakeService,intakeBrowserRoutes} from './gpt-intake.js';
/** Checks only the explicitly configured MCP origin, without cookies, tokens or redirects. */
export async function checkMcpConnection(base:string|null,request:typeof fetch=fetch){
 const checkedAt=Date.now();
 if(!base)return {state:'unconfigured' as const,checkedAt};
 try{
  const origin=new URL(base).origin;
  const response=await request(origin+'/.well-known/oauth-authorization-server',{redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))throw Error('metadata');
  const metadata=await response.json();
  if(metadata.issuer!==origin||metadata.authorization_endpoint!==origin+'/authorize'||metadata.token_endpoint!==origin+'/token')throw Error('origin');
  const mcp=await request(origin+'/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:'connection-check',method:'initialize',params:{}}),redirect:'error',signal:AbortSignal.timeout(5000)});
  if(mcp.status!==401)throw Error('authentication');
  return {state:'reachable' as const,checkedAt};
 }catch{return {state:'unreachable' as const,checkedAt};}
}
/** A separate loopback listener for an explicitly configured HTTPS tunnel.
 * Never publishes the host's API, cookies, pairing endpoints or user interface. */
export class GptPlanBridge {
 readonly intake:GptIntakeService;
 auth?:GptPlanAuth;private handler?:express.Router;private server:Server;port:number|null=null;private file:string;
 constructor(private dataDir:string,private localUrl:string,private plans:GptPlanService){
  this.file=join(dataDir,'gpt-plan-remote.json');const app=express();app.disable('x-powered-by');
  this.intake=new GptIntakeService(dataDir,plans);app.use('/browser-intake',intakeBrowserRoutes(this.intake));
  app.use((req,res,next)=>{res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
   if(!this.handler||!this.auth)return res.status(503).json({error:'Connection not configured'});
   if(req.headers.origin&&req.headers.origin!==new URL(this.auth.base).origin)return res.sendStatus(403);
   if(req.method==='OPTIONS')return res.sendStatus(405);next();});
  app.get('/.well-known/oauth-protected-resource',(_q,res)=>res.json({resource:this.auth!.base+'/mcp',authorization_servers:[this.auth!.base],scopes_supported:['plans:run']}));
  app.use((req,res,next)=>this.handler!(req,res,next));this.server=createServer(app);this.server.requestTimeout=30000;this.server.headersTimeout=10000;
 }
 async listen(){let config:{url:string;port:number}|null=null;try{const s=lstatSync(this.file);if(!s.isFile()||s.isSymbolicLink()||!privatePath(this.file,s))throw planError('PLAN_UNSAFE_STORAGE');config=z.object({url:z.string().url(),port:z.number().int().min(1024).max(65535)}).strict().parse(JSON.parse(readFileSync(this.file,'utf8')));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  await new Promise<void>(resolve=>{const error=()=>{this.port=null;resolve();};this.server.once('error',error);this.server.listen(config?.port??0,'127.0.0.1',()=>{this.server.removeListener('error',error);this.port=(this.server.address() as {port:number}).port;resolve();});});
  if(config&&this.port)this.configure({url:config.url});
 }
 configure(raw:unknown){const {url}=z.object({url:z.string().url().max(300)}).strict().parse(raw),u=new URL(url);if(!this.port||u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw planError('PLAN_REMOTE_URL_INVALID',400);
  this.auth?.close();this.auth=new GptPlanAuth(this.dataDir,u.origin,this.localUrl,this.plans);this.handler=planRemoteRoutes(this.auth,this.plans);
  const temp=this.file+'.'+randomUUID();writeFileSync(temp,JSON.stringify({url:u.origin,port:this.port}),{mode:0o600,flag:'wx'});renameSync(temp,this.file);return {url:this.auth.base+'/mcp',port:this.port};
 }
 async close(){await new Promise<void>(r=>this.server.close(()=>r()));this.auth?.close();this.intake.close();}
}
