import {afterEach,expect,it} from 'vitest';
import {createServer,request,type IncomingMessage,type ServerResponse} from 'node:http';
import {Readable} from 'node:stream';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {chromium} from 'playwright-core';
import {isolateBrowserLabPort} from './helpers/browser-lab-port';
import {createBrowserLabSessions} from '../src/server/browser-lab/sessions';
import {startBrowserLabProxy} from '../src/server/browser-lab/proxy';
import type {BrowserLabOwner} from '../src/server/browser-lab/types';

let proxyPort=0;
const origin='https://124.222.223.85:8449',headers={Host:new URL(origin).host,Origin:origin};
const owner:BrowserLabOwner={kind:'local'};const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
// Node's fetch intentionally rewrites Host. Exercise the actual relay boundary
// with an HTTP request that carries the public Host, as the cloud relay does.
function relayRequest(path:string,options:{method?:string;headers?:Record<string,string>;body?:string}={}):Promise<Response>{
 return new Promise((resolve,reject)=>{const req=request({hostname:'127.0.0.1',port:proxyPort,path,method:options.method??'GET',headers:options.headers,agent:false},res=>{
  const responseHeaders=new Headers();for(const [key,value] of Object.entries(res.headers))if(value!==undefined)for(const item of Array.isArray(value)?value:[value])responseHeaders.append(key,item);
  resolve(new Response(Readable.toWeb(res) as ReadableStream,{status:res.statusCode,headers:responseHeaders}));
 });req.once('error',reject);req.end(options.body);});
}
async function fixture(unsafeViewer=false){
 const restorePort=isolateBrowserLabPort(port=>{proxyPort=port;});cleanups.push(async()=>restorePort());
 let valid=true;const seen:{url:string;cookie?:string;authorization?:string;body:string}[]=[];
 const sockets=new Set<WebSocket>(),wss=new WebSocketServer({noServer:true});
 const backend=createServer(async(req:IncomingMessage,res:ServerResponse)=>{
  let body='';for await(const part of req)body+=part.toString();seen.push({url:req.url!,cookie:req.headers.cookie,authorization:req.headers.authorization,body});
  if(req.url==='/gate'){if(body!=='password=server-only-password'){res.writeHead(401).end();return;}res.writeHead(302,{'Set-Cookie':['__Host-mirror-access=access-secret; Path=/; HttpOnly; Secure','__Host-mirror-session=driver-secret; Path=/; HttpOnly; Secure','not-allowed=discard; Path=/'],'Location':'/'}).end();return;}
  if(req.url==='/unsafe-document'){res.writeHead(200,{'Content-Type':'text/html','Content-Security-Policy':"script-src 'unsafe-inline'",'X-Frame-Options':'SAMEORIGIN'}).end('<p>Untrusted source document</p>');return;}
  if(req.url==='/slow'){res.writeHead(200,{'Content-Type':'text/plain'});res.write('start');return;}
  res.writeHead(200,{'Content-Type':'text/plain','Content-Security-Policy':unsafeViewer?"script-src 'self' 'unsafe-inline'":"default-src 'self'; script-src 'nonce-testnonce'; script-src-attr 'none'; worker-src 'none'",'Set-Cookie':'upstream-private=never-return'}).end('viewer content');
 });
 backend.on('upgrade',(req,socket,head)=>wss.handleUpgrade(req,socket,head,ws=>{sockets.add(ws);ws.on('close',()=>sockets.delete(ws));ws.on('message',(data,binary)=>ws.send(data,{binary}));}));
 await new Promise<void>(resolve=>backend.listen(0,'127.0.0.1',resolve));const address=backend.address() as {port:number};
 cleanups.push(async()=>{for(const ws of sockets)ws.terminate();backend.closeAllConnections();await new Promise<void>(resolve=>backend.close(()=>resolve()));await new Promise<void>(resolve=>wss.close(()=>resolve()));});
 const assertOwner=()=>{if(!valid)throw Error('revoked');},sessions=createBrowserLabSessions({assertOwner});
 const proxy=await startBrowserLabProxy({sessions,upstreamUrl:`http://127.0.0.1:${address.port}`,upstreamPassword:'server-only-password',assertOwner});
 cleanups.push(async()=>{sessions.close();await proxy.close();});
 const claimed=sessions.claim(sessions.issue(owner).ticket),cookie=claimed.cookie.split(';')[0];
 return {seen,sessions,cookie,revoke(){valid=false;sessions.closeInvalid();},get:(path:string,more:Record<string,string>={})=>relayRequest(path,{headers:{...headers,Cookie:cookie,...more}})};
}
it('filtersButlerCookiesAcrossPorts and never returns upstream private cookies',async()=>{
 const f=await fixture(),r=await f.get('/__butler_lab/viewer',{Cookie:`__Host-butler-session=private-other-port; ${f.cookie}; launch=secret; __Host-mirror-access=forged`,Authorization:'Bearer should-not-pass'});
 expect(r.status).toBe(200);expect(await r.text()).toBe('viewer content');expect(r.headers.get('set-cookie')).toBeNull();expect(r.headers.get('cache-control')).toBe('no-store');
 const actual=f.seen.find(x=>x.url==='/')!;expect(actual.cookie).toBe('__Host-mirror-access=access-secret; __Host-mirror-session=driver-secret');expect(actual.authorization).toBeUndefined();expect(actual.body).toBe('');
});
async function upgrade(cookie?:string,requestOrigin=origin){
 const ws=new WebSocket(`ws://127.0.0.1:${proxyPort}/ws`,{headers:{...headers,Origin:requestOrigin,...(cookie?{Cookie:cookie}:{})}});ws.on('error',()=>{});
 return await new Promise<number>(resolve=>{ws.once('unexpected-response',(_req,res)=>{const status=res.statusCode??0;res.resume();ws.terminate();resolve(status);});ws.once('open',()=>{ws.close();resolve(101);});});
}
it('rejectsForeignOriginAndUnauthorizedUpgrade and forbids debug/absolute paths',async()=>{
 const f=await fixture();expect((await f.get('/assets/main.js',{Origin:'https://evil.example'})).status).toBe(403);
 expect((await relayRequest('/assets/main.js',{headers})).status).toBe(401);
 expect(await upgrade()).toBe(401);expect(await upgrade(f.cookie,'https://evil.example')).toBe(403);
 for(const path of ['/__e2e/targets','/json/version','/gate','/%5f_e2e/targets','http://evil.example/','//evil.example/','/%252e%252e/gate','/a/../gate','/ws%00'])expect((await f.get(path)).status).toBe(403);
 expect((await f.get('/assets/main.js',{Host:'evil.example'})).status).toBe(403);expect(f.seen).toEqual([]);
});
it('revocationClosesHttpAndWs immediately and prevents further assets',async()=>{
 const f=await fixture(),ws=new WebSocket(`ws://127.0.0.1:${proxyPort}/ws`,{headers:{...headers,Cookie:f.cookie}});ws.on('error',()=>{});await once(ws,'open');
 ws.send('hello');expect((await once(ws,'message'))[0].toString()).toBe('hello');const closed=once(ws,'close');
 const response=await f.get('/slow'),reader=response.body!.getReader();expect((await reader.read()).value?.length).toBe(5);const aborted=reader.read();
 f.revoke();await expect(Promise.race([closed.then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),250))])).resolves.toBe(true);await expect(aborted).rejects.toThrow();
 expect((await f.get('/assets/main.js')).status).toBe(401);
});
it('claimRefreshDoesNotReuseTicket and doesNotForwardRawCredentials',async()=>{
 const f=await fixture(),ticket=f.sessions.issue(owner).ticket;
 const claim=()=>relayRequest('/__butler_lab/claim',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({ticket})});
 const first=await claim();expect(first.status).toBe(200);expect(await first.json()).toEqual({ok:true});expect(first.headers.get('set-cookie')).toMatch(/^__Host-butler-browser-lab=/);expect((await claim()).status).toBe(401);
 const root=await relayRequest('/',{headers});expect(root.status).toBe(200);const html=await root.text();expect(html).not.toContain('server-only-password');expect(html).not.toContain(ticket);
 expect(f.seen).toEqual([]);
});
it('clears the fragment before claim completes and refreshes without redeeming it again',async()=>{
 const f=await fixture(),browser=await chromium.launch({channel:'chrome',headless:true});cleanups.push(()=>browser.close());const page=await browser.newPage();
 let release!:()=>void,started!:()=>void,claims=0;const gate=new Promise<void>(resolve=>{release=resolve;}),claimed=new Promise<void>(resolve=>{started=resolve;});
 await page.route(`${origin}/**`,async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.pathname==='/__butler_lab/claim'){claims++;started();await gate;}
  try{const response=await relayRequest(url.pathname+url.search,{method:req.method(),headers:{...req.headers(),Host:new URL(origin).host},body:req.postData()??undefined});await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});}
  catch{await route.abort().catch(()=>{});}
 });
 try{
  await page.goto(`${origin}/#launch=${f.sessions.issue(owner).ticket}`);await claimed;expect(new URL(page.url()).hash).toBe('');release();
  await page.waitForURL(`${origin}/__butler_lab/viewer`);expect(await page.locator('body').innerText()).toBe('viewer content');
  await page.reload();await page.goto(origin+'/');await page.waitForURL(`${origin}/__butler_lab/viewer`);expect(claims).toBe(1);
 }finally{release();}
});

it('forces inert document policy on untrusted resource navigations and rejects a viewer with unsafe script policy',async()=>{
 const f=await fixture(true);
 const resource=await f.get('/unsafe-document');
 expect(resource.status).toBe(200);
 expect(resource.headers.get('content-security-policy')).toContain("sandbox allow-same-origin");
 expect(resource.headers.get('content-security-policy')).toContain("script-src 'none'");
 expect(resource.headers.get('content-security-policy')).not.toContain("script-src 'unsafe-inline'");
 expect((await f.get('/__butler_lab/viewer')).status).toBe(502);
});
