import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {createServer,type Server,type IncomingMessage,type ServerResponse} from 'node:http';
import {isIP} from 'node:net';
import type {MailAccountSummary,MailOAuthFlow,MailOAuthProvider,MailOAuthStatus} from '../../shared/mail.js';
import type {MailSecret,MailSecretVault,StoredMailAccount} from './types.js';
import {MailError} from './errors.js';
import type {GoogleDesktopRegistration} from './google-desktop.js';

export interface MailOAuthConfig {googleClientId?:string;googleClientSecret?:string;googleRedirectUri?:string;microsoftClientId?:string;microsoftClientSecret?:string;microsoftTenant?:string;microsoftRedirectUri?:string}
export interface MailOAuthOptions {vault:MailSecretVault;googleDesktop?:GoogleDesktopRegistration;config?:MailOAuthConfig;onConnected:(provider:MailOAuthProvider,address:string,secret:MailSecret,authorize:()=>void,expectedAddress?:string)=>Promise<MailAccountSummary>|MailAccountSummary}
type Registration={clientId:string;clientSecret?:string;authorize:string;token:string;identity:string;scope:string;hostname:string;redirect?:string};
type Flow={id:string;owner:string;expectedAddress?:string;authorize:()=>void;provider:MailOAuthProvider;registration:Registration;state:string;verifier:string;redirect:string;expires:number;used:boolean;committing?:boolean;result:MailOAuthStatus;controller:AbortController;server?:Server;timer:ReturnType<typeof setTimeout>};
const fail=(message='邮箱授权未完成，请重新连接邮箱。',status=401)=>new MailError(message,status);
export class MailGrantRejected extends MailError {
 constructor(readonly rejectedBy:'imap'|'refresh'='imap'){super('邮箱服务商已拒绝当前凭据，请重新授权此邮箱。',401);}
}
const validText=(v:unknown,max=16384):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u0020\u007f]/u.test(v);
const equal=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const scopes={google:'openid email https://mail.google.com/',microsoft:'openid email offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send'};
const callbackPath='/api/mail/oauth/callback';
function webRedirect(value:unknown):string|undefined{
 if(!validText(value,2048))return;
 try{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||!/^\/(?:computers\/[a-f0-9-]{36}\/)?api\/mail\/oauth\/callback$/.test(url.pathname)||isIP(url.hostname.replace(/^\[|\]$/g,''))||url.hostname==='localhost'||url.hostname.endsWith('.localhost'))return;return url.href;}catch{return;}
}

/** Host-side coordinator. Routes authorize callers and bind flows to their session.
 * Nothing opens a browser or requests authorization during construction or refresh. */
