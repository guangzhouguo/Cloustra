import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID,createHash} from 'node:crypto';
import {request} from 'node:http';
import {MailOAuth} from '../src/server/mail/oauth';
import type {MailSecret,MailSecretVault,StoredMailAccount} from '../src/server/mail/types';
import type {MailAccountSummary,MailOAuthFlow} from '../src/shared/mail';

const flows:MailOAuth[]=[];
afterEach(()=>{for(const flow of flows.splice(0))flow.close();vi.unstubAllGlobals();vi.useRealTimers();});
class Vault implements MailSecretVault {
 values=new Map<string,MailSecret>();async available(){return true;}
 async get(id:string){const s=this.values.get(id);if(!s)throw Error('missing private-token');return structuredClone(s);}
 async put(id:string,s:MailSecret){this.values.set(id,structuredClone(s));}
 async replace(id:string,s:MailSecret){if(!this.values.has(id))throw Error('missing private-token');await this.put(id,s);}
 async remove(id:string){this.values.delete(id);}
}
const account={id:randomUUID(),credentialId:randomUUID(),provider:'gmail',authMethod:'oauth2',address:'fixture@example.com'} as StoredMailAccount;
const secret=(expiresAt=0):MailSecret=>({oauth:{provider:'google',accessToken:'expired-access',refreshToken:'old-refresh',expiresAt,scope:'https://mail.google.com/'}});
function setup(onConnected:(provider:'google'|'microsoft',address:string,secret:MailSecret)=>Promise<MailAccountSummary>=async()=>account){const vault=new Vault(),oauth=new MailOAuth({vault,config:{googleClientId:'owned-google',googleClientSecret:'owned-client-secret',microsoftClientId:'owned-ms'},onConnected});flows.push(oauth);return {vault,oauth};}
function callback(flow:MailOAuthFlow,query:Record<string,string>,headers:Record<string,string>={}){
 const uri=new URL(new URL(flow.authorizationUrl).searchParams.get('redirect_uri')!);
 return new Promise<{status:number;text:string}>(resolve=>{const req=request({hostname:'127.0.0.1',port:uri.port,path:uri.pathname+'?'+new URLSearchParams(query),headers:{Host:uri.host,...headers}},res=>{let text='';res.on('data',b=>text+=b);res.on('end',()=>resolve({status:res.statusCode!,text}));});req.on('error',()=>resolve({status:0,text:''}));req.end();});
}
const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
it.each([['other@example.com','failed'],['FIXTURE@example.com','connected']])('checks a reconnect address before publishing the Google identity %s',async(email,status)=>{
 const connected=vi.fn(async()=>account);
 const {oauth}=setup(connected);
 vi.stubGlobal('fetch',async(url:string)=>String(url).includes('/token')?response({access_token:'access',refresh_token:'refresh',token_type:'Bearer',expires_in:3600}):response({email,email_verified:true}));
 const flow=await oauth.start('google','local',()=>{},account.address);
 await callback(flow,{state:new URL(flow.authorizationUrl).searchParams.get('state')!,code:'code'});
 await vi.waitFor(()=>expect(oauth.status(flow.flowId).status).toBe(status));
 expect(connected).toHaveBeenCalledTimes(status==='connected'?1:0);
 expect(JSON.stringify(oauth.status(flow.flowId))).not.toContain('other@example.com');
});
it('uses only registered clients and does not start a browser or flow until explicitly requested',async()=>{
 const oauth=new MailOAuth({vault:new Vault(),config:{googleClientId:'',microsoftClientId:''},onConnected:async()=>account});flows.push(oauth);
 expect(oauth.capabilities()).toEqual({google:false,microsoft:false});await expect(oauth.start('google')).rejects.toThrow(/登记|配置/);
});
it.each(['google','microsoft'] as const)('binds %s authorization to a one-use state and PKCE verifier and returns no secrets',async provider=>{
 let connected=0;const calls:{url:string;init?:RequestInit}[]=[];
 const {oauth}=setup(async(p,address,s)=>{expect(p).toBe(provider);expect(address).toBe('fixture@example.com');expect(s.oauth?.refreshToken).toBe('refresh-token');connected++;return account;});
 vi.stubGlobal('fetch',async(url:string,init?:RequestInit)=>{calls.push({url:String(url),init});return String(url).includes('/token')?response({access_token:'access-token',refresh_token:'refresh-token',token_type:'Bearer',expires_in:3600}):response(provider==='google'?{email:'fixture@example.com',email_verified:true}:{mail:'fixture@example.com'});});
 const flow=await oauth.start(provider),url=new URL(flow.authorizationUrl),state=url.searchParams.get('state')!;
 expect(url.origin).toBe(provider==='google'?'https://accounts.google.com':'https://login.microsoftonline.com');
 expect(url.searchParams.get('client_id')).toBe(provider==='google'?'owned-google':'owned-ms');expect(url.searchParams.get('code_challenge_method')).toBe('S256');
 expect((await callback(flow,{state:'wrong',code:'private-code'})).status).toBe(400);
 expect((await callback(flow,{state,code:'private-code'},{Host:'evil.invalid'})).status).toBe(400);expect(connected).toBe(0);
 expect((await callback(flow,{state,code:'private-code'})).text).not.toContain('private-code');
 await vi.waitFor(()=>expect(oauth.status(flow.flowId).status).toBe('connected'));
 await callback(flow,{state,code:'private-code'});expect(connected).toBe(1);
 const body=new URLSearchParams(String(calls[0].init?.body)),verifier=body.get('code_verifier')!;
 expect(verifier.length).toBeGreaterThanOrEqual(43);expect(createHash('sha256').update(verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
 expect(body.get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'));expect(body.get('code')).toBe('private-code');
 expect(JSON.stringify(oauth.status(flow.flowId))).not.toMatch(/access-token|refresh-token|private-code|owned-client-secret/);
});
it('fails on denial or timeout and cancels pending exchange on shutdown without publishing an account',async()=>{
 let connected=0;const {oauth}=setup(async()=>{connected++;return account;});
 const denied=await oauth.start('google'),state=new URL(denied.authorizationUrl).searchParams.get('state')!;
 await callback(denied,{state,error:'access_denied',error_description:'private-error'});expect(oauth.status(denied.flowId)).toMatchObject({status:'failed'});
 expect(JSON.stringify(oauth.status(denied.flowId))).not.toContain('private-error');
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});const timed=await oauth.start('google');await vi.advanceTimersByTimeAsync(5*60*1000+1);expect(oauth.status(timed.flowId).status).toBe('failed');vi.useRealTimers();
 let finish!:(r:Response)=>void;vi.stubGlobal('fetch',()=>new Promise<Response>(r=>{finish=r;}));
 const pending=await oauth.start('google');await callback(pending,{state:new URL(pending.authorizationUrl).searchParams.get('state')!,code:'code'});
 oauth.close();finish(response({access_token:'private-token',refresh_token:'refresh',expires_in:3600,token_type:'Bearer'}));await new Promise(r=>setTimeout(r,10));
 expect(connected).toBe(0);expect(oauth.status(pending.flowId).status).toBe('failed');
});
it('serializes refreshes by credential id, retains a rotated refresh token and reuses the saved access token',async()=>{
 const {vault,oauth}=setup();await vault.put(account.credentialId,secret());let refreshes=0;
 vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{refreshes++;expect(new URLSearchParams(String(init.body)).get('refresh_token')).toBe('old-refresh');await new Promise(r=>setTimeout(r,10));return response({access_token:'new-access',refresh_token:'new-refresh',expires_in:3600,token_type:'Bearer'});});
 const values=await Promise.all([oauth.credentials(account),oauth.credentials(account),oauth.credentials(account)]);
 expect(refreshes).toBe(1);for(const value of values)expect(value.oauth?.accessToken).toBe('new-access');expect((await vault.get(account.credentialId)).oauth?.refreshToken).toBe('new-refresh');
});
it('never recreates a removed credential or returns a refreshed token after removal',async()=>{
 const {vault,oauth}=setup();await vault.put(account.credentialId,secret());let finish!:(r:Response)=>void;
 vi.stubGlobal('fetch',()=>new Promise<Response>(r=>{finish=r;}));const pending=oauth.credentials(account);await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
 await vault.remove(account.credentialId);finish(response({access_token:'private-new-token',expires_in:3600,token_type:'Bearer'}));
 await expect(pending).rejects.not.toThrow(/private/);expect(vault.values.has(account.credentialId)).toBe(false);
});
it('redacts provider and vault errors and does not follow a token endpoint redirect',async()=>{
 const {vault,oauth}=setup();await vault.put(account.credentialId,secret());
 vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{expect(init.redirect).toBe('error');return response({error_description:'password private-token'},400);});
 await expect(oauth.credentials(account)).rejects.not.toThrow(/password|private-token/);
});
it('does not prompt for login on connection failures or non-grant errors and refreshes on recovery',async()=>{
 const {vault,oauth}=setup();await vault.put(account.credentialId,secret());
 const fetch=vi.fn().mockRejectedValueOnce(Error('offline private-token'))
  .mockResolvedValueOnce(response({error:'invalid_grant'},503))
  .mockResolvedValueOnce(response({error:'invalid_client'},401))
  .mockResolvedValueOnce(response({error:'temporarily_unavailable'},400))
  .mockResolvedValueOnce(response({access_token:'fresh',expires_in:3600,token_type:'Bearer'}));
 vi.stubGlobal('fetch',fetch);
 for(let n=0;n<4;n++){
  await expect(oauth.credentials(account)).rejects.toMatchObject({status:503,message:expect.not.stringMatching(/登录|授权|重新连接|private/)});
  expect(await vault.get(account.credentialId)).toEqual(secret());
 }
 await expect(oauth.credentials(account)).resolves.toMatchObject({oauth:{accessToken:'fresh',refreshToken:'old-refresh'}});
});
it('requires reauthorization only on a rejected refresh grant and hides provider details',async()=>{
 const {vault,oauth}=setup();await vault.put(account.credentialId,secret());
 vi.stubGlobal('fetch',async()=>response({error:'invalid_grant',error_description:'private-token'},400));
 await expect(oauth.credentials(account)).rejects.toMatchObject({status:401,message:expect.stringMatching(/重新授权/)});
 await expect(oauth.credentials(account)).rejects.not.toThrow(/private-token/);
 expect(await vault.get(account.credentialId)).toEqual(secret());
});
it('rejects missing mail consent before publishing an account',async()=>{
 let connected=0;const {oauth}=setup(async()=>{connected++;return account;});
 vi.stubGlobal('fetch',async(url:string)=>String(url).includes('/token')?response({access_token:'access',refresh_token:'refresh',token_type:'Bearer',expires_in:3600,scope:'openid email'}):response({email:'fixture@example.com',email_verified:true}));
 const flow=await oauth.start('google');await callback(flow,{state:new URL(flow.authorizationUrl).searchParams.get('state')!,code:'code'});
 await vi.waitFor(()=>expect(oauth.status(flow.flowId).status).not.toBe('pending'));expect(oauth.status(flow.flowId).status).toBe('failed');expect(connected).toBe(0);
});
it('does not falsely report cancellation once an authorized account commit has started',async()=>{
 let commit!:(account:MailAccountSummary)=>void;
 const {oauth}=setup(()=>new Promise(resolve=>{commit=resolve;}));
 vi.stubGlobal('fetch',async(url:string)=>String(url).includes('/token')?response({access_token:'access',refresh_token:'refresh',token_type:'Bearer',expires_in:3600}):response({email:'fixture@example.com',email_verified:true}));
 const flow=await oauth.start('google');await callback(flow,{state:new URL(flow.authorizationUrl).searchParams.get('state')!,code:'code'});
 await vi.waitFor(()=>expect(commit).toBeTypeOf('function'));oauth.close();commit(account);
 await vi.waitFor(()=>expect(oauth.status(flow.flowId).status).toBe('connected'));
});
