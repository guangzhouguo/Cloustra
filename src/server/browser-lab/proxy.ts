import {createServer,request as httpRequest,type IncomingMessage,type ServerResponse} from 'node:http';
import type {Duplex} from 'node:stream';
import {randomBytes} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {LAB_ORIGIN,type BrowserLabSessions} from './sessions.js';
import {createUpstreamAuth} from './upstream-auth.js';
import type {BrowserLabOwner} from './types.js';

type Options={sessions:BrowserLabSessions;upstreamUrl:string;upstreamPassword:string;assertOwner:(owner:BrowserLabOwner)=>void;onSocket?:(socket:WebSocket,owner:BrowserLabOwner)=>void;origin?:string};
type Active={cookie:string|undefined;origin:string|undefined;close:()=>void};
const requestHeaders=['accept','accept-encoding','accept-language','content-type','content-length','range','if-none-match','if-modified-since'];
const responseHeaders=['content-type','content-length','content-encoding','etag','last-modified','accept-ranges','content-range','content-disposition','content-security-policy','cross-origin-opener-policy','cross-origin-resource-policy','x-frame-options'];
// Source resources may be navigated as documents. Never accept their CSP as authority.
const inertDocumentPolicy="sandbox allow-same-origin; default-src 'none'; script-src 'none'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'self'";
function trustedViewerPolicy(value:string|string[]|undefined){
 if(typeof value!=='string')return false;
 const directives=value.split(';').map(x=>x.trim()).filter(Boolean);
 const script=directives.filter(x=>/^script-src(?:\s|$)/.test(x));
 return script.length===1&&/^script-src 'nonce-[A-Za-z0-9+/_=-]+'$/.test(script[0])&&directives.includes("script-src-attr 'none'")&&directives.includes("worker-src 'none'");
}
const fail=(status:number)=>Object.assign(Error(status===403?'此试验入口不允许该请求。':'请从已配对的云舱重新打开此试验。'),{status});
function safePath(raw:string|undefined){
 if(!raw||!raw.startsWith('/')||raw.startsWith('//')||/[\\\r\n\0]/.test(raw))throw fail(403);
 let path:string;try{path=decodeURIComponent(raw.split('?')[0]);}catch{throw fail(403);}
 if(path.includes('%')||/[\\\r\n\0]/.test(path)||path.split('/').some(part=>part==='.'||part==='..')||/^\/(?:__e2e|json|devtools|debug|gate|join)(?:\/|$)/i.test(path))throw fail(403);
 return path;
}
function respond(res:ServerResponse,status:number,value:unknown){if(res.destroyed)return;res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'});res.end(JSON.stringify(value));}
function bootstrap(res:ServerResponse){
 const nonce=randomBytes(16).toString('base64');
 res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','content-security-policy':`default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,'x-content-type-options':'nosniff'});
 res.end(`<!doctype html><html lang="zh"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DOM 浏览器（试验）</title><p id="status">正在验证试验连接…</p><script nonce="${nonce}">const launch=new URLSearchParams(location.hash.slice(1)).get('launch');history.replaceState(null,'',location.pathname);(async()=>{const response=launch?await fetch('/__butler_lab/claim',{method:'POST',headers:{'content-type':'application/json'},credentials:'same-origin',body:JSON.stringify({ticket:launch})}):await fetch('/__butler_lab/session',{credentials:'same-origin'});if(!response.ok)throw Error();location.replace('/__butler_lab/viewer');})().catch(()=>{document.getElementById('status').textContent='请返回已配对的云舱，重新点击“打开 DOM 浏览器（试验）”。';});</script></html>`);
}
export async function startBrowserLabProxy(options:Options):Promise<{close():Promise<void>}>{
 const {sessions,assertOwner}=options,origin=options.origin??LAB_ORIGIN,publicHost=new URL(origin).host,upstream=new URL(options.upstreamUrl);
 if(upstream.protocol!=='http:'||upstream.hostname!=='127.0.0.1'||upstream.username||upstream.password||upstream.pathname!=='/'||upstream.search||upstream.hash)throw Error('试验网关必须为固定回环地址');
 const auth=createUpstreamAuth(upstream,options.upstreamPassword),active=new Set<Active>(),wss=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:16*1024*1024});
 let closed=false;
 function boundary(req:IncomingMessage,mutation=false){
  if(req.headers.host!==publicHost)throw fail(403);
  if(req.headers.origin!==undefined&&req.headers.origin!==origin)throw fail(403);
  if(mutation&&req.headers.origin!==origin)throw fail(403);
  return safePath(req.url);
 }
 function authorized(req:IncomingMessage){const owner=sessions.authorize(req.headers.cookie,req.headers.origin);assertOwner(owner);return owner;}
 function invalidate(){for(const item of active){try{const owner=sessions.authorize(item.cookie,item.origin);assertOwner(owner);}catch{item.close();}}}
 const unsubscribe=sessions.onInvalidation(invalidate),timer=setInterval(()=>sessions.closeInvalid(),1000);timer.unref();
 const server=createServer((req,res)=>{void handle(req,res).catch(error=>respond(res,(error as {status?:number}).status??502,{error:(error as {status?:number}).status?(error as Error).message:'试验网关暂不可用，请从云舱重新打开。'}));});
 async function handle(req:IncomingMessage,res:ServerResponse){
  const path=boundary(req,!['GET','HEAD'].includes(req.method??''));if(closed)throw fail(401);
  if(path==='/'&&req.method==='GET'){bootstrap(res);return;}
  if(path==='/__butler_lab/claim'){
   if(req.method!=='POST'||req.headers['content-type']!=='application/json')throw fail(403);
   let raw='';for await(const chunk of req){raw+=chunk.toString();if(Buffer.byteLength(raw)>1024)throw fail(403);}
   let body:{ticket?:unknown};try{body=JSON.parse(raw);}catch{throw fail(403);}
   if(!body||Object.keys(body).length!==1||typeof body.ticket!=='string')throw fail(403);
   const claimed=sessions.claim(body.ticket);res.setHeader('set-cookie',claimed.cookie);respond(res,200,{ok:true});return;
  }
  authorized(req);
  if(path==='/__butler_lab/session'){if(req.method!=='GET')throw fail(403);respond(res,200,{ok:true});return;}
  if(path.startsWith('/__butler_lab/')&&path!=='/__butler_lab/viewer')throw fail(403);
  const item:Active={cookie:req.headers.cookie,origin:req.headers.origin,close:()=>res.destroy()};active.add(item);res.once('close',()=>active.delete(item));
  try{
   const cookie=await auth.cookie();authorized(req);if(res.destroyed||closed)return;
   const headers:Record<string,string>={cookie};for(const name of requestHeaders){const value=req.headers[name];if(typeof value==='string')headers[name]=value;}
   const url=new URL(path==='/__butler_lab/viewer'?'/':req.url!,upstream);
   const outgoing=httpRequest(url,{method:req.method,headers},reply=>{
    if(reply.statusCode===401||reply.statusCode===403||reply.headers.location==='/gate'){auth.clear();reply.resume();respond(res,401,{error:'试验网关授权已失效，请从云舱重新打开。'});return;}
    const response:Record<string,string|string[]>={'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'};
    for(const name of responseHeaders){const value=reply.headers[name];if(value!==undefined)response[name]=value;}
    if(path==='/__butler_lab/viewer'){
     if(!trustedViewerPolicy(reply.headers['content-security-policy'])){reply.resume();respond(res,502,{error:'试验查看器隔离策略无效，请更新独立模块。'});return;}
    }else response['content-security-policy']=inertDocumentPolicy;
    if(reply.headers.location){try{safePath(reply.headers.location);response.location=reply.headers.location;}catch{reply.resume();respond(res,502,{error:'试验网关返回了无效跳转。'});return;}}
    res.writeHead(reply.statusCode??502,response);reply.pipe(res);reply.once('error',()=>res.destroy());
   });
   item.close=()=>{outgoing.destroy();res.destroy();};res.once('close',()=>outgoing.destroy());req.once('aborted',()=>outgoing.destroy());
   outgoing.once('error',()=>{if(res.headersSent)res.destroy();else respond(res,502,{error:'试验连接中断，请从云舱重新打开。'});});req.pipe(outgoing);
  }catch(error){active.delete(item);throw error;}
 }
 function rejectUpgrade(socket:Duplex,status:number){socket.end(`HTTP/1.1 ${status} ${status===403?'Forbidden':'Unauthorized'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);}
 server.on('upgrade',(req,socket,head)=>{void (async()=>{
  boundary(req,true);if(safePath(req.url)!=='/ws'||closed)throw fail(403);const owner=authorized(req),cookie=await auth.cookie();authorized(req);
  if(socket.destroyed)return;
  const target=new URL('/ws',upstream);target.protocol='ws:';
  const remote=new WebSocket(target,{headers:{Cookie:cookie,Origin:upstream.origin},perMessageDeflate:false,maxPayload:16*1024*1024,handshakeTimeout:5000});
  const item:Active={cookie:req.headers.cookie,origin:req.headers.origin,close:()=>{remote.terminate();socket.destroy();}};active.add(item);
  const cleanup=()=>active.delete(item);socket.once('close',()=>{remote.terminate();cleanup();});remote.on('error',()=>{socket.destroy();cleanup();});
  remote.once('open',()=>{
   try{authorized(req);if(closed||socket.destroyed){item.close();return;}}catch{item.close();return;}
   wss.handleUpgrade(req,socket,head,client=>{
    item.close=()=>{client.terminate();remote.terminate();};client.on('error',()=>remote.terminate());client.once('close',()=>{remote.terminate();cleanup();});remote.once('close',()=>{client.close();cleanup();});
    client.on('message',(data,binary)=>{try{authorized(req);if(remote.readyState===WebSocket.OPEN)remote.send(data,{binary});}catch{item.close();}});
    remote.on('message',(data,binary)=>{try{authorized(req);if(client.readyState===WebSocket.OPEN)client.send(data,{binary});}catch{item.close();}});
    options.onSocket?.(client,owner);
   });
  });
 })().catch(error=>rejectUpgrade(socket,(error as {status?:number}).status??401));});
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(4383,'127.0.0.1',resolve);});}catch(error){clearInterval(timer);unsubscribe();wss.close();throw error;}
 return {async close(){if(closed)return;closed=true;clearInterval(timer);unsubscribe();for(const item of active)item.close();active.clear();auth.clear();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await new Promise<void>(resolve=>wss.close(()=>resolve()));}};
}