export class MailOAuth {
 private rejectedGrants=new Map<string,string>();
 private config:MailOAuthConfig;private flows=new Map<string,Flow>();private refreshes=new Map<string,Promise<MailSecret>>();private shutdown=new AbortController();
 constructor(private options:MailOAuthOptions){
  this.config={googleClientId:process.env.BUTLER_MAIL_GOOGLE_CLIENT_ID,googleClientSecret:process.env.BUTLER_MAIL_GOOGLE_CLIENT_SECRET,googleRedirectUri:process.env.BUTLER_MAIL_GOOGLE_REDIRECT_URI,microsoftClientId:process.env.BUTLER_MAIL_MICROSOFT_CLIENT_ID,microsoftClientSecret:process.env.BUTLER_MAIL_MICROSOFT_CLIENT_SECRET,microsoftTenant:process.env.BUTLER_MAIL_MICROSOFT_TENANT,microsoftRedirectUri:process.env.BUTLER_MAIL_MICROSOFT_REDIRECT_URI,...options.config};
 }
 capabilities(remote=false){const available=(provider:MailOAuthProvider)=>{const registration=this.registration(provider);return !!registration&&(!remote||!!registration.redirect);};return {google:available('google')||(!remote&&!!this.desktop()?.registered),microsoft:available('microsoft')};}
 // Never combine a web client, its redirect or its secret with an imported desktop client.
 private desktop(){
  const c=this.config;
  if(!c.googleClientId&&!c.googleClientSecret&&!c.googleRedirectUri)return this.options.googleDesktop;
 }
 canSetupGoogle(){const desktop=this.desktop();return !!desktop&&!desktop.registered;}
 async setupGoogle(guard:()=>void,signal:AbortSignal){
  const desktop=this.desktop();
  if(!desktop)throw fail('仅支持在开发版主机上配置 Google 登录。',403);
  await desktop.setup(guard,AbortSignal.any([signal,this.shutdown.signal]));
 }
 private async resolveRegistration(provider:MailOAuthProvider,local=true){
  const desktop=provider==='google'&&local?this.desktop():undefined;
  if(desktop?.registered)return this.registration(provider,await desktop.load());
  return this.registration(provider);
 }
 private registration(provider:MailOAuthProvider,config=this.config):Registration|undefined{
  if(provider==='google'&&validText(config.googleClientId,512))return {clientId:config.googleClientId,...(validText(config.googleClientSecret,4096)?{clientSecret:config.googleClientSecret}:{}),authorize:'https://accounts.google.com/o/oauth2/v2/auth',token:'https://oauth2.googleapis.com/token',identity:'https://openidconnect.googleapis.com/v1/userinfo',scope:scopes.google,hostname:'127.0.0.1',redirect:webRedirect(config.googleRedirectUri)};
  const tenant=this.config.microsoftTenant??'common';
  if(provider==='microsoft'&&validText(this.config.microsoftClientId,512)&&/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(tenant))return {clientId:this.config.microsoftClientId,...(validText(this.config.microsoftClientSecret,4096)?{clientSecret:this.config.microsoftClientSecret}:{}),authorize:`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,token:`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,identity:'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',scope:scopes.microsoft,hostname:'localhost',redirect:webRedirect(this.config.microsoftRedirectUri)};
 }
 async start(provider:MailOAuthProvider,owner='local',authorize:()=>void=()=>{},expectedAddress?:string):Promise<MailOAuthFlow>{
  authorize();
  if(this.shutdown.signal.aborted)throw fail('邮箱授权服务已关闭。',503);
  const registration=await this.resolveRegistration(provider,owner==='local');if(!registration)throw fail('此邮箱的 OAuth 客户端尚未登记，请先配置云舱自己的客户端。',503);
  if(owner!=='local'&&!registration.redirect)throw fail('远程邮箱登录尚未配置有效的 HTTPS 回调。',503);
  if(!await this.options.vault.available().catch(()=>false))throw fail('主机邮件凭据库尚不可用。',503);
  if([...this.flows.values()].filter(f=>f.result.status==='pending').length>=3)throw fail('请先完成或等待当前邮箱授权结束。',409);
  for(const [id,f] of this.flows)if(f.result.status!=='pending'&&(f.expires<Date.now()||this.flows.size>=32))this.flows.delete(id);
  const id=randomUUID(),state=randomBytes(32).toString('base64url'),verifier=randomBytes(32).toString('base64url');
  const server=registration.redirect?undefined:createServer((req,res)=>this.callback(flow,req,res));
  if(server){server.requestTimeout=10000;server.headersTimeout=10000;server.keepAliveTimeout=1000;}
  const flow:Flow={id,owner,expectedAddress,authorize,provider,registration,state,verifier,redirect:registration.redirect??'',expires:Date.now()+300000,used:false,result:{status:'pending'},controller:new AbortController(),server,timer:setTimeout(()=>this.failed(flow,'邮箱授权已超时，请重新开始。'),300000)};
  flow.timer.unref();this.flows.set(id,flow);
  try{
   if(server)await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
   if(this.shutdown.signal.aborted||flow.controller.signal.aborted)throw fail();
   authorize();
   if(server)flow.redirect=`http://${registration.hostname}:${(server.address() as {port:number}).port}/oauth/callback`;
   const url=new URL(registration.authorize);url.search=new URLSearchParams({client_id:registration.clientId,response_type:'code',redirect_uri:flow.redirect,scope:registration.scope,state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',...(provider==='google'?{access_type:'offline',prompt:'consent'}:{response_mode:'query',prompt:'select_account'})}).toString();
   return {flowId:id,authorizationUrl:url.href,expiresAt:new Date(flow.expires).toISOString()};
  }catch{this.failed(flow);throw fail('无法准备本机邮箱授权回调，请稍后重试。',503);}
 }
 status(flowId:string,owner='local'):MailOAuthStatus{const flow=this.flows.get(flowId);if(!flow||!equal(flow.owner,owner))throw fail('邮箱授权记录不存在或已过期。',404);return structuredClone(flow.result);}
 private stop(flow:Flow){clearTimeout(flow.timer);flow.state='';flow.verifier='';flow.server?.close();flow.server?.closeAllConnections();}
 private failed(flow:Flow,message='邮箱授权未完成，请在主机重新连接邮箱。'){
  if(flow.result.status!=='pending')return;flow.result={status:'failed',error:message};flow.controller.abort();this.stop(flow);
 }
 handleRemoteCallback(req:IncomingMessage,res:ServerResponse):boolean{
  if(req.url?.split('?')[0]!==callbackPath)return false;
  let state:string[]=[];try{state=new URL(req.url,'https://callback.invalid').searchParams.getAll('state');}catch{}
  const flow=state.length===1&&validText(state[0],128)?[...this.flows.values()].find(f=>!!f.registration.redirect&&!!f.state&&equal(f.state,state[0])):undefined;
  if(!flow){this.callbackHeaders(res);res.writeHead(400);res.end('授权回调无效或已过期。');return true;}
  this.callback(flow,req,res,true);return true;
 }
 private callbackHeaders(res:ServerResponse){
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");res.setHeader('Content-Type','text/plain; charset=utf-8');
 }
 private callback(flow:Flow,req:IncomingMessage,res:ServerResponse,remote=false){
  this.callbackHeaders(res);
  const reply=(status:number,text:string)=>{res.writeHead(status);res.end(text);};
  let uri:URL;try{if(!req.url?.startsWith('/')||req.url.startsWith('//'))throw fail();uri=new URL(req.url,flow.redirect||'http://127.0.0.1');}catch{return reply(400,'授权回调无效。');}
  if(req.method!=='GET'||req.headers.host!==new URL(flow.redirect||'http://127.0.0.1').host||uri.pathname!==(remote?callbackPath:'/oauth/callback')||!remote&&!['127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??''))return reply(400,'授权回调无效。');
  if(flow.used||flow.result.status!=='pending')return reply(409,'此授权已处理。');
  if(flow.expires<=Date.now()){this.failed(flow,'邮箱授权已超时，请重新开始。');return reply(400,'授权回调已过期。');}
  try{flow.authorize();}catch{this.failed(flow,'登录授权已失效，请返回云舱重新连接。');return reply(403,'登录授权已失效，请返回云舱。');}
  const state=uri.searchParams.getAll('state');if(state.length!==1||!equal(state[0],flow.state))return reply(400,'授权回调无效。');
  flow.used=true;
  if(uri.searchParams.has('error')){res.once('finish',()=>this.failed(flow,'邮箱授权已取消，请按需重新开始。'));reply(200,'授权未完成，请返回云舱。');return;}
  const code=uri.searchParams.getAll('code');
  if(code.length!==1||!validText(code[0],8192)){res.once('finish',()=>this.failed(flow));reply(400,'授权回调无效。');return;}
  // Close the listener after acknowledging the callback, without logging its URL.
  res.once('finish',()=>{flow.server?.close();});
  reply(200,'正在完成邮箱连接，请返回云舱查看结果。');
  void this.complete(flow,code[0]);
 }
 private async json(url:string,init:RequestInit,signal?:AbortSignal,refresh=false):Promise<Record<string,unknown>>{
  const signals=[this.shutdown.signal,AbortSignal.timeout(15000),...(signal?[signal]:[])];
  const response=await fetch(url,{...init,redirect:'error',signal:AbortSignal.any(signals)});
  // Only a structured rejection by the refresh endpoint indicates a lost grant.
  const checkGrant=refresh&&(response.status===400||response.status===401);
  if(!response.body||(!response.ok&&!checkGrant)){await response.body?.cancel();throw fail();}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
  try{while(true){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>65536)throw fail();chunks.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
  const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw fail();
  if(checkGrant&&'error' in parsed&&parsed.error==='invalid_grant')throw new MailGrantRejected('refresh');
  if(!response.ok)throw fail();
  return parsed as Record<string,unknown>;
 }
 private async token(reg:Registration,body:Record<string,string>,signal?:AbortSignal){
  return this.json(reg.token,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:reg.clientId,...(reg.clientSecret?{client_secret:reg.clientSecret}:{}),...body}).toString()},signal,body.grant_type==='refresh_token');
 }
 private secret(provider:MailOAuthProvider,result:Record<string,unknown>,scope:string,refresh?:string):MailSecret{
  const accessToken=result.access_token,refreshToken=result.refresh_token??refresh,seconds=result.expires_in;
  if(!validText(accessToken)||!validText(refreshToken)||typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<=0||seconds>604800||typeof result.token_type!=='string'||result.token_type.toLowerCase()!=='bearer')throw fail();
  if(result.scope!==undefined&&(typeof result.scope!=='string'||result.scope.length>4096))throw fail();
  const granted=typeof result.scope==='string'?result.scope:scope;
  const names=new Set(granted.split(/\s+/).map(s=>s.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//,'')));
  const required=provider==='google'?['https://mail.google.com/']:['user.read','mail.readwrite','mail.send'];
  if(required.some(s=>!names.has(s)))throw fail();
  return {oauth:{provider,accessToken,refreshToken,expiresAt:Date.now()+seconds*1000,scope:granted}};
 }
 private async complete(flow:Flow,code:string){
  try{
   const tokens=await this.token(flow.registration,{grant_type:'authorization_code',code,redirect_uri:flow.redirect,code_verifier:flow.verifier},flow.controller.signal);
   if(flow.controller.signal.aborted||this.shutdown.signal.aborted)return;
   const secret=this.secret(flow.provider,tokens,flow.registration.scope);
   const identity=await this.json(flow.registration.identity,{headers:{Authorization:`Bearer ${secret.oauth!.accessToken}`}},flow.controller.signal);
   if(flow.controller.signal.aborted||this.shutdown.signal.aborted)return;
   const address=flow.provider==='google'?identity.email:identity.mail||identity.userPrincipalName;
   if(typeof address!=='string'||address.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(address)||flow.provider==='google'&&identity.email_verified!==true)throw fail();
   if(flow.expectedAddress!==undefined&&address.toLowerCase()!==flow.expectedAddress.toLowerCase()){
    this.failed(flow,'所选账号与待授权邮箱不一致，请重新选择原账号。');return;
   }
   flow.authorize();
   // The account service owns this accepted commit. It cannot be rolled back by
   // aborting an HTTP exchange; let it report its actual outcome on shutdown.
   flow.committing=true;this.stop(flow);
   const account=await this.options.onConnected(flow.provider,address,secret,flow.authorize,flow.expectedAddress);
   if(flow.result.status==='pending'){flow.result={status:'connected',account};this.stop(flow);}
  }catch{this.failed(flow);}
 }
 async credentials(account:StoredMailAccount):Promise<MailSecret>{
  if(this.shutdown.signal.aborted)throw fail('邮箱授权服务已关闭。',503);
  const id=account.credentialId,previous=this.refreshes.get(id);
  const operation=(previous??Promise.resolve()).catch(()=>{}).then(()=>this.refresh(account));this.refreshes.set(id,operation);
  try{return await operation;}
  catch(error){
   if(error instanceof MailGrantRejected)throw error;
   throw fail('主机暂时无法获取邮件凭据，请稍后重试。',503);
  }finally{if(this.refreshes.get(id)===operation)this.refreshes.delete(id);}
 }
 private async refresh(account:StoredMailAccount):Promise<MailSecret>{
  if(this.shutdown.signal.aborted)throw fail();
  const current=await this.options.vault.get(account.credentialId),oauth=current.oauth;
  if(!oauth){if(account.authMethod!=='password'||!current.password)throw fail();return current;}
  if(account.authMethod!=='oauth2'||oauth.provider!==(account.provider==='gmail'?'google':account.provider==='outlook'?'microsoft':null))throw fail();
  if(oauth.expiresAt>Date.now()+60000){this.rejectedGrants.delete(account.credentialId);return current;}
  const registration=await this.resolveRegistration(oauth.provider);if(!registration)throw fail();
  // The observer can recheck the vault without sending a rejected token again.
  const grant=createHash('sha256').update(JSON.stringify([registration.clientId,oauth.refreshToken])).digest('hex');
  if(this.rejectedGrants.get(account.credentialId)===grant)throw new MailGrantRejected('refresh');
  const response=await this.token(registration,{grant_type:'refresh_token',refresh_token:oauth.refreshToken,...(oauth.provider==='microsoft'?{scope:registration.scope}:{})}).catch(error=>{
   if(error instanceof MailGrantRejected)this.rejectedGrants.set(account.credentialId,grant);
   throw error;
  });
  this.rejectedGrants.delete(account.credentialId);
  const refreshed=this.secret(oauth.provider,response,oauth.scope,oauth.refreshToken);
  if(this.shutdown.signal.aborted)throw fail();
  const latest=await this.options.vault.get(account.credentialId);
  if(JSON.stringify(latest)!==JSON.stringify(current))throw fail();
  await this.options.vault.replace(account.credentialId,refreshed);
  // A removal racing the write cannot return credentials for a deleted account.
  const saved=await this.options.vault.get(account.credentialId);if(JSON.stringify(saved)!==JSON.stringify(refreshed))throw fail();return saved;
 }
 close(){if(this.shutdown.signal.aborted)return;this.shutdown.abort();for(const flow of this.flows.values())if(!flow.committing)this.failed(flow,'邮箱授权已取消。');}
}
