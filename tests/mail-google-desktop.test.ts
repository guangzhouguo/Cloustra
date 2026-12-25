import {mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {GoogleDesktopRegistration} from '../src/server/mail/google-desktop';
import {MailOAuth} from '../src/server/mail/oauth';
import type {MailSecret,MailSecretVault,StoredMailAccount} from '../src/server/mail/types';
import type {MailAccountSummary} from '../src/shared/mail';

let dir:string,file:string;
const sample={installed:{client_id:'123-fixture.apps.googleusercontent.com',client_secret:'fixture_secret',
 auth_uri:'https://accounts.google.com/o/oauth2/auth',token_uri:'https://oauth2.googleapis.com/token',
 project_id:'sample-project',redirect_uris:['http://localhost']}};
const values=new Map<string,MailSecret>();
const vault:MailSecretVault={
 available:async()=>true,get:async id=>values.get(id)!,put:async(id,s)=>{values.set(id,s);},
 replace:async(id,s)=>{values.set(id,s);},remove:async id=>{values.delete(id);}
};
const guard=()=>{};
const newRegistration=()=>new GoogleDesktopRegistration(dir,vault,async()=>file);
const flows:MailOAuth[]=[];
function service(desktop:GoogleDesktopRegistration,config={}){
 const service=new MailOAuth({vault,googleDesktop:desktop,config:{googleClientId:'',googleClientSecret:'',googleRedirectUri:'',...config},
  onConnected:async()=>({} as MailAccountSummary)});
 flows.push(service);return service;
}
beforeEach(async()=>{
 dir=await mkdtemp(join(tmpdir(),'cloustra-mail-registration-'));
 file=join(dir,'client.json');await writeFile(file,JSON.stringify(sample));
});
afterEach(async()=>{
 for(const flow of flows.splice(0))flow.close();
 vi.unstubAllGlobals();values.clear();await rm(dir,{force:true,recursive:true});
});
it('registers once for the local host, then uses the same client for login and refresh after a restart',async()=>{
 const initial=service(newRegistration());
 expect(initial.canSetupGoogle()).toBe(true);expect(initial.capabilities().google).toBe(false);
 await initial.setupGoogle(guard,new AbortController().signal);
 expect(initial.canSetupGoogle()).toBe(false);
 await expect(initial.setupGoogle(guard,new AbortController().signal)).rejects.toMatchObject({status:409});
 const ref=await readFile(join(dir,'google-desktop.ref'),'utf8');
 expect(ref).toMatch(/^[0-9a-f-]{36}$/);expect(values.has(ref)).toBe(true);
 await rm(file);
 const second=service(newRegistration());
 expect(second.capabilities().google).toBe(true);
 expect(second.capabilities(true).google).toBe(false);
 await expect(second.start('google','public:other')).rejects.toThrow(/登记|配置/);
 const flow=await second.start('google');
 const url=new URL(flow.authorizationUrl);
 expect(url.origin).toBe('https://accounts.google.com');
 expect(url.searchParams.get('client_id')).toBe(sample.installed.client_id);
 expect(url.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/);
 expect(url.searchParams.get('code_challenge_method')).toBe('S256');
 expect(JSON.stringify(flow)).not.toContain(sample.installed.client_secret);
 values.set('mailbox',{oauth:{provider:'google',scope:'https://mail.google.com/',expiresAt:0,accessToken:'fixture',refreshToken:'test'}});
 let tokenRequest=false;
 vi.stubGlobal('fetch',async(input:string,init:RequestInit)=>{
  tokenRequest=input===sample.installed.token_uri&&new URLSearchParams(String(init.body)).get('client_secret')===sample.installed.client_secret;
  return Response.json({access_token:'renewed',token_type:'Bearer',expires_in:3600});
 });
 await second.credentials({credentialId:'mailbox',provider:'gmail',authMethod:'oauth2'} as StoredMailAccount);
 expect(tokenRequest).toBe(true);
});
it('does not combine a registered desktop client with any environment registration',async()=>{
 const client=newRegistration();await client.setup(guard,new AbortController().signal);
 const remote=service(client,{googleClientId:'other',googleRedirectUri:'https://example.test/api/mail/oauth/callback'});
 expect(remote.canSetupGoogle()).toBe(false);
 const flow=await remote.start('google');
 expect(new URL(flow.authorizationUrl).searchParams.get('client_id')).toBe('other');
 expect(service(client,{googleRedirectUri:'https://example.test/api/mail/oauth/callback'}).capabilities().google).toBe(false);
});
it('rejects unsafe files, web credentials and arbitrary endpoints without logging their contents',async()=>{
 const client=newRegistration();
 for(const config of [{web:sample.installed},{installed:{...sample.installed,token_uri:'https://other.invalid/token'}},
  {installed:{...sample.installed,redirect_uris:['https://other.invalid/']}},{invalid:'x'.repeat(33000)}]){
  await writeFile(file,JSON.stringify(config));
  await expect(client.setup(guard,new AbortController().signal)).rejects.toMatchObject({message:'请选择 Google Cloud 下载的云舱桌面应用客户端 JSON。'});
 }
 const link=join(dir,'alias');await writeFile(file,JSON.stringify(sample));await symlink(file,link);
 await expect(new GoogleDesktopRegistration(dir,vault,async()=>link).setup(guard,new AbortController().signal)).rejects.toThrow(/选择/);
 expect(client.registered).toBe(false);expect(values.size).toBe(0);
});
it('aborts registration if ownership is revoked during the native picker and never forwards mail passwords',async()=>{
 const controller=new AbortController();
 const client=new GoogleDesktopRegistration(dir,vault,async()=>{controller.abort();return file;});
 await expect(client.setup(guard,controller.signal)).rejects.toThrow();
 expect(values.size).toBe(0);
 const ref='12345678-1234-4234-8234-123456789012';
 await writeFile(join(dir,'google-desktop.ref'),ref,{mode:0o600});
 values.set(ref,{password:'unrelated-fixture'});
 await expect(client.load()).rejects.toThrow(/凭据库/);
});
