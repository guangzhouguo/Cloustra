import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, type AppOptions } from '../src/server/app';
import { Store } from '../src/server/store';
import { CodexAdapter } from '../src/server/adapters/codex';
import { PublicAccess, publicSessionCookie } from '../src/server/public-access';
import { createPublicServer } from '../src/server/public-routes';
import { isAllowedPublicRequest } from '../src/server/public-policy';
import {HostScreenService} from '../src/server/host-screen/service';
import {publicEncrypt,constants} from 'node:crypto';
import type {HostScreenStatus} from '../src/shared/host-screen';
const locked={state:'locked' as const,user:'fixture',accessibility:true,canLock:false,canUnlock:true,detail:'已锁屏'};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const origin = 'https://butler.example.test';
const remote = { Host: 'butler.example.test', Origin: origin };
const localHeaders={'Content-Type':'application/json','X-Butler-Token':'local-token'};
function request(url: string, method = 'GET', headers: Record<string, string> = {}, body?: unknown): Promise<{ status: number; value: any; headers: import('node:http').IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, res => {
      const parts: Buffer[] = []; res.on('data', part => parts.push(part));
      res.on('end', () => { const text = Buffer.concat(parts).toString(); resolve({ status: res.statusCode!, value: text&&res.headers['content-type']?.includes('application/json') ? JSON.parse(text) : text, headers: res.headers }); });
    }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
async function fixture(brain=false) {
  const root = mkdtempSync(join(tmpdir(), 'butler-screen-')), store = new Store(join(root, 'state.sqlite'));
  const native = {inspect:async():Promise<HostScreenStatus>=>({...locked}),run:vi.fn(async()=>({...locked,state:'unlocked' as const}))};
  const hostScreen=new HostScreenService({native});
  const binding={accountId:crypto.randomUUID(),brainId:crypto.randomUUID()},basePath='/computers/'+binding.brainId;
  if(brain)writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'t'.repeat(43)}),{mode:0o600});
  const directory={identity:()=>({...binding,hostId:binding.brainId}),registeredBrain:async()=>directory.identity()};
  const access = new PublicAccess({ dataDir: root, origin,...(brain?{basePath}:{}) });
  const policy={enabled:false};
  const disableHost=vi.fn(()=>{policy.enabled=false;});
  const hostUnlockCheck=vi.fn(async()=>()=>{if(!policy.enabled)throw Error('fixture-private');});
  const agentAccess=vi.fn(async(_owner:unknown,_session:string,_input:unknown,check:()=>void)=>{
    check();policy.enabled=true;return {updated:true};
  });
  const vault={control:{access:{disableHost}},hostUnlockCheck,agentAccess};
  const app = createApp({ store, hostScreen, publicAccess: access, credentialVault:vault as unknown as AppOptions['credentialVault'],
    roomInferenceDevice:brain?directory as AppOptions['roomInferenceDevice']:undefined,
    adapter: new CodexAdapter({ codexHome: join(root, 'empty') }), projectRoot: root, dataDir: root, credentialConfigured: false, token: 'local-token', runtime: { send: async () => { throw Error('unused'); }, stop: async () => {}, close: async () => {} } });
  const local = createServer(app), publicServer = createPublicServer(app);
  for (const server of [local, publicServer]) await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => { for (const server of [local, publicServer]) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } app.locals.closeUploadTransfers(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const url = (server: typeof local) => `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  async function pair() {
    const invite = access.createInvite();
    const response = await request(url(publicServer) + '/api/mobile/pair', 'POST', { ...remote, 'Content-Type': 'application/json' }, { invite: invite.token, deviceName: 'test phone' });
    expect(response.status).toBe(200);
    const Cookie = response.headers['set-cookie']![0].split(';')[0];
    const session = access.getSession(Cookie)!;
    return { id: session.id, headers: { ...remote, Cookie, 'Content-Type': 'application/json', 'X-Butler-Token': session.csrfToken } };
  }
  return { local: url(local), url: url(publicServer), pair, native, access,policy,disableHost,hostUnlockCheck,agentAccess,binding };
}
it('requires pairing, own CSRF, current authorization and ciphertext-only unlock',async()=>{
 const f=await fixture(),path=f.url+'/api/host-screen';
 expect((await request(path+'/status','GET',remote)).status).toBe(401);
 const a=await f.pair(),b=await f.pair();
 expect((await request(path+'/challenge','POST',{...a.headers,'X-Butler-Token':b.headers['X-Butler-Token']},{})).status).toBe(403);
 const c=await request(path+'/challenge','POST',a.headers,{});expect(c.status).toBe(200);expect(c.headers['cache-control']).toBe('no-store');
 const ciphertext=publicEncrypt({key:c.value.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('fixture password')).toString('base64');
 expect((await request(path+'/unlock','POST',a.headers,{password:'fixture password'})).status).toBe(400);
 expect((await request(path+'/unlock','POST',b.headers,{challengeId:c.value.id,ciphertext})).status).toBe(409);
 expect(f.native.run).not.toHaveBeenCalled();
 expect((await request(path+'/unlock','POST',a.headers,{challengeId:c.value.id,ciphertext})).value.state).toBe('unlocked');
 expect(f.native.run).toHaveBeenCalledExactlyOnceWith('unlock','fixture password');
 expect((await request(path+'/unlock','POST',a.headers,{challengeId:c.value.id,ciphertext})).status).toBe(409);
 f.access.revoke(a.id);expect((await request(path+'/status','GET',a.headers)).status).toBe(401);
});
it('keeps system permission prompts local and rejects unknown commands and oversized bodies',async()=>{
 const f=await fixture(),a=await f.pair(),path=f.url+'/api/host-screen';
 expect((await request(path+'/permissions','POST',a.headers,{})).status).toBe(403);
 for(const action of ['shutdown','exec','password','reset'])expect(isAllowedPublicRequest('POST','/api/host-screen/'+action)).toBe(false);
 expect((await request(path+'/challenge','POST',a.headers,{junk:'x'.repeat(6000)})).status).toBe(413);
 expect((await request(path+'/lock','GET',a.headers)).status).toBe(403);
 expect(f.native.run).not.toHaveBeenCalled();
});
it('restricts setup and forgetting to local access but allows paired password-free unlock',async()=>{
 const f=await fixture(),a=await f.pair(),path=f.url+'/api/host-screen';
 for(const action of ['remember','forget'])expect((await request(path+'/'+action,'POST',a.headers,{})).status).toBe(403);
 expect((await request(path+'/challenge','POST',a.headers,{purpose:'remember'})).status).toBe(403);
 expect((await request(path+'/quick-unlock','POST',remote,{})).status).toBe(401);
 expect((await request(path+'/quick-unlock','POST',{...a.headers,'X-Butler-Token':'wrong'},{})).status).toBe(403);
 f.native.inspect=async()=>({...locked,quickUnlockConfigured:true});
 expect((await request(path+'/quick-unlock','POST',a.headers,{password:'not allowed'})).status).toBe(400);
 expect((await request(path+'/quick-unlock','POST',a.headers,{})).value.state).toBe('unlocked');
 expect(f.native.run).toHaveBeenCalledExactlyOnceWith('quick-unlock');
 expect(f.hostUnlockCheck).not.toHaveBeenCalled();
 expect(f.disableHost).not.toHaveBeenCalled();
 f.access.revoke(a.id);expect((await request(path+'/quick-unlock','POST',a.headers,{})).status).toBe(401);
 for(const action of ['remember','forget','credentials','password'])expect(isAllowedPublicRequest('POST','/api/host-screen/'+action)).toBe(false);
});
it('accepts encrypted setup only with local CSRF and a local setup challenge',async()=>{
 const f=await fixture(),path=f.local+'/api/host-screen',headers={'Content-Type':'application/json','X-Butler-Token':'local-token'};
 f.policy.enabled=true;
 f.native.inspect=async()=>({...locked,state:'unlocked'});
 f.native.run.mockImplementation(async()=>({...locked,state:'unlocked',quickUnlockConfigured:true}));
 expect((await request(path+'/challenge','POST',{'Content-Type':'application/json'},{purpose:'remember'})).status).toBe(403);
 expect((await request(path+'/remember','POST',headers,{})).status).toBe(400);
 expect(f.disableHost).not.toHaveBeenCalled();expect(f.policy.enabled).toBe(true);
 const c=await request(path+'/challenge','POST',headers,{purpose:'remember'});expect(c.status).toBe(200);
 const ciphertext=publicEncrypt({key:c.value.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('synthetic setup')).toString('base64');
 const saved=await request(path+'/remember','POST',headers,{challengeId:c.value.id,ciphertext});expect(saved.status).toBe(200);expect(saved.value.quickUnlockConfigured).toBe(true);
 expect(f.native.run).toHaveBeenCalledExactlyOnceWith('remember','synthetic setup');
 expect(f.disableHost).toHaveBeenCalledTimes(2);
 expect(f.policy.enabled).toBe(false);
 expect(JSON.stringify(saved.value)).not.toContain('synthetic setup');
});
it('denies local quick unlock on a failed keeper check or disabled permission and never retries the native attempt',async()=>{
 const f=await fixture(),quick=()=>request(f.local+'/api/host-screen/quick-unlock','POST',localHeaders,{});
 f.native.inspect=async()=>({...locked,quickUnlockConfigured:true});
 f.hostUnlockCheck.mockRejectedValueOnce(Error('fixture-private'));
 const denied=await quick();
 expect(denied.status).toBe(403);expect(JSON.stringify(denied.value)).not.toContain('fixture-private');
 expect((await quick()).status).toBe(403);
 expect(f.native.run).not.toHaveBeenCalled();
 f.policy.enabled=true;
 f.native.run.mockRejectedValueOnce(Error('fixture-private'));
 const result=await quick();
 expect(result.status).toBe(409);expect(JSON.stringify(result.value)).not.toContain('fixture-private');
 expect(f.native.run).toHaveBeenCalledExactlyOnceWith('quick-unlock');
});
it('rechecks local consent after asynchronous screen inspection, before touching the saved password',async()=>{
 const f=await fixture();f.policy.enabled=true;
 f.native.inspect=async()=>{f.policy.enabled=false;return {...locked,quickUnlockConfigured:true};};
 expect((await request(f.local+'/api/host-screen/quick-unlock','POST',localHeaders,{})).status).toBe(403);
 expect(f.native.run).not.toHaveBeenCalled();
});
it('allows an opted-in local quick unlock and keeps manual unlock independent of the saved password policy',async()=>{
 const f=await fixture(),path=f.local+'/api/host-screen';
 f.policy.enabled=true;
 f.native.inspect=async()=>({...locked,quickUnlockConfigured:true});
 expect((await request(path+'/quick-unlock','POST',localHeaders,{})).value.state).toBe('unlocked');
 expect(f.native.run).toHaveBeenCalledExactlyOnceWith('quick-unlock');
 const manual=await fixture(),entry=manual.local+'/api/host-screen';
 const challenge=(await request(entry+'/challenge','POST',localHeaders,{purpose:'unlock'})).value;
 const ciphertext=publicEncrypt({key:challenge.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from('fixture manual')).toString('base64');
 expect((await request(entry+'/unlock','POST',localHeaders,{challengeId:challenge.id,ciphertext})).value.state).toBe('unlocked');
 expect(manual.hostUnlockCheck).not.toHaveBeenCalled();expect(manual.disableHost).not.toHaveBeenCalled();
 expect(manual.native.run).toHaveBeenCalledExactlyOnceWith('unlock','fixture manual');
});
it('blocks both in-flight and newly requested host consent during a failed password change',async()=>{
 const f=await fixture(true),sessionId=crypto.randomUUID();
 const grant=f.access.accountGrant({accountId:f.binding.accountId,sessionId,deviceName:'fixture'});
 const headers={...remote,'Content-Type':'application/json',Cookie:publicSessionCookie(grant.token).split(';')[0],'X-Butler-Token':grant.session.csrfToken};
 const approve=()=>request(f.url+'/api/credentials/website-passwords','POST',headers,{
   binding:f.binding,sessionId,operation:{action:'agent-access',input:{action:'challenge',change:{kind:'host',enabled:true}}},
 });
 let releaseCheck!:()=>void,releaseNative!:()=>void;
 const keeper=new Promise<void>(resolve=>{releaseCheck=resolve;}),changing=new Promise<void>(resolve=>{releaseNative=resolve;});
 f.agentAccess.mockImplementationOnce(async(_owner,_session,_input,check)=>{
   await keeper;check();f.policy.enabled=true;return {updated:true};
 });
 f.native.run.mockImplementationOnce(async()=>{await changing;throw Error('fixture-private');});
 f.policy.enabled=true;
 const pending=approve();
 await vi.waitFor(()=>expect(f.agentAccess).toHaveBeenCalledTimes(1));
 const forget=request(f.local+'/api/host-screen/forget','POST',localHeaders,{});
 await vi.waitFor(()=>expect(f.native.run).toHaveBeenCalledExactlyOnceWith('forget'));
 expect(f.disableHost).toHaveBeenCalledTimes(1);expect(f.policy.enabled).toBe(false);
 expect((await approve()).status).toBe(409);
 expect((await request(f.local+'/api/host-screen/quick-unlock','POST',localHeaders,{})).status).toBe(403);
 expect(f.hostUnlockCheck).not.toHaveBeenCalled();
 releaseNative();expect((await forget).status).toBe(409);
 releaseCheck();expect((await pending).status).toBe(409);
 expect(f.disableHost).toHaveBeenCalledTimes(2);expect(f.policy.enabled).toBe(false);
 expect(f.agentAccess).toHaveBeenCalledTimes(1);
 expect((await approve()).status).toBe(200);
});
