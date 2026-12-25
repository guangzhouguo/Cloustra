import {SessionFileStore} from '../src/server/uw/session-files';
import {SessionFileInputs} from '../src/server/uw/session-file-inputs';
import {CodexImages} from '../src/server/codex-images';
import {NotificationService} from '../src/server/notifications/service';
import { createServer, request as httpRequest } from 'node:http';
import { createECDH, createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import {privateTemp} from './helpers/private-temp';
import {closeTestApp} from './helpers/close-app';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import {execFileSync} from 'node:child_process';
import {fixturePython} from './helpers/python.js';
import { afterEach, expect, it, vi } from 'vitest';
import * as antigravity from '../src/server/antigravity-registration.js';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { WorkspaceStore } from '../src/server/agent-workspace.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import { UwDocuments } from '../src/server/uw/documents.js';
import { MobileAccess } from '../src/server/mobile-access.js';
import { PublicAccess } from '../src/server/public-access.js';
import { createPublicServer } from '../src/server/public-routes.js';
import { eventRejection, authorizeEvents, mobileSocketRegistry, previewSocketRegistry } from '../src/server/events.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const origin = 'https://butler.example.test';
const localToken = 'local-secret-must-never-be-public';

it.each(['development','stable'] as const)('shows the actual %s phone entry and uses it for browser invitations',async channel=>{
 const {localUrl,localWrite,access}=await fixture(undefined,{channel,previewOrigin:'https://butler.example.test:8445'});
 const expected=channel==='development'?'https://butler.example.test:8445/':'https://butler.example.test/';
 const admin=await request(localUrl+'/api/public/admin');
 expect(admin.status).toBe(200);expect(admin.value.url).toBe(expected);
 const invitation=await request(localUrl+'/api/public/admin/invite','POST',localWrite,{});
 expect(invitation.status).toBe(200);expect(invitation.value.url).toBe(expected+'#invite='+invitation.value.token);
 expect(access.pair(invitation.value.token,'Fixture phone').session.deviceName).toBe('Fixture phone');
 expect(access.origin).toBe('https://butler.example.test');
});

it('allows paired version inspection but keeps developer mutations local',async()=>{
 const {url,localUrl,remote,localWrite,pair}=await fixture(undefined,{channel:'development',previewOrigin:'https://butler.example.test:8445'});const a=await pair('Developer phone');
 expect((await request(url+'/api/developer/status','GET',remote)).status).toBe(401);
 expect((await request(url+'/api/developer/status','GET',a.headers)).value).toMatchObject({canManage:false,running:{buildId:'fixture-current'},published:null,enabled:false});
 expect((await request(localUrl+'/api/developer/status','GET',localWrite)).value.canManage).toBe(true);
 for(const route of ['releases','selection','enabled'])expect((await request(url+'/api/developer/'+route,'POST',a.headers,{})).status).toBe(403);
 expect((await request(localUrl+'/api/developer/releases','POST',localWrite,{})).status).toBe(409);
});

it.each(['/api/host/codex-connection','/api/host/antigravity-sidecar','/api/host/antigravity-open','/api/host/antigravity-read-request','/api/host/antigravity-guide'])('never exposes %s to a paired remote client',async path=>{
 const {url,pair,remote}=await fixture(),paired=await pair('Repair phone');
 expect((await request(url+path,'POST',paired.headers,{})).status).toBe(403);
 expect((await request(url+path,'POST',{...remote,'X-Butler-Token':localToken},{})).status).toBe(403);
});

it('acknowledges an explicit local glossary request without returning settings or raw errors',async()=>{
 const add=vi.spyOn(antigravity,'registerAntigravityGuide').mockImplementation(()=>{throw Error('fixture-private-setting');});
 try{
  const {localUrl,localWrite}=await fixture(),route=localUrl+'/api/host/antigravity-guide';
  const input={request:'add-global-read-only-guide'};
  add.mockReturnValueOnce({configured:true,changed:false});
  const configured=await request(route,'POST',localWrite,input);
  expect(configured.status).toBe(200);
  expect(configured.value).toEqual({configured:true,changed:false});
  expect(add).toHaveBeenCalledExactlyOnceWith();
  const failure=await request(route,'POST',localWrite,input);
  expect(failure.status).toBe(409);
  expect(JSON.stringify(failure.value)).not.toContain('fixture-private-setting');
 }finally{add.mockRestore();}
});

it('limits browser setup to an explicit local request and uses only the server data directory',async()=>{
 const add=vi.spyOn(antigravity,'registerAntigravityBrowser').mockReturnValue({configured:true,changed:true});
 try{
  const {localUrl,localWrite}=await fixture(),route=localUrl+'/api/host/antigravity-guide';
  const input={request:'add-global-browser-tools'};
  expect((await request(route,'POST',{'Content-Type':'application/json'},input)).status).toBe(403);
  for(const field of ['dataDir','command','sessionId','enabledTools']){
   expect((await request(route,'POST',localWrite,{...input,[field]:'override'})).status).toBe(400);
  }
  expect(add).not.toHaveBeenCalled();
  const configured=await request(route,'POST',localWrite,input);
  expect(configured.status).toBe(200);
  expect(configured.value).toEqual({configured:true,changed:true});
  expect(add).toHaveBeenCalledExactlyOnceWith(expect.any(String));
 }finally{add.mockRestore();}
});

it('keeps one-click Antigravity setup host-only, explicit and independent of a status read',async()=>{
 const connect=vi.spyOn(antigravity,'connectAntigravity').mockResolvedValue({registered:true,created:false,roomFolder:false,existingFolder:false,opened:false,browserReview:'requested'});
 const configured=vi.spyOn(antigravity,'antigravityBundleConfigured').mockReturnValue(true);
 try{
  const {localUrl,localWrite,url,pair}=await fixture(),route='/api/host/antigravity-sidecar',status='/api/host/antigravity-setup';
  const paired=await pair('Phone');
  expect((await request(url+status,'GET',paired.headers)).status).toBe(403);
  expect(configured).not.toHaveBeenCalled();
  expect((await request(localUrl+status)).value).toEqual({configured:true});
  expect(configured).toHaveBeenCalledExactlyOnceWith(expect.any(String));
  expect(connect).not.toHaveBeenCalled();
  for(const action of ['connect-all','configure-connected']){
   const body={request:action};
   expect((await request(url+route,'POST',paired.headers,body)).status).toBe(403);
   expect((await request(localUrl+route,'POST',{'Content-Type':'application/json'},body)).status).toBe(403);
   for(const extra of [{projectId:randomUUID()},{access_grants:['mcp(*)']},{background:true},{dataDir:'file'}]){
    expect((await request(localUrl+route,'POST',localWrite,{...body,...extra})).status).toBe(400);
   }
   expect(connect).not.toHaveBeenCalled();
   expect((await request(localUrl+route,'POST',localWrite,body)).status).toBe(200);
   expect(connect).toHaveBeenCalledExactlyOnceWith({room:undefined,background:action==='configure-connected',browser:{dataDir:expect.any(String),bundle:true}});
   connect.mockClear();
  }
 }finally{connect.mockRestore();configured.mockRestore();}
});

it('only the local browser-review action passes host-owned setup options to Antigravity',async()=>{
 const connect=vi.spyOn(antigravity,'connectAntigravity').mockImplementation(async()=>{throw Error('fixture-private-setting');});
 try{
  const {localUrl,localWrite,url,pair}=await fixture(),route='/api/host/antigravity-sidecar';
  const input={request:'connect-with-browser-review'},paired=await pair('Phone');
  expect((await request(url+route,'POST',paired.headers,input)).status).toBe(403);
  expect((await request(localUrl+route,'POST',{'Content-Type':'application/json'},input)).status).toBe(403);
  for(const body of [{request:'allow-tools'},{...input,worker:'file'},{...input,browser:{}},{...input,dataDir:'file'},{...input,access_grants:['mcp(*)']}]){
   expect((await request(localUrl+route,'POST',localWrite,body)).status).toBe(400);
  }
  expect((await request(localUrl+route,'POST',localWrite,{...input,projectId:randomUUID()})).status).toBe(409);
  expect(connect).not.toHaveBeenCalled();
  const result={registered:true,created:true,roomFolder:false,existingFolder:false,opened:true,browserReview:'requested' as const};
  connect.mockResolvedValueOnce(result);
  const response=await request(localUrl+route,'POST',localWrite,input);
  expect(response.status).toBe(200);
  expect(response.value).toEqual(result);
  expect(connect).toHaveBeenCalledExactlyOnceWith({room:undefined,browser:{dataDir:expect.any(String)}});
  const failure=await request(localUrl+route,'POST',localWrite,{});
  expect(failure.status).toBe(409);
  expect(JSON.stringify(failure.value)).not.toContain('fixture-private-setting');
  expect(connect).toHaveBeenLastCalledWith({room:undefined});
 }finally{connect.mockRestore();}
});

it('requires local CSRF and rejects any caller-supplied Sidecar command or path',async()=>{
 const {localUrl,localWrite}=await fixture(),route=localUrl+'/api/host/antigravity-sidecar';
 const read=localUrl+'/api/host/antigravity-read-request';
 const guide=localUrl+'/api/host/antigravity-guide',requestGuide={request:'add-global-read-only-guide'};
 expect((await request(guide,'POST',{'Content-Type':'application/json'},requestGuide)).status).toBe(403);
 for(const body of [{},{request:'read-all-files'},{...requestGuide,home:'fixture'},{...requestGuide,command:'fixture'},{...requestGuide,enabledTools:['other']}]){
  expect((await request(guide,'POST',localWrite,body)).status).toBe(400);
 }
 expect((await request(read,'POST',{'Content-Type':'application/json'},{request:'read-all-files'})).status).toBe(403);
 for(const body of [{},{request:'write-all-files'},{request:'read-all-files',command:'fixture'}]){
  expect((await request(read,'POST',localWrite,body)).status).toBe(400);
 }
 expect((await request(localUrl+'/api/host/antigravity-open','POST',localWrite,{app:'fixture'})).status).toBe(400);
 expect((await request(route,'POST',{'Content-Type':'application/json'},{})).status).toBe(403);
 expect((await request(route,'POST',localWrite,{worker:'fixture',home:'fixture',command:'fixture'})).status).toBe(400);
 expect((await request(route,'POST',localWrite,{projectId:'/Users/fixture'})).status).toBe(400);
 expect((await request(route,'POST',localWrite,{projectId:'11111111-1111-4111-8111-111111111111'})).status).toBe(409);
});

it('accepts short and longer user-chosen connection passwords through both HTTP boundaries',async()=>{
  const {url,localUrl,remote,localWrite}=await fixture();
  for(const password of ['01234','a'.repeat(256),'长'.repeat(650)]){
    const saved=await request(localUrl+'/api/public/admin/password','POST',localWrite,{password});
    expect(saved.status).toBe(200);
    const paired=await request(url+'/api/mobile/pair','POST',{...remote,'Content-Type':'application/json'},{password,deviceName:'新'.repeat(80)});
    expect(paired.status).toBe(200);
    const cookie=paired.headers['set-cookie']![0].split(';')[0];
    expect((await request(url+'/api/bootstrap','GET',{...remote,Cookie:cookie})).status).toBe(200);
  }
});

it('keeps password management local and accepts either pairing credential without exposing secrets', async () => {
  const { url, localUrl, remote, localWrite, pair } = await fixture();
  const password = 'private connection phrase';
  const path = '/api/public/admin/password';
  expect((await request(url + path, 'POST', { ...remote, ...localWrite }, { password })).status).toBe(403);
  expect((await request(localUrl + path, 'POST', { 'Content-Type': 'application/json' }, { password })).status).toBe(403);
  const configured = await request(localUrl + path, 'POST', localWrite, { password });
  expect(configured.status).toBe(200);
  expect(configured.value).toEqual({ passwordEnabled: true });
  const headers = { ...remote, 'Content-Type': 'application/json' };
  for (let attempt = 0; attempt < 8; attempt++) {
    const rejected = await request(url + '/api/mobile/pair', 'POST', headers, { password: 'wrong connection phrase' });
    expect(rejected.status).toBe(400);
    expect(rejected.value.code).toBe('PUBLIC_PASSWORD_INVALID');
    expect(rejected.headers['set-cookie']).toBeUndefined();
  }
  expect((await request(url + '/api/mobile/pair', 'POST', headers, { password, invite: 'a'.repeat(43) })).status).toBe(400);
  const paired = await request(url + '/api/mobile/pair', 'POST', headers, { password, deviceName: 'My iPad' });
  expect(paired.status).toBe(200);
  const cookie = paired.headers['set-cookie']![0].split(';')[0];
  expect((await request(url + '/api/bootstrap', 'GET', { ...remote, Cookie: cookie })).status).toBe(200);
  const admin = await request(localUrl + '/api/public/admin');
  expect(admin.value.passwordEnabled).toBe(true);
  expect(admin.text).not.toContain(password);
  await pair('Invited computer');
  await request(localUrl + path, 'POST', localWrite, { password: null });
  expect((await request(url + '/api/mobile/pair', 'POST', headers, { password })).status).toBe(409);
  expect((await request(url + '/api/bootstrap', 'GET', { ...remote, Cookie: cookie })).status).toBe(200);
});
async function request(url: string, method = 'GET', headers: Record<string,string> = {}, body?: unknown) {
  const bytes = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  return new Promise<{status:number; headers:import('node:http').IncomingHttpHeaders; text:string; value:any}>((resolve,reject) => {
    const req = httpRequest(url, {method,headers}, res => {
      const parts:Buffer[]=[];res.on('data', part => parts.push(part));res.on('error',reject);
      res.on('end', () => { const text=Buffer.concat(parts).toString();let value:any;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode!,headers:res.headers,text,value}); });
    });req.on('error',reject);req.end(bytes);
  });
}
async function fixture(historyAdapter?:CodexAdapter,release?:{channel:'development'|'stable';previewOrigin:string},withNotifications=false,withComputerScope=false,sessionOwned=false,withWorkspace=false) {
  const dir=privateTemp(join(tmpdir(),'butler-public-'));
  mkdirSync(join(dir,'dist/client'),{recursive:true});writeFileSync(join(dir,'dist/client/index.html'),'<html>Pair your phone</html>');
  if(release){
   mkdirSync(join(dir,'dist/server'),{recursive:true});
   writeFileSync(join(dir,'dist/server/release-info.json'),JSON.stringify({format:1,application:'mac-butler',version:'1.0.3',buildId:'fixture-current',builtAt:'2026-10-20T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:release.channel,tag:release.channel==='stable'?'v1.0.3':null}));
   writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,secret:'s'.repeat(43)}),{mode:0o600});
  }
  const basePath=withComputerScope?'/computers/44444444-4444-4444-8444-444444444444':'';
  if(withComputerScope)writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
  const store=new Store(join(dir,'state.sqlite'));
  const mobile=new MobileAccess({dataDir:dir});
  const access=new PublicAccess({dataDir:dir,origin,basePath});
  const sockets=new WebSocketServer({noServer:true});const registry=mobileSocketRegistry(sockets,access);
  const adapter=historyAdapter??new CodexAdapter({codexHome:join(dir,'empty')});
  const sessionFiles=sessionOwned?new SessionFileStore({dataDir:dir,assertThread:()=>{},readContext:async threadId=>({sessionId:threadId,cwd:dir,projectRoots:[dir]})}):undefined;
  const documents=new UwDocuments({directory:join(dir,'documents'),sessionFiles,python:process.env.UW_PDF_PYTHON});
  const sessionInputs=sessionFiles?new SessionFileInputs({dataDir:dir,files:sessionFiles,images:new CodexImages({dataDir:dir,store,sessionFiles}),documents}):undefined;
  const source=join(dir,'source.png');writeFileSync(source,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64'));
  const notifications=withNotifications?new NotificationService({dataDir:dir,isOwnerActive:owner=>owner.startsWith('public:')&&access.isSessionValid(owner.slice(7)),send:async()=>{}}):undefined;
  if(withNotifications)writeFileSync(join(dir,'dist/client/notification-worker.js'),readFileSync(new URL('../public/notification-worker.js',import.meta.url)));
  const workspace=withWorkspace?new WorkspaceStore(join(dir,'workspace.sqlite')):undefined;
  const app=createApp({notifications,store,workspace,adapter,projectRoot:dir,dataDir:dir,credentialConfigured:false,token:localToken,mobileAccess:mobile,publicAccess:access,uwDocuments:documents,sessionFiles,sessionInputs,developerPreviewOrigin:release?.previewOrigin,onPublicRevoke:()=>registry.closeInvalid(),runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
  const local=createServer(app),server=createPublicServer(app);
  const previews=previewSocketRegistry(sockets,app.locals.previewEnabled);app.locals.closePreviewSockets=()=>previews.closeInvalid();
  server.on('upgrade',(req,socket,head)=>{
    const auth=authorizeEvents(req,mobile,localToken,access,app.locals.previewEnabled);
    if(!auth.allowed){socket.end(eventRejection(auth));return;}
    sockets.handleUpgrade(req,socket,head,ws=>{previews.track(ws,req);registry.track(ws,auth.publicSessionId);sockets.emit('connection',ws,req);});
  });
  for(const listener of [local,server])await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const address=(listener:typeof server)=>`http://127.0.0.1:${(listener.address() as {port:number}).port}`;
  cleanup.push(async()=>{for(const ws of sockets.clients)ws.terminate();sockets.close();for(const listener of [local,server]){listener.closeAllConnections();await new Promise<void>(r=>listener.close(()=>r()));}await closeTestApp(app);await documents.close();await notifications?.close();sessionFiles?.close();workspace?.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const url=address(server),localUrl=address(local),remote={Host:'butler.example.test',Origin:origin};
  const localWrite={'Content-Type':'application/json','X-Butler-Token':localToken};
  async function pair(name='test phone') {
    const invite=access.createInvite();
    const result=await request(url+'/api/mobile/pair','POST',{...remote,'Content-Type':'application/json'},{invite:invite.token,deviceName:name});
    expect(result.status).toBe(200);
    const cookie=result.headers['set-cookie']![0].split(';')[0];
    const bootstrap=await request(url+'/api/bootstrap','GET',{...remote,Cookie:cookie});
    expect(bootstrap.status).toBe(200);
    return {cookie,csrf:bootstrap.value.csrfToken as string,headers:{...remote,Cookie:cookie,'X-Butler-Token':bootstrap.value.csrfToken as string,'Content-Type':'application/json'}};
  }
  return {access,mobile,store,url,localUrl,remote,localWrite,pair,source,dir,documents,notifications};
}

it('shares session reads between independently paired browsers and the local desktop',async()=>{
  const {url,localUrl,remote,localWrite,pair}=await fixture(undefined,undefined,false,false,false,true);
  const path='/api/workspace/session-reads';
  const reads=(ordinal:number)=>({receipts:[{sessionId:'codex:fixture-session',turnId:'turn-'+ordinal,ordinal}]});
  expect((await request(url+path,'GET',remote)).status).toBe(401);
  expect((await request(url+path,'POST',{...remote,'Content-Type':'application/json'},reads(1))).status).toBe(401);
  const desktop=await pair('Desktop browser'),phone=await pair('Phone browser');
  expect((await request(url+path,'POST',{...phone.headers,'X-Butler-Token':desktop.csrf},reads(1))).status).toBe(403);
  expect((await request(url+path,'POST',phone.headers,reads(1))).status).toBe(200);
  expect((await request(url+path,'GET',desktop.headers)).value).toEqual(reads(1));
  expect((await request(localUrl+path)).value).toEqual(reads(1));
  expect((await request(localUrl+path,'POST',localWrite,reads(2))).status).toBe(200);
  expect((await request(url+path,'GET',phone.headers)).value).toEqual(reads(2));
  expect((await request(url+path,'POST',desktop.headers,reads(3))).status).toBe(200);
  expect((await request(url+path,'POST',phone.headers,reads(2))).value).toEqual(reads(3));
  expect((await request(url+path,'GET',phone.headers)).value).toEqual(reads(3));
  expect((await request(url+path,'DELETE',phone.headers)).status).toBe(403);
});

it('allows only paired read access to older history and exposes no write method',async()=>{
  class HistoryAdapter extends CodexAdapter {
    override async readHistoryPage(threadId:string){return {threadId,items:[],nextCursor:null,hasMore:false,observedAt:'now'};}
  }
  const {url,remote,pair}=await fixture(new HistoryAdapter({codexHome:'/not-used'}));
  const path='/api/apps/codex/sessions/01999999-1111-7111-8111-111111111111/history';
  expect((await request(url+path,'GET',remote)).status).toBe(401);
  const paired=await pair();const {['X-Butler-Token']:_csrf,...readHeaders}=paired.headers;
  expect((await request(url+path,'GET',readHeaders)).value).toMatchObject({threadId:'01999999-1111-7111-8111-111111111111',hasMore:false});
  expect((await request(url+path,'POST',readHeaders,{})).status).toBe(403);
  expect((await request(url+path,'POST',paired.headers,{})).status).toBe(403);
});

it('serves only static UI and public pairing before authorization and never downgrades the public listener to local',async()=>{
  const {url,localUrl,remote}=await fixture();
  expect((await request(url+'/', 'GET',remote)).status).toBe(200);
  expect((await request(url+'/api/mobile/access','GET',remote)).value).toEqual({mode:'public',paired:false,enabled:true});
  expect((await request(url+'/api/mobile/access','GET',{...remote,'X-Cloustra-Require-Host-Session':'1'})).status).toBe(401);
  for(const path of ['/api/bootstrap','/api/health','/api/attachments/unknown','/api/apps','/api/paint/files','/api/paint/source','/api/paint/regions/11111111-1111-4111-8111-111111111111/image'])expect((await request(url+path,'GET',remote)).status).toBe(401);
  expect((await request(url+'/api/bootstrap')).status).toBe(403);
  expect((await request(url+'/api/bootstrap','GET',{...remote,Host:'127.0.0.1'})).status).toBe(403);
  expect((await request(url+'/api/bootstrap','GET',{...remote,'Tailscale-User-Login':'owner@example.test'})).status).toBe(403);
  expect((await request(localUrl+'/api/bootstrap','GET',remote)).status).toBe(403);
});

it('isolates public session CSRF and allows only the current device to mutate',async()=>{
  const {url,remote,pair,store}=await fixture();const a=await pair('A'),b=await pair('B');
  expect(a.csrf).not.toBe(localToken);expect(a.csrf).not.toBe(b.csrf);
  for(const token of [localToken,b.csrf,''])expect((await request(url+'/api/settings','POST',{...a.headers,'X-Butler-Token':token},{model:'deepseek-v4-pro'})).status).toBe(403);
  expect(store.getModel()).toBe('deepseek-v4-flash');
  expect((await request(url+'/api/settings','POST',a.headers,{model:'deepseek-v4-pro'})).status).toBe(200);
  expect(store.getModel()).toBe('deepseek-v4-pro');
  expect((await request(url+'/api/settings','POST',{...a.headers,Origin:'https://evil.test'},{model:'deepseek-v4-flash'})).status).toBe(403);
  const noOrigin={...a.headers} as Record<string,string>;delete noOrigin.Origin;
  expect((await request(url+'/api/settings','POST',noOrigin,{model:'deepseek-v4-flash'})).status).toBe(403);
  expect((await request(url+'/api/mobile/logout','POST',a.headers,{})).status).toBe(200);
  expect((await request(url+'/api/bootstrap','GET',{...remote,Cookie:a.cookie})).status).toBe(401);
  expect((await request(url+'/api/bootstrap','GET',{...remote,Cookie:b.cookie})).status).toBe(200);
});

it('shares the independent PS library across paired devices while enforcing their own CSRF tokens',async()=>{
 const {url,remote,pair}=await fixture(),path='/api/paint/library';
 expect((await request(url+path,'GET',remote)).status).toBe(401);
 const a=await pair('PS phone'),b=await pair('PS tablet'),bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64');
 const uploaded=await request(url+path+'/upload','POST',{...a.headers,'Content-Type':'application/octet-stream','X-File-Name':'shared.png'},bytes);expect(uploaded.status,uploaded.text).toBe(201);const id=uploaded.value.id;
 expect((await request(url+path,'GET',b.headers)).value.items.map((item:any)=>item.id)).toEqual([id]);
 expect((await request(url+uploaded.value.downloadUrl,'GET',b.headers)).status).toBe(200);
 expect((await request(url+path+'/'+id,'DELETE',{...b.headers,'X-Butler-Token':a.csrf})).status).toBe(403);
 expect((await request(url+path+'/'+id,'DELETE',b.headers)).status).toBe(204);
 expect((await request(url+path,'GET',a.headers)).value.items).toEqual([]);
});

it('keeps invitation administration local and denies legacy uploads, desktop actions and unknown public routes',async()=>{
  const {url,localUrl,remote,localWrite,pair}=await fixture();const a=await pair();
  const admin=await request(localUrl+'/api/public/admin');expect(admin.status).toBe(200);expect(admin.value.devices).toHaveLength(1);expect(admin.value.origin).toBe(origin);
  expect((await request(localUrl+'/api/public/admin/invite','POST',{'Content-Type':'application/json'},{})).status).toBe(403);
  expect((await request(localUrl+'/api/public/admin/invite','POST',localWrite,{})).status).toBe(200);
  const denied:Array<[string,string]>=[['GET','/api/public/admin'],['POST','/api/public/admin/invite'],['POST','/api/mobile/admin/code'],['POST','/api/apps/codex/bridge/setup'],['POST','/api/apps/codex/open'],['POST','/api/apps/codex/desktop'],['POST','/api/attachments'],['POST','/api/codex-images'],['GET','/api/upload-receipts/'+randomUUID()],['GET','/api/future-admin-route'],['GET','/API/bootstrap'],['DELETE','/api/bootstrap']];
  for(const [method,path] of denied)expect((await request(url+path,method,a.headers,method==='GET'?undefined:{})).status,`${method} ${path}`).toBe(403);
  expect((await request(localUrl+'/api/public/admin/revoke','POST',localWrite,{id:admin.value.devices[0].id})).status).toBe(200);
  expect((await request(url+'/api/bootstrap','GET',{...remote,Cookie:a.cookie})).status).toBe(401);
});

it('binds resumable public uploads to their session, independent of local and other public devices',async()=>{
  const {url,localUrl,localWrite,pair}=await fixture();const a=await pair('A'),b=await pair('B');
  const id=randomUUID(),bytes=Buffer.from('public-owned bytes'),sha256=createHash('sha256').update(bytes).digest('hex');
  const metadata={id,kind:'attachments',name:'public.txt',mime:'text/plain',size:bytes.length,sha256};
  expect((await request(url+'/api/upload-transfers','POST',a.headers,metadata)).status).toBe(201);
  expect((await request(url+'/api/upload-transfers/'+id,'GET',b.headers)).status).toBe(403);
  expect((await request(localUrl+'/api/upload-transfers/'+id,'GET',localWrite)).status).toBe(403);
  const chunk=await request(url+`/api/upload-transfers/${id}/chunks/0`,'PUT',{...a.headers,'Content-Type':'application/octet-stream','X-Butler-Chunk-SHA256':sha256},bytes);expect(chunk.status).toBe(200);
  const complete=await request(url+`/api/upload-transfers/${id}/complete`,'POST',a.headers,{});expect(complete.status).toBe(200);
  expect(complete.value.status).toBe('complete');
  const downloaded=await request(url+complete.value.attachment.url,'GET',a.headers);expect(downloaded.text).toBe('public-owned bytes');
});

it('requires cookie and exact Origin for a query-free public WebSocket, then closes it on local revocation',async()=>{
  const {url,localUrl,localWrite,remote,pair,access}=await fixture();const a=await pair();const wsUrl=url.replace('http:','ws:')+'/events';
  async function denied(path:string,headers:Record<string,string>){return new Promise<number>((resolve,reject)=>{const ws=new WebSocket(path,{headers});ws.once('unexpected-response',(_req,res)=>{res.resume();resolve(res.statusCode!);});ws.once('open',()=>{ws.terminate();reject(Error('unauthorized public stream accepted'));});ws.once('error',()=>{});});}
  expect(await denied(wsUrl,remote)).toBe(401);
  expect(await denied(wsUrl+'?token='+localToken,{...remote,Cookie:a.cookie})).toBe(403);
  expect(await denied(wsUrl,{Host:remote.Host,Cookie:a.cookie})).toBe(403);
  expect(await denied(wsUrl,{...remote,Host:'127.0.0.1',Cookie:a.cookie})).toBe(403);
  const ws=new WebSocket(wsUrl,{headers:{...remote,Cookie:a.cookie}});await new Promise<void>((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});
  const closed=new Promise<void>(resolve=>ws.once('close',()=>resolve()));
  await request(localUrl+'/api/public/admin/revoke','POST',localWrite,{id:access.listDevices()[0].id});await closed;expect(ws.readyState).toBe(WebSocket.CLOSED);
});


it('keeps the paired owner document open, resolve, preview and download workflow available',async()=>{
  const {url,remote,pair,source}=await fixture();const a=await pair();
  const base='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents';
  expect((await request(url+base+'/open','POST',{...remote,'Content-Type':'application/json'},{path:source})).status).toBe(401);
  const opened=await request(url+base+'/open','POST',a.headers,{path:source});expect(opened.status).toBe(200);
  const list=await request(url+base,'GET',a.headers);expect(list.value.items.map((doc:any)=>doc.id)).toContain(opened.value.id);
  const resolved=await request(url+base+'/resolve','POST',a.headers,{path:source});expect(resolved.value.document.id).toBe(opened.value.id);
  const preview=await request(url+base+'/preview','POST',a.headers,{path:source});expect(preview.status).toBe(200);
  expect((await request(url+preview.value.downloadUrl,'GET',a.headers)).status).toBe(200);
  expect((await request(url+opened.value.downloadUrl,'GET',a.headers)).status).toBe(200);
  expect((await request(url+opened.value.downloadUrl,'GET',remote)).status).toBe(401);
});

it('downloads the original linked text file only through an authenticated, session-scoped preview',async()=>{
  const {url,remote,pair,dir}=await fixture();const phone=await pair();
  const thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
  const base=`/api/uw/codex/sessions/${thread}/documents`,name='手机接通说明.txt';
  const path=join(dir,name),text='中文接通说明\n<script>只作为文件内容</script>\n';
  writeFileSync(path,text);
  expect((await request(url+base+'/preview','POST',{...remote,'Content-Type':'application/json'},{path})).status).toBe(401);
  expect((await request(url+base+'/preview','POST',{...remote,'Content-Type':'application/json'},{url:'https://example.com/file.txt'})).status).toBe(401);
  const preview=await request(url+base+'/preview','POST',phone.headers,{path});
  expect(preview.status).toBe(200);
  expect(preview.value).toMatchObject({name,kind:'file',pageCount:0,threadId:thread,sourcePath:''});
  const textUrl=`${base}/previews/${preview.value.id}/text?revision=0`;
  const read=await request(url+textUrl,'GET',phone.headers);expect(read.status).toBe(200);expect(read.value).toMatchObject({text,kind:'txt',revision:0});
  expect((await request(url+textUrl,'GET',remote)).status).toBe(401);
  expect((await request(url+textUrl.replace(thread,other),'GET',phone.headers)).status).toBe(404);
  const download=await request(url+preview.value.originalDownloadUrl,'GET',phone.headers);
  expect(download.status).toBe(200);expect(download.text).toBe(text);
  expect(download.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  expect(download.headers['content-type']).toContain('application/octet-stream');
  expect(download.headers['x-content-type-options']).toBe('nosniff');
  expect((await request(url+preview.value.originalDownloadUrl,'GET',remote)).status).toBe(401);
  expect((await request(url+preview.value.originalDownloadUrl.replace(thread,other),'GET',phone.headers)).status).toBe(404);
  expect((await request(url+base,'GET',phone.headers)).value).toEqual({items:[]});
});


it('refreshes the trusted-device cookie on visits and bootstrap while logout clears it',async()=>{
  const {url,remote,pair}=await fixture();const a=await pair();
  for(const path of ['/api/mobile/access','/api/bootstrap']) {
    const result=await request(url+path,'GET',a.headers);
    expect(result.status).toBe(200);
    expect(result.headers['set-cookie']?.[0]).toContain(a.cookie+';');
    expect(result.headers['set-cookie']?.[0]).toContain('Max-Age=34560000');
    expect(result.headers['cache-control']).toBe('no-store');
  }
  const logout=await request(url+'/api/mobile/logout','POST',a.headers,{});
  expect(logout.headers['set-cookie']?.[0]).toContain('Max-Age=0');
  const denied=await request(url+'/api/mobile/access','GET',{...remote,Cookie:a.cookie});
  expect(denied.value.paired).toBe(false);
  expect(denied.headers['set-cookie']).toBeUndefined();
});

it('requires the paired device CSRF token before creating or composing a region',async()=>{
 const {url,remote,pair}=await fixture(),device=await pair('paint test');
 for(const path of ['/api/paint/regions','/api/paint/regions/11111111-1111-4111-8111-111111111111/compose']){
  expect((await request(url+path,'POST',{...remote,Cookie:device.cookie,'Content-Type':'application/json'},{})).status).toBe(403);
 }
});

it('replaces obsolete preview assets and closes access when disabled',async()=>{
 const {url,localUrl,remote,localWrite,pair,dir}=await fixture(undefined,{channel:'development',previewOrigin:'https://butler.example.test:8445'});const phone=await pair();
 const client=join(dir,'dist/client');mkdirSync(join(client,'assets'));
 const build=(buildId:string)=>{writeFileSync(join(client,'build-info.json'),JSON.stringify({format:1,application:'mac-butler',version:'0.1.0',buildId,builtAt:'2026-10-15T00:00:00.000Z',revision:null,apiVersion:1}));writeFileSync(join(client,'index.html'),`<script src="/assets/${buildId}.js"></script>`);writeFileSync(join(client,'assets',buildId+'.js'),buildId);};
 build('one');expect((await request(localUrl+'/api/developer/releases','POST',localWrite,{})).status).toBe(201);
 await request(localUrl+'/api/developer/selection','POST',localWrite,{buildId:'one'});
 await request(localUrl+'/api/developer/enabled','POST',localWrite,{enabled:true});
 const page=await request(url+'/_developer-preview/r/one/','GET',remote);expect(page.text).toContain('/_developer-preview/r/one/assets/one.js');
 build('two');expect((await request(localUrl+'/api/developer/latest','POST',localWrite,{})).status).toBe(200);
 expect((await request(url+'/_developer-preview/r/one/assets/one.js','GET',remote)).status).toBe(404);
 expect((await request(url+'/_developer-preview/r/one/','GET',remote)).status).toBe(302);
 expect((await request(url+'/_developer-preview/r/one/assets/missing.js','GET',remote)).status).toBe(404);
 const live=new WebSocket(url.replace('http','ws')+'/events',{headers:{...phone.headers,'X-Butler-Preview':'1'}});
 await new Promise<void>((resolve,reject)=>{live.once('open',resolve);live.once('error',reject);});
 const closed=new Promise<void>(resolve=>live.once('close',()=>resolve()));
 await request(localUrl+'/api/developer/enabled','POST',localWrite,{enabled:false});await closed;
 expect((await request(url+'/_developer-preview/r/one/','GET',remote)).status).toBe(409);
 expect((await request(url+'/api/bootstrap','GET',{...phone.headers,'X-Butler-Preview':'1'})).status).toBe(409);
 const ws=new WebSocket(url.replace('http','ws')+'/events',{headers:{...phone.headers,'X-Butler-Preview':'1'}});
 const result=await new Promise<number>(resolve=>{ws.once('unexpected-response',(_req,res)=>{res.resume();resolve(res.statusCode!);});ws.once('open',()=>{ws.terminate();resolve(101);});ws.once('error',()=>resolve(0));});
 expect(result).toBe(403);
 expect((await request(url+'/api/bootstrap','GET',phone.headers)).status).toBe(200);
});

it('protects the mobile file library with pairing and device CSRF, and serves managed copies',async()=>{
 const {url,remote,pair,documents}=await fixture(),thread='11111111-1111-4111-8111-111111111111';
 await documents.openBytes(thread,Buffer.from('mobile library test'),'mobile-library.txt');
 const base=`/api/uw/codex/sessions/${thread}/documents/library`;
 expect((await request(url+base,'GET',remote)).status).toBe(401);
 expect((await request(url+base+'/add','POST',remote,{})).status).toBe(401);
 const phone=await pair('Library test'),listed=await request(url+base,'GET',phone.headers);
 expect(listed.status).toBe(200);expect(listed.value.items).toHaveLength(1);
 const body={id:listed.value.items[0].id};
 expect((await request(url+base+'/add','POST',{...remote,Cookie:phone.cookie,'Content-Type':'application/json'},body)).status).toBe(403);
 const added=await request(url+base+'/add','POST',phone.headers,body);expect(added.status).toBe(200);
 expect((await request(url+added.value.downloadUrl,'GET',phone.headers)).text).toBe('mobile library test');
});

it('opens newly imported files through paired history initialization without granting local administration',async()=>{
 const {url,remote,pair,dir}=await fixture(),thread='11111111-1111-4111-8111-111111111111';
 const path=join(dir,'example.docx');execFileSync(fixturePython,['-c','from docx import Document\nimport sys\nd=Document();d.add_paragraph("Public Word import");d.save(sys.argv[1])',path]);
 const phone=await pair('File history phone');
 const imported=await request(url+`/api/uw/codex/sessions/${thread}/documents/upload`,'POST',{...phone.headers,'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','X-File-Name':'example.docx'},readFileSync(path));
 expect(imported.status).toBe(200);const doc=imported.value;
 const base=`/api/uw/codex/sessions/${thread}/documents/${doc.id}/history`;
 expect((await request(url+base,'GET',remote)).status).toBe(401);
 const history=await request(url+base,'GET',phone.headers);expect(history.status).toBe(200);
 const version=history.value.currentVersionId;
 expect((await request(url+base+'/'+version,'GET',phone.headers)).value).toMatchObject({id:doc.id,historyVersionId:version});
 expect((await request(url+base+'/restore','POST',{...remote,Cookie:phone.cookie,'Content-Type':'application/json'},{})).status).toBe(403);
 expect((await request(url+base+'/restore','POST',phone.headers,{requestId:randomUUID(),expectedVersionId:version,targetVersionId:version,writeSource:false})).status).toBe(200);
 expect((await request(url+base+'/erase','POST',phone.headers,{})).status).toBe(403);
 expect((await request(url+'/api/public/admin','GET',phone.headers)).status).toBe(403);
},30000);

it.each(['plain','linked','pdf-marker'])('imports native DOCX with a real upload receipt without requiring page conversion (%s)',async variant=>{
 const {url,pair,dir,documents}=await fixture(undefined,undefined,false,true),thread='11111111-1111-4111-8111-111111111111',id=randomUUID(),path=join(dir,'native.docx');
 execFileSync(fixturePython,['-c',`from docx import Document
import sys,io,zipfile
d=Document();d.add_paragraph("Native receipt import");b=io.BytesIO();d.save(b)
with zipfile.ZipFile(b) as source,zipfile.ZipFile(sys.argv[1],"w",zipfile.ZIP_DEFLATED) as output:
 if sys.argv[2]=="pdf-marker":output.writestr("unused-preview.txt",b"%PDF-1.7 embedded marker",compress_type=zipfile.ZIP_STORED)
 for item in source.infolist():
  data=source.read(item.filename)
  if sys.argv[2]=="linked" and item.filename=="word/_rels/document.xml.rels":
   data=data.replace(b'</Relationships>',b'<Relationship Id="native-linked-image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://fixture.invalid/not-requested.png" TargetMode="External"/></Relationships>')
  output.writestr(item,data)
`,path,variant]);
 const bytes=readFileSync(path),phone=await pair('Native document phone');
 const response=await request(url+`/api/uw/codex/sessions/${thread}/documents/upload`,'POST',{...phone.headers,'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','X-File-Name':'native.docx','X-Butler-Request-Id':id,'X-Butler-Upload-Id':id},bytes);
 expect(response.status,JSON.stringify(response.value)).toBe(200);expect(response.value).toMatchObject({name:'native.docx',kind:'file',pageCount:0});
 expect((await documents.download(thread,response.value.id)).bytes).toEqual(bytes);
 const receipt=await request(url+'/api/mutation-receipts/'+id,'GET',phone.headers);expect(receipt.status).toBe(200);expect(receipt.value.id).toBe(response.value.id);
 expect((await documents.list(thread)).items).toHaveLength(1);
 const secondRead=await request(url+'/api/mutation-receipts/'+id,'GET',phone.headers);expect(secondRead.status).toBe(200);expect((await documents.list(thread)).items).toHaveLength(1);
},30000);

it('requires pairing and CSRF for dismiss mutations and forwards authenticated requests to an old host',async()=>{
  const {url,remote,pair}=await fixture();
  const path='/api/apps/codex/sessions/01999999-1111-7111-8111-111111111111/interactions/dismiss',body={requestIds:['async:one']};
  expect((await request(url+path,'POST',{...remote,'Content-Type':'application/json'},body)).status).toBe(401);
  const paired=await pair();const {['X-Butler-Token']:_csrf,...withoutCsrf}=paired.headers;
  expect((await request(url+path,'POST',withoutCsrf,body)).status).toBe(403);
  // Fixture deliberately has no controls port; 503 confirms authenticated policy forwarding.
  expect((await request(url+path,'POST',paired.headers,body)).status).toBe(503);
});

it('keeps negotiated interactions reads within the existing paired public policy',async()=>{
  const {url,remote,pair}=await fixture();
  const path='/api/apps/codex/sessions/01999999-1111-7111-8111-111111111111/interactions?capabilities=question-ignore-v1';
  expect((await request(url+path,'GET',remote)).status).toBe(401);
  const paired=await pair();const {['X-Butler-Token']:_csrf,...readHeaders}=paired.headers;
  // The old fixture host lacks controls; reaching 503 proves the query preserves allowed read policy.
  expect((await request(url+path,'GET',readHeaders)).status).toBe(503);
  expect((await request(url+path,'POST',paired.headers,{})).status).toBe(403);
});

it('protects real notification routes with pairing, Origin and per-phone CSRF and serves an uncached worker at a stable path',async()=>{
 const {url,remote,pair,access,notifications}=await fixture(undefined,undefined,true),one=await pair('one'),two=await pair('two'),deviceId=randomUUID(),key=createECDH('prime256v1');key.generateKeys();
 const path='/api/notifications',subscription={endpoint:'https://web.push.apple.com/'+randomUUID(),keys:{p256dh:key.getPublicKey().toString('base64url'),auth:Buffer.alloc(16,1).toString('base64url')}};
 expect((await request(url+path+'?deviceId='+deviceId,'GET',remote)).status).toBe(401);
 const body={deviceId,subscription,basePath:''};
 expect((await request(url+path+'/subscribe','POST',{...one.headers,'X-Butler-Token':two.csrf},body)).status).toBe(403);
 expect((await request(url+path+'/subscribe','POST',{...one.headers,Origin:'https://evil.invalid'},body)).status).toBe(403);
 expect((await request(url+path+'/subscribe','POST',one.headers,body)).status).toBe(200);
 expect((await request(url+path+'?deviceId='+deviceId,'GET',two.headers)).value.subscribed).toBe(false);
 expect((await request(url+path+'/subscribe','POST',two.headers,{...body,deviceId:randomUUID()})).status).toBe(409);
 const worker=await request(url+'/notification-worker.js','GET',remote);expect(worker.status).toBe(200);expect(worker.headers['content-type']).toContain('javascript');expect(worker.headers['cache-control']).toBe('no-cache');expect(worker.text).toContain("addEventListener('push'");
 const owner='public:'+access.getSession(one.cookie)!.id;expect(notifications!.store.status(owner,deviceId).subscribed).toBe(true);access.revoke(access.getSession(one.cookie)!.id);
 expect((await request(url+path+'?deviceId='+deviceId,'GET',one.headers)).status).toBe(401);
});

it('uploads Session-bound chat files and prepares immutable inputs over a paired computer route',async()=>{
 const {url,localUrl,localWrite,pair,source,documents,dir}=await fixture(undefined,undefined,false,true,true),phone=await pair('Session phone'),thread='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const uploadId=randomUUID(),png=readFileSync(source),sha256=(await import('node:crypto')).createHash('sha256').update(png).digest('hex');
 const created=await request(url+'/api/upload-transfers','POST',phone.headers,{id:uploadId,kind:'codex-images',threadId:thread,name:'source.png',mime:'image/png',size:png.length,sha256});expect(created.status,JSON.stringify(created.value)).toBe(201);
 const chunk=await request(url+`/api/upload-transfers/${uploadId}/chunks/0`,'PUT',{...phone.headers,'Content-Type':'application/octet-stream','X-Butler-Chunk-SHA256':sha256},png);expect(chunk.status).toBe(200);
 const completed=await request(url+`/api/upload-transfers/${uploadId}/complete`,'POST',phone.headers,{});expect(completed.status,JSON.stringify(completed.value)).toBe(200);const image={value:completed.value.attachment};
 const fileId=randomUUID(),document=await request(url+`/api/uw/codex/sessions/${thread}/documents/upload?membership=deferred`,'POST',{...phone.headers,'Content-Type':'application/octet-stream','X-File-Name':'chat.docx','X-Butler-Request-Id':fileId,'X-Butler-Upload-Id':fileId},Buffer.from('native source'));
 expect(document.status,JSON.stringify(document.value)).toBe(200);expect(document.value.sourcePath).toBe(join(realpathSync(dir),'sessions',thread,'chat-files','chat.docx'));expect((await documents.list(thread)).items).toEqual([]);
 const base=url+`/api/uw/codex/sessions/${thread}/documents/inputs`,body={requestId:randomUUID(),messageRequestId:randomUUID(),imageIds:[image.value.id],documentIds:[document.value.id]};
 const prepared=await request(base,'POST',{...phone.headers,'X-Butler-Request-Id':body.requestId},body);expect(prepared.status,JSON.stringify(prepared.value)).toBe(200);
 writeFileSync(document.value.sourcePath,'after save');expect(readFileSync(prepared.value.files[0].path,'utf8')).toBe('native source');expect((await request(base+'/'+body.requestId,'GET',phone.headers)).value).toEqual(prepared.value);
 expect((await request(localUrl+`/api/upload-receipts/${uploadId}?kind=codex-images&threadId=${other}`,'GET',localWrite)).status).toBe(409);
 expect(readFileSync(join(dir,'sessions',thread,'chat-files','source.png'))).toEqual(readFileSync(source));
});

it('shares file grouping across paired devices while requiring pairing and CSRF for writes',async()=>{
 const {url,remote,pair}=await fixture(),a=await pair('First phone'),b=await pair('Second phone'),path='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/manager/preferences';
 expect((await request(url+path,'GET',remote)).status).toBe(401);
 expect((await request(url+path,'GET',a.headers)).value).toEqual({revision:0,grouping:'apps'});
 expect((await request(url+path,'POST',{...remote,Cookie:a.cookie,'Content-Type':'application/json'},{revision:0,grouping:'types'})).status).toBe(403);
 expect((await request(url+path,'POST',a.headers,{revision:0,grouping:'types'})).value).toEqual({revision:1,grouping:'types'});
 expect((await request(url+path.replace('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'),'GET',b.headers)).value).toEqual({revision:1,grouping:'types'});
 expect((await request(url+path,'POST',b.headers,{revision:0,grouping:'all'})).status).toBe(409);
});

it('exposes only paired page links and rejects public browser commands',async()=>{
 const {url,remote,pair}=await fixture(undefined,undefined,false,true),path='/api/browser/human';
 expect((await request(url+path,'GET',remote)).status).toBe(401);
 const a=await pair('Human handoff');
 // This fixture intentionally has no runtime: 503 proves routing reached the
 // guarded human handler, instead of being silently denied by the allowlist.
 expect((await request(url+path,'GET',a.headers)).status).toBe(503);
 for(const name of ['claim','client','release']){
  expect((await request(url+path+'/'+name,'POST',{...a.headers,'X-Butler-Token':''},{})).status).toBe(403);
 }
 const claim={id:randomUUID(),clientId:randomUUID(),requestId:randomUUID()};
 expect((await request(url+path+'/claim','POST',a.headers,claim)).status).toBe(403);
 expect((await request(url+path+'/open','POST',a.headers,{})).status).toBe(403);
});
