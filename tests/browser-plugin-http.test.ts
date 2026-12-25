import {afterEach,expect,it,vi} from 'vitest';
import {isolateBrowserLabPort} from './helpers/browser-lab-port';
import {createServer,request as httpRequest} from 'node:http';
import {mkdtempSync,symlinkSync,mkdirSync,writeFileSync,rmSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {DeveloperVersions} from '../src/server/developer-versions';
import {remoteContract} from '../src/shared/remote/registry';
import {createBrowserLabRuntime} from '../src/server/browser-lab/runtime';
import WebSocket from 'ws';
import type {BrowserLabRuntime,RuntimeManifest} from '../src/server/browser-lab/types';
import type {RuntimeState} from '../src/server/browser-lab/types';
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
let proxyPort=0;
const origin='https://butler.example.test',computerId='44444444-4444-4444-8444-444444444444';
async function fixture(channel:'development'|'stable'='development',actualRuntime?:BrowserLabRuntime){
 const restorePort=isolateBrowserLabPort(port=>{proxyPort=port;});cleanup.push(async()=>restorePort());
 const root=mkdtempSync(join(tmpdir(),'browser-lab-http-'));mkdirSync(join(root,'dist/client'),{recursive:true});mkdirSync(join(root,'dist/server'),{recursive:true});writeFileSync(join(root,'dist/client/index.html'),'<html>fixture</html>');
 const info={format:1,application:'mac-butler',version:'1.0.3',buildId:'browser-lab-fixture',builtAt:'2026-10-23T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1};
 writeFileSync(join(root,'dist/client/build-info.json'),JSON.stringify(info));writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify({...info,channel,tag:channel==='stable'?'v1.0.3':null}));writeFileSync(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath:`/computers/${computerId}`,secret:'s'.repeat(43)}),{mode:0o600});
 const versions=new DeveloperVersions({projectRoot:root,dataDir:root});if(channel==='development')versions.latest();
 const access=new PublicAccess({dataDir:root,origin,basePath:`/computers/${computerId}`}),store=new Store(join(root,'state.sqlite'));let state:RuntimeState='stopped';
 const runtime=actualRuntime??{status:async()=>state,start:vi.fn(async()=>{state='running';}),stop:vi.fn(async()=>{state='stopped';}),getUpstreamPassword:async()=>'server-password'};
 const pluginRuntime={status:vi.fn(async()=>({available:true,state:'ready' as const,origin:'https://browser.124-222-223-85.sslip.io:8449'})),issue:vi.fn(async()=>({url:'https://browser.124-222-223-85.sslip.io:8449/#launch='+'a'.repeat(43),expiresAt:new Date(Date.now()+60000).toISOString()})),revoke:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 const chromeStatus=vi.fn(()=>({tabs:[]}));const app=createApp({store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}},projectRoot:root,dataDir:root,credentialConfigured:false,token:'local-test-token',publicAccess:access,browserLabRuntime:runtime,browserPluginRuntime:pluginRuntime,chromeBrowser:{restore:async()=>{},list:chromeStatus} as any});
 const server=createPublicServer(app),local=createServer(app);for(const listener of [server,local])await new Promise<void>(resolve=>listener.listen(0,'127.0.0.1',resolve));
 cleanup.push(async()=>{await app.locals.browserLab.close();await app.locals.browserPlugin.close();for(const listener of [server,local]){listener.closeAllConnections();await new Promise<void>(resolve=>listener.close(()=>resolve()));}app.locals.closeUploadTransfers();await app.locals.wordProjection.close();store.close();rmSync(root,{recursive:true,force:true});});
 const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`,localUrl=`http://127.0.0.1:${(local.address() as {port:number}).port}`;
 const remote={Host:new URL(origin).host,Origin:origin,'Content-Type':'application/json','X-Butler-Preview':'1'};
 function pair(){const p=access.pair(access.createInvite().token,'Fixture phone');return {session:p.session,headers:{...remote,Cookie:publicSessionCookie(p.token).split(';')[0],'X-Butler-Token':p.session.csrfToken}};}
 return {app,root,url,localUrl,remote,runtime,pair,access,chromeStatus,pluginRuntime};
}
function request(url:string,method='GET',headers:Record<string,string>={},body?:unknown){return new Promise<{status:number;value:any;headers:import('node:http').IncomingHttpHeaders}>((resolve,reject)=>{const req=httpRequest(url,{method,headers,agent:false},res=>{let text='';res.on('data',part=>{text+=part;});res.once('end',()=>{let value:any;try{value=JSON.parse(text);}catch{}resolve({status:res.statusCode!,value,headers:res.headers});});res.once('error',reject);});req.once('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});}
it('new plugin requires paired development preview, CSRF, and empty request bodies',async()=>{
 const f=await fixture(),paired=f.pair();
 expect((await request(f.url+'/api/browser-plugin/status','GET',f.remote)).status).toBe(401);
 expect((await request(f.url+'/api/browser-plugin/open','POST',{...paired.headers,'X-Butler-Token':'wrong'},{})).status).toBe(403);
 expect((await request(f.url+'/api/browser-plugin/open','POST',{...paired.headers,'X-Butler-Preview':'0'},{})).status).toBe(403);
 expect((await request(f.url+'/api/browser-plugin/open','POST',paired.headers,{owner:'local'})).status).toBe(400);expect(f.pluginRuntime.issue).not.toHaveBeenCalled();
 const opened=await request(f.url+'/api/browser-plugin/open','POST',paired.headers,{});expect(opened.status).toBe(200);expect(opened.value.url).toContain('#launch=');expect(opened.headers['cache-control']).toContain('no-store');expect(f.runtime.start).not.toHaveBeenCalled();
 f.access.revoke(paired.session.id);f.app.locals.browserPlugin.closeInvalid();expect(f.pluginRuntime.revoke).toHaveBeenCalledOnce();
});
it('stable build cannot start the plugin',async()=>{const f=await fixture('stable'),p=f.pair();
 expect((await request(f.url+'/api/browser-plugin/open','POST',p.headers,{})).status).toBe(403);
 const {'X-Butler-Preview':_,...ordinary}=p.headers;
 expect((await request(f.url+'/api/browser-plugin/status','GET',ordinary)).value.available).toBe(false);expect((await request(f.url+'/api/browser-plugin/open','POST',ordinary,{})).status).toBe(403);expect(f.pluginRuntime.issue).not.toHaveBeenCalled();});
