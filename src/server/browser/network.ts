import {isPublicAddress,syntheticAddress} from './uplink-dns.js';
export {isPublicAddress} from './uplink-dns.js';
import {lookup} from 'node:dns/promises';
import {isIP, connect, type Socket} from 'node:net';
import {createServer, request as httpRequest, type IncomingMessage, type RequestOptions} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {randomBytes} from 'node:crypto';
import {BrowserUpstream,type BrowserLookup} from './upstream.js';

export function browserError(message:string,status=400):Error&{status:number}{return Object.assign(new Error(message),{status});}
export interface ValidatedTarget {url:URL;address:string;family:number}
export class BrowserNetworkPolicy {
  private readonly testOrigins:Set<string>;
  private readonly upstream?:BrowserUpstream;
  private readonly resolve:BrowserLookup;
  private readonly syntheticResolver?:BrowserUpstream;
  private readonly syntheticLookup?:BrowserLookup;
  constructor(allowTestOrigins:string[]=[],options:{upstreamProxy?:string|null;lookup?:BrowserLookup;syntheticDns?:true|BrowserLookup;timeoutMs?:number}={}){
    this.testOrigins=new Set(allowTestOrigins.map(value=>new URL(value).origin));
    if(options.upstreamProxy)this.upstream=new BrowserUpstream(options.upstreamProxy,options.timeoutMs);
    if(options.syntheticDns&&!this.upstream){
      if(typeof options.syntheticDns==='function')this.syntheticLookup=options.syntheticDns;
      else{
        this.syntheticResolver=new BrowserUpstream(null,options.timeoutMs);
        this.syntheticLookup=this.syntheticResolver.lookup;
      }
    }
    this.resolve=options.lookup??this.upstream?.lookup??(host=>lookup(host,{all:true,verbatim:true}));
  }
  close():void {this.upstream?.close();this.syntheticResolver?.close();}
  cancelPending():void {this.upstream?.cancelPending();this.syntheticResolver?.cancelPending();}
  async request(target:ValidatedTarget,options:RequestOptions={}):Promise<ReturnType<typeof httpRequest>>{
    return this.upstream?this.upstream.request(target.url,target.address,options):pinnedRequest(target,options);
  }
  async connect(target:ValidatedTarget,signal?:AbortSignal):Promise<Socket>{
    const port=Number(target.url.port)||(target.url.protocol==='http:'?80:443);
    if(this.upstream)return this.upstream.connect(target.address,port,signal);
    return new Promise((resolve,reject)=>{
      const socket=connect({host:target.address,port,family:target.family,signal});
      socket.once('connect',()=>resolve(socket));socket.once('error',reject);
      socket.setTimeout(10000,()=>socket.destroy(new Error('网页连接超时。')));
    });
  }
  async validate(value:string,signal?:AbortSignal):Promise<ValidatedTarget>{
    signal?.throwIfAborted();
    let url:URL;try{url=new URL(value);}catch{throw browserError('请输入有效的公网 HTTP(S) 地址。');}
    if(!['http:','https:'].includes(url.protocol))throw browserError('仅支持公网 HTTP(S) 地址。');
    if(url.username||url.password)throw browserError('不允许在地址中包含用户名或密码。');
    const host=url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'').toLowerCase();
    const test=this.testOrigins.has(url.origin);
    if(!test&&(host==='localhost'||host==='metadata.google.internal'||/\.(localhost|local|internal|home|lan|onion)$/.test(host)))throw browserError('网页助手不能访问本机、内网或元数据服务。');
    let addresses:Array<{address:string;family:number}>;
    try{
      const literal=isIP(host);
      addresses=literal?[{address:host,family:literal}]:await this.resolve(host,signal);
      if(this.syntheticLookup&&!test&&!literal&&host.includes('.')&&!host.endsWith('.arpa')&&addresses.length&&addresses.every(syntheticAddress)){
        addresses=await this.syntheticLookup(host,signal,url.protocol==='https:'&&(!url.port||url.port==='443'));
      }
    }
    catch{throw browserError('无法解析网站的公网地址。',502);}
    if(!addresses.length||(!test&&addresses.some(({address})=>!isPublicAddress(address))))throw browserError('目标地址不是公网地址，已阻止访问本机、内网或元数据服务。');
    // Prefer IPv4 when available: macOS may resolve AAAA first without a usable IPv6 route.
    const selected=addresses.find(candidate=>candidate.family===4)??addresses[0];
    return {url,address:selected.address,family:selected.family};
  }
}

