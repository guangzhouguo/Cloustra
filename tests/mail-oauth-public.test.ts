import {afterEach,expect,it,vi} from 'vitest';
import {createServer,request} from 'node:http';
import {randomUUID} from 'node:crypto';
import {MailOAuth} from '../src/server/mail/oauth';
import type {MailAccountSummary} from '../src/shared/mail';
const cleanups:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{vi.unstubAllGlobals();for(const close of cleanups.splice(0).reverse())await close();});
const account={id:randomUUID(),provider:'gmail',address:'synthetic@example.test'} as MailAccountSummary;
function setup(config:Record<string,string>={}){
 let connected=0;
 const oauth=new MailOAuth({config:{googleClientId:'owned-web-client',googleClientSecret:'private-client-secret',microsoftClientId:'',...config},vault:{available:async()=>true,get:async()=>{throw Error('unused');},put:async()=>{},replace:async()=>{},remove:async()=>{}},onConnected:async()=>{connected++;return account;}});
 cleanups.push(()=>oauth.close());return {oauth,connected:()=>connected};
}
async function server(oauth:MailOAuth){
 const http=createServer((req,res)=>{if(!oauth.handleRemoteCallback(req,res)){res.writeHead(404);res.end();}});
 await new Promise<void>(done=>http.listen(0,'127.0.0.1',done));cleanups.push(async()=>{http.closeAllConnections();await new Promise<void>(done=>http.close(()=>done()));});
 return (query:Record<string,string>,host='mail.example.test')=>new Promise<{status:number;body:string}>((resolve,reject)=>{const r=request({hostname:'127.0.0.1',port:(http.address() as {port:number}).port,path:'/api/mail/oauth/callback?'+new URLSearchParams(query),headers:{Host:host}},res=>{let body='';res.on('data',p=>body+=p);res.on('end',()=>resolve({status:res.statusCode!,body}));});r.on('error',reject);r.end();});
}
it('does not advertise a loopback-only registration to remote clients',async()=>{
 const {oauth}=setup();expect(oauth.capabilities()).toEqual({google:true,microsoft:false});expect(oauth.capabilities(true)).toEqual({google:false,microsoft:false});
 await expect(oauth.start('google','public:owner')).rejects.toThrow(/回调|远程|配置/);
 for(const uri of ['http://mail.example.test/api/mail/oauth/callback','https://127.0.0.1/api/mail/oauth/callback','https://mail.example.test/api/mail/oauth/callback?secret=1']){
  expect(setup({googleRedirectUri:uri}).oauth.capabilities(true).google).toBe(false);
 }
});
it('uses a configured HTTPS callback and binds flow status to the initiating authorized owner',async()=>{
 const {oauth}=setup({googleRedirectUri:'https://mail.example.test/api/mail/oauth/callback'}),flow=await oauth.start('google','public:one'),url=new URL(flow.authorizationUrl);
 expect(url.searchParams.get('redirect_uri')).toBe('https://mail.example.test/api/mail/oauth/callback');expect(url.searchParams.get('code_challenge_method')).toBe('S256');
 expect(oauth.status(flow.flowId,'public:one')).toEqual({status:'pending'});expect(()=>oauth.status(flow.flowId,'public:two')).toThrow();expect(()=>oauth.status(flow.flowId)).toThrow();
});
it('rejects unknown state and wrong hosts, exchanges a valid code once, and exposes no token material',async()=>{
 const {oauth,connected}=setup({googleRedirectUri:'https://mail.example.test/api/mail/oauth/callback'}),send=await server(oauth),flow=await oauth.start('google','public:one'),url=new URL(flow.authorizationUrl),state=url.searchParams.get('state')!;
 const calls:string[]=[];
 vi.stubGlobal('fetch',async(input:string,init?:RequestInit)=>{calls.push(String(input));if(String(input).includes('/token')){const body=new URLSearchParams(String(init?.body));expect(body.get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'));expect(body.get('code_verifier')).toBeTruthy();return Response.json({access_token:'private-access',refresh_token:'private-refresh',expires_in:3600,token_type:'Bearer'});}return Response.json({email:account.address,email_verified:true});});
 expect((await send({state:'wrong',code:'private-code'})).status).toBe(400);expect((await send({state,code:'private-code'},'evil.example.test')).status).toBe(400);expect(connected()).toBe(0);
 const valid=await send({state,code:'private-code'});expect(valid.status).toBe(200);expect(valid.body).not.toContain('private-code');
 await vi.waitFor(()=>expect(oauth.status(flow.flowId,'public:one')).toMatchObject({status:'connected',account}));
 expect((await send({state,code:'private-code'})).status).toBeGreaterThanOrEqual(400);expect(connected()).toBe(1);expect(calls).toHaveLength(2);
 expect(JSON.stringify(oauth.status(flow.flowId,'public:one'))).not.toMatch(/private-access|private-refresh|private-code|private-client-secret/);
});
it('does not publish an account when the initiating session is revoked during provider exchange',async()=>{
 const {oauth,connected}=setup({googleRedirectUri:'https://mail.example.test/api/mail/oauth/callback'}),send=await server(oauth);
 let authorized=true,finish!:(response:Response)=>void;
 const flow=await oauth.start('google','public:one',()=>{if(!authorized)throw Error('revoked');}),state=new URL(flow.authorizationUrl).searchParams.get('state')!;
 vi.stubGlobal('fetch',async(input:string)=>String(input).includes('/token')?new Promise<Response>(resolve=>{finish=resolve;}):Response.json({email:account.address,email_verified:true}));
 expect((await send({state,code:'one-use-code'})).status).toBe(200);
 await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));authorized=false;
 finish(Response.json({access_token:'access',refresh_token:'refresh',expires_in:3600,token_type:'Bearer'}));
 await vi.waitFor(()=>expect(oauth.status(flow.flowId,'public:one').status).toBe('failed'));expect(connected()).toBe(0);
});
