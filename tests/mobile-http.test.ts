import { createServer,request as httpRequest,type Server } from 'node:http';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket,WebSocketServer } from 'ws';
import { afterEach,expect,it,vi } from 'vitest';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import { MobileAccess } from '../src/server/mobile-access.js';
import { authorizeEvents,mobileSocketRegistry } from '../src/server/events.js';
import type { SessionDetail } from '../src/shared/types.js';
// Native HTTP deliberately preserves the proxy Host header; Node fetch rewrites it.
async function fetch(url:string,init:{method?:string;headers?:Record<string,string>;body?:string|Uint8Array}={}):Promise<Response>{
 return new Promise((resolve,reject)=>{const req=httpRequest(url,{method:init.method??'GET',headers:init.headers},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{const headers=new Headers();for(const [key,value] of Object.entries(res.headers)){if(Array.isArray(value))for(const part of value)headers.append(key,part);else if(value!==undefined)headers.set(key,value);}resolve(new Response(Buffer.concat(chunks),{status:res.statusCode!,headers}));});});req.on('error',reject);req.end(init.body);});
}
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const run of cleanup.splice(0))await run();});
async function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'mobile-http-')); const access=new MobileAccess({dataDir:dir});
 const imagePath=join(dir,'image.png');
 writeFileSync(imagePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64'));
 class ImageAdapter extends CodexAdapter { override async read():Promise<SessionDetail> { return {
  session:{id:'image-session',provider:'codex',capabilities:{read:true,send:false,interrupt:false}},
  items:[{id:'image-item',role:'user',kind:'userMessage',text:'图片',timestamp:null,imageSources:[{id:'image',name:'image.png',path:imagePath}]}],
 } as SessionDetail; } }
 access.configure({host:'butler.example.ts.net:8443',ownerLogin:'owner@example.test'});
 const store=new Store(join(dir,'state.sqlite'));const sends:unknown[]=[];
 const sockets=new WebSocketServer({noServer:true});const registry=mobileSocketRegistry(sockets,access);
 const app=createApp({store,adapter:new ImageAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:join(dir,'.local'),token:'csrf-fixture',credentialConfigured:false,mobileAccess:access,onMobileRevoke:()=>registry.closeInvalid(),runtime:{send:async input=>store.createTask(input).task,stop:async()=>{},close:async()=>{}},codexSync:{status:async()=>({state:'ready',canSend:true,reason:'fixture'}),list:()=>[],send:async(id,request)=>{sends.push({id,...request});return {id:'delivery',threadId:id,...request,status:'accepted',turnId:'original-turn',createdAt:'now',updatedAt:'now',error:null};}}});
 const server:Server=createServer(app);server.on('upgrade',(req,socket,head)=>{const auth=authorizeEvents(req,access,'csrf-fixture');if(!auth.allowed){socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}sockets.handleUpgrade(req,socket,head,ws=>{registry.track(ws,auth.sessionId);sockets.emit('connection',ws,req);});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const addr=server.address();if(!addr||typeof addr==='string')throw Error('address');const url=`http://127.0.0.1:${addr.port}`;
 cleanup.push(async()=>{for(const ws of sockets.clients)ws.terminate();sockets.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));store.close();rmSync(dir,{recursive:true,force:true});});
 const remote={Host:'butler.example.ts.net:8443','Tailscale-User-Login':'owner@example.test',Origin:'https://butler.example.ts.net:8443'};
 const localWrite={'Content-Type':'application/json','X-Butler-Token':'csrf-fixture'};
 async function pair(){const code=access.createCode().code;const r=await fetch(url+'/api/mobile/pair',{method:'POST',headers:{...remote,'Content-Type':'application/json'},body:JSON.stringify({code,deviceName:'Test iPhone'})});expect(r.status).toBe(200);return r.headers.get('set-cookie')!.split(';')[0];}
 return {access,store,sends,url,remote,localWrite,pair};
}
it('protects every private API and attachment before pairing and rejects proxy localhost downgrade',async()=>{
 const {url,remote}=await fixture();
 expect(await fetch(url+'/api/mobile/access',{headers:remote}).then(r=>r.json())).toEqual({mode:'remote',paired:false,enabled:true});
 for(const path of ['/api/bootstrap','/api/health','/api/attachments/unknown','/api/apps/codex/sidebar']){const r=await fetch(url+path,{headers:remote});expect(r.status).toBe(401);expect((await r.json()).code).toBe('PAIRING_REQUIRED');}
 expect((await fetch(url+'/api/bootstrap',{headers:{'Tailscale-User-Login':'owner@example.test'}})).status).toBe(403);
 expect((await fetch(url+'/api/mobile/admin',{headers:remote})).status).toBe(403);
 expect((await fetch(url+'/api/mobile/admin/code',{method:'POST',headers:{...remote,'X-Butler-Token':'csrf-fixture'}})).status).toBe(403);
});
it('requires current phone pairing for session image bytes, including normal image requests without Origin',async()=>{
 const {url,remote,pair,access}=await fixture();
 const {Origin:_origin,...imageHeaders}=remote;
 let path='';
 await vi.waitFor(async()=>{const detail=await fetch(url+'/api/sessions/image-session').then(r=>r.json());path=detail.items[0].images[0].url;expect(path).toMatch(/^\/api\/session-images\//);});
 expect((await fetch(url+path,{headers:imageHeaders})).status).toBe(401);
 const cookie=await pair();const headers={...imageHeaders,Cookie:cookie};
 const response=await fetch(url+path,{headers});
 expect(response.status).toBe(200);expect(response.headers.get('content-type')).toBe('image/png');
 access.revoke(access.listDevices()[0].id);
 expect((await fetch(url+path,{headers})).status).toBe(401);
});
it('only lets local authorized settings set or remove a reusable fixed code without revoking devices',async()=>{
 const {url,remote,localWrite,pair}=await fixture();
 const existingCookie=await pair();
 const path='/api/mobile/admin/fixed-code';const body=JSON.stringify({code:'527491'});
 expect((await fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json'},body})).status).toBe(403);
 expect((await fetch(url+path,{method:'POST',headers:{...remote,...localWrite,Cookie:existingCookie},body})).status).toBe(403);
 for(const code of ['12345','1234567','123456789','12abcd']){
  expect((await fetch(url+path,{method:'POST',headers:localWrite,body:JSON.stringify({code})})).status).toBe(400);
 }
 const set=await fetch(url+path,{method:'POST',headers:localWrite,body});
 expect(set.status).toBe(200);expect(await set.json()).toEqual({fixedCodeEnabled:true});
 const admin=await fetch(url+'/api/mobile/admin').then(r=>r.json());
 expect(admin.fixedCodeEnabled).toBe(true);expect(JSON.stringify(admin)).not.toContain('527491');
 for(let attempt=0;attempt<2;attempt++){
  const result=await fetch(url+'/api/mobile/pair',{method:'POST',headers:{...remote,'Content-Type':'application/json'},body});
  expect(result.status).toBe(200);expect(result.headers.get('set-cookie')).toContain('HttpOnly');
 }
 const remove=await fetch(url+path,{method:'POST',headers:localWrite,body:JSON.stringify({code:null})});
 expect(remove.status).toBe(200);expect(await remove.json()).toEqual({fixedCodeEnabled:false});
 expect((await fetch(url+'/api/mobile/pair',{method:'POST',headers:{...remote,'Content-Type':'application/json'},body})).status).toBe(410);
 expect((await fetch(url+'/api/bootstrap',{headers:{...remote,Cookie:existingCookie}})).status).toBe(200);
});
it('pairs, reuses original Codex sends, enforces CSRF/Origin, uploads attachments and revokes access',async()=>{
 const {url,remote,pair,localWrite,access,sends}=await fixture();const cookie=await pair();const headers={...remote,Cookie:cookie};
 const bootstrap=await fetch(url+'/api/bootstrap',{headers}).then(r=>r.json());expect(bootstrap.csrfToken).toBe('csrf-fixture');
 const id='01a0b831-0c89-7430-9ca1-c929a550d2b3';const request={requestId:'fe0a3b18-1476-4438-90d7-774689babdd2',text:'phone fixture'};
 expect((await fetch(`${url}/api/apps/codex/sessions/${id}/messages`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(request)})).status).toBe(403);
 const mutation={...headers,...localWrite};
 expect((await fetch(url+'/api/settings',{method:'POST',headers:{...mutation,Origin:'https://hostile.test'},body:JSON.stringify({model:'deepseek-v4-pro'})})).status).toBe(403);
 const noOrigin:Record<string,string>={...mutation};delete noOrigin.Origin;
 expect((await fetch(url+'/api/settings',{method:'POST',headers:noOrigin,body:JSON.stringify({model:'deepseek-v4-pro'})})).status).toBe(403);
 expect((await fetch(`${url}/api/apps/codex/sessions/${id}/messages`,{method:'POST',headers:mutation,body:JSON.stringify(request)})).status).toBe(202);expect(sends).toEqual([{id,...request}]);
 const uploaded=await fetch(url+'/api/attachments',{method:'POST',headers:{...headers,'X-Butler-Token':'csrf-fixture','Content-Type':'text/plain','X-File-Name':'fixture.txt'},body:'phone attachment'});expect(uploaded.status).toBe(201);const file=await uploaded.json();
 const downloaded=await fetch(url+`/api/attachments/${file.id}`,{headers});expect(downloaded.headers.get('cache-control')).toBe('no-store');expect(await downloaded.text()).toBe('phone attachment');
 const device=access.listDevices()[0];expect((await fetch(url+'/api/mobile/admin/revoke',{method:'POST',headers:localWrite,body:JSON.stringify({id:device.id})})).status).toBe(200);
 expect((await fetch(url+'/api/bootstrap',{headers})).status).toBe(401);
});
it('lets only a paired phone upload an image and send its ID to the selected Codex session',async()=>{
 const {url,remote,pair,localWrite,sends}=await fixture();
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64');
 const uploadHeaders={...remote,...localWrite,'Content-Type':'image/png','X-File-Name':'phone.png'};
 expect((await fetch(url+'/api/codex-images',{method:'POST',headers:uploadHeaders,body:bytes})).status).toBe(401);
 const cookie=await pair();const headers={...uploadHeaders,Cookie:cookie};
 const upload=await fetch(url+'/api/codex-images',{method:'POST',headers,body:bytes});
 expect(upload.status).toBe(201);const image=await upload.json();expect(image.path).toBeUndefined();
 expect((await fetch(url+image.url,{headers:{...remote,Cookie:cookie}})).status).toBe(200);
 const id='01a0b831-0c89-7430-9ca1-c929a550d2b3';
 const request={requestId:'fe0a3b18-1476-4438-90d7-774689babdd2',text:'',attachmentIds:[image.id]};
 expect((await fetch(url+`/api/apps/codex/sessions/${id}/messages`,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(request)})).status).toBe(202);
 expect(sends).toEqual([{id,...request}]);
});
it('requires JSON and exact Origin for pairing, consumes single-use codes',async()=>{
 const {url,remote,access}=await fixture();const code=access.createCode().code;
 expect((await fetch(url+'/api/mobile/pair',{method:'POST',headers:remote,body:JSON.stringify({code})})).status).toBe(415);
 const noOrigin:Record<string,string>={...remote,'Content-Type':'application/json'};delete noOrigin.Origin;
 expect((await fetch(url+'/api/mobile/pair',{method:'POST',headers:noOrigin,body:JSON.stringify({code})})).status).toBe(403);
 const headers={...remote,'Content-Type':'application/json'};const r=await fetch(url+'/api/mobile/pair',{method:'POST',headers,body:JSON.stringify({code})});expect(r.status).toBe(200);expect(r.headers.get('set-cookie')).toMatch(/Secure/);expect(r.headers.get('set-cookie')).toMatch(/HttpOnly/);expect(r.headers.get('set-cookie')).toMatch(/SameSite=Strict/);
 expect((await fetch(url+'/api/mobile/pair',{method:'POST',headers,body:JSON.stringify({code})})).status).not.toBe(200);
});
it('authenticates WebSocket upgrades and closes an existing stream immediately on revoke',async()=>{
 const {url,remote,pair,localWrite,access}=await fixture();const wsUrl=url.replace('http:','ws:')+'/events?token=csrf-fixture';
 const rejected=await new Promise<number>((resolve,reject)=>{const ws=new WebSocket(wsUrl,{headers:remote});ws.once('unexpected-response',(_req,res)=>{res.resume();resolve(res.statusCode!);});ws.once('open',()=>{ws.terminate();reject(Error('unauthenticated stream accepted'));});ws.once('error',()=>{});});expect(rejected).toBe(403);
 const cookie=await pair();const ws=new WebSocket(wsUrl,{headers:{...remote,Cookie:cookie}});await new Promise<void>((resolve,reject)=>{ws.once('open',()=>resolve());ws.once('error',reject);});
 const closed=new Promise<void>(resolve=>ws.once('close',()=>resolve()));
 await fetch(url+'/api/mobile/admin/revoke',{method:'POST',headers:localWrite,body:JSON.stringify({id:access.listDevices()[0].id})});await closed;expect(ws.readyState).toBe(WebSocket.CLOSED);
});

it('rejects malformed upgrade targets and unreadable auth state without throwing',async()=>{
 const {access,remote}=await fixture();
 const request={url:'//[/',socket:{remoteAddress:'127.0.0.1'},headers:remote} as unknown as import('node:http').IncomingMessage;
 expect(authorizeEvents(request,access,'csrf-fixture')).toEqual({allowed:false});
 request.url='/events?token=csrf-fixture';request.headers={host:remote.Host,origin:remote.Origin,'tailscale-user-login':remote['Tailscale-User-Login']};
 access.getSession=()=>{throw new Error('unavailable');};
 expect(authorizeEvents(request,access,'csrf-fixture')).toEqual({allowed:false});
});