/** A request pinned to an already validated address, with TLS hostname verification intact. */
export function pinnedRequest(target:ValidatedTarget,options:RequestOptions={}):ReturnType<typeof httpRequest>{
  const {url,address,family}=target;
  return (url.protocol==='https:'?httpsRequest:httpRequest)(url,{
    ...options,agent:false,lookup:((_host:string,options:{all?:boolean},callback:(error:null,result:unknown,family?:number)=>void)=>options.all?callback(null,[{address,family}]):callback(null,address,family)) as RequestOptions['lookup'],
  });
}

export async function getPinnedResponse(policy:BrowserNetworkPolicy,url:string,headers:Record<string,string>,signal?:AbortSignal):Promise<IncomingMessage>{
  signal?.throwIfAborted();
  const target=await new Promise<ValidatedTarget>((resolve,reject)=>{
    const abort=()=>reject(signal?.reason??browserError('下载已取消。',499));
    signal?.addEventListener('abort',abort,{once:true});
    policy.validate(url,signal).then(resolve,reject).finally(()=>signal?.removeEventListener('abort',abort));
  });
  signal?.throwIfAborted();
  const request=await policy.request(target,{method:'GET',headers,timeout:30000,signal});
  return new Promise((resolve,reject)=>{
    request.on('response',response=>{response.on('error',()=>{});resolve(response);});request.on('error',reject);
    request.on('timeout',()=>request.destroy(new Error('下载超时，请稍后重新尝试。')));request.end();
  });
}

/** Pins Chromium's connections too: checking route URLs alone cannot prevent DNS rebinding. */
export async function createBrowserProxy(policy:BrowserNetworkPolicy):Promise<{server:string;username:string;password:string;close:()=>Promise<void>}>{
  const username='butler',password=randomBytes(24).toString('hex');
  const auth=`Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const sockets=new Set<Socket>();
  const server=createServer(async(req,res)=>{
    if(req.headers['proxy-authorization']!==auth){res.writeHead(407,{'Proxy-Authenticate':'Basic realm="Butler"'});res.end();return;}
    const controller=new AbortController();res.once('close',()=>controller.abort());
    try{
      const target=await policy.validate(req.url??'',controller.signal);
      const headers:Record<string,string|string[]|undefined>={...req.headers,host:target.url.host};delete headers['proxy-authorization'];delete headers['proxy-connection'];
      const upstream=await policy.request(target,{method:req.method,headers,timeout:30000,signal:controller.signal});
      upstream.on('response',response=>{response.on('error',()=>res.destroy());res.writeHead(response.statusCode??502,response.headers);response.pipe(res);});
      upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});
      upstream.on('timeout',()=>upstream.destroy());req.on('aborted',()=>upstream.destroy());req.pipe(upstream);
    }catch{res.writeHead(403);res.end('Public network destinations only.');}
  });
  server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>socket.destroy());socket.on('close',()=>sockets.delete(socket));});
  server.on('connect',async(req,client,head)=>{
    if(req.headers['proxy-authorization']!==auth){client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Butler"\r\n\r\n');return;}
    const controller=new AbortController();client.once('close',()=>controller.abort());
    try{
      const target=await policy.validate(`https://${req.url}`,controller.signal);
      const upstream=await policy.connect(target,controller.signal);
      sockets.add(upstream);upstream.on('close',()=>sockets.delete(upstream));
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream);upstream.pipe(client);
      upstream.setTimeout(60000,()=>upstream.destroy());
      upstream.on('error',()=>client.destroy());client.on('error',()=>upstream.destroy());client.on('close',()=>upstream.destroy());
    }catch{client.end('HTTP/1.1 403 Forbidden\r\n\r\n');}
  });
  server.on('clientError',(_error,socket)=>socket.destroy());
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  return {server:`http://127.0.0.1:${(server.address() as {port:number}).port}`,username,password,close:async()=>{
    policy.cancelPending();
    for(const socket of sockets)socket.destroy();
    await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  }};
}
