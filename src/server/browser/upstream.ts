import {Agent as HttpAgent,request as httpRequest,type ClientRequest,type IncomingMessage,type OutgoingHttpHeaders,type RequestOptions} from 'node:http';
import {Agent as HttpsAgent,request as httpsRequest} from 'node:https';
import {confirmUplinkHttps,isPublicAddress,networkDnsServers,resolveOnNetwork} from './uplink-dns.js';
import {isIP,type Socket} from 'node:net';
import {connect as tlsConnect} from 'node:tls';
import {execFileSync} from 'node:child_process';

export interface BrowserAddress {address:string;family:number}
export type BrowserLookup=(hostname:string,signal?:AbortSignal,https?:boolean)=>Promise<BrowserAddress[]>;

/** Only an explicitly configured local HTTP proxy is trusted to carry browser traffic. */
function localProxy(value:string):URL {
  const url=new URL(value);const host=url.hostname.replace(/^\[|\]$/g,'');
  if(url.protocol!=='http:'||!['127.0.0.1','::1','localhost'].includes(host)||url.pathname!=='/'||url.search||url.hash)throw new Error('网页上游代理必须是本机 HTTP 代理。');
  if(host==='localhost')url.hostname='127.0.0.1';
  return url;
}
export function browserUpstreamFromEnv(env:NodeJS.ProcessEnv=process.env):string|undefined {
  const value=env.HTTPS_PROXY||env.https_proxy||env.HTTP_PROXY||env.http_proxy||env.ALL_PROXY||env.all_proxy;
  if(!value)return undefined;
  try{return localProxy(value).href;}catch{return undefined;}
}

/** Human browsing follows a user-configured loopback HTTP system proxy on Mac.
 * Destinations are still resolved through the pinned upstream and checked as public.
 */
export function humanBrowserUpstream(options:{env?:NodeJS.ProcessEnv;platform?:NodeJS.Platform;readSystem?:()=>string}={}):string|undefined {
  const env=options.env??process.env,keys=['HTTPS_PROXY','https_proxy','HTTP_PROXY','http_proxy','ALL_PROXY','all_proxy'];
  if(keys.some(key=>!!env[key]))return browserUpstreamFromEnv(env);
  if((options.platform??process.platform)!=='darwin')return undefined;
  try{
    const output=options.readSystem?.()??execFileSync('/usr/sbin/scutil',['--proxy'],{encoding:'utf8',timeout:1500,maxBuffer:65536});
    const values=new Map<string,string>();let depth=0;
    for(const line of output.split('\n')){if(depth===1){const field=line.match(/^\s*(HTTPSEnable|HTTPSProxy|HTTPSPort|HTTPEnable|HTTPProxy|HTTPPort)\s*:\s*(\S+)\s*$/);if(field)values.set(field[1],field[2]);}depth+=(line.match(/\{/g)?.length??0)-(line.match(/\}/g)?.length??0);}
    for(const prefix of ['HTTPS','HTTP']){
      if(values.get(prefix+'Enable')!=='1')continue;
      const host=values.get(prefix+'Proxy'),port=Number(values.get(prefix+'Port'));
      if(!host||!['127.0.0.1','::1','localhost'].includes(host)||!Number.isInteger(port)||port<1||port>65535)continue;
      return localProxy(`http://${host==='::1'?'[::1]':host}:${port}`).href;
    }
  }catch{/* A missing or unsupported system proxy never broadens destination access. */}
  return undefined;
}

/** The proxy receives only checked IPs. TLS still authenticates the original hostname. */
export class BrowserUpstream {
  private readonly proxy?:URL;
  private readonly pending=new Set<ClientRequest>();
  private readonly dnsAgent=new HttpsAgent({keepAlive:true,maxSockets:4,maxFreeSockets:2});
  private readonly sockets=new Set<Socket>();
  private readonly cache=new Map<string,{expires:number;addresses:BrowserAddress[]}>();
  private readonly confirmations=new Map<string,{ok:boolean;expires:number}>();
  private readonly lookups=new Map<string,{promise:Promise<BrowserAddress[]>;abort:AbortController;users:number}>();
  private lifetime=new AbortController();
  private closed=false;
  constructor(value:string|null,private readonly timeoutMs=10000,private readonly networkServers=networkDnsServers,private readonly confirmHttps=confirmUplinkHttps){
    if(value===null){
      // Resolve synthetic TUN answers on the host without configuring an HTTP proxy.
      this.dnsAgent.createConnection=()=>tlsConnect({host:'1.1.1.1',port:443,servername:'cloudflare-dns.com'});
      return;
    }
    this.proxy=localProxy(value);
    // Pool only the fixed, certificate-verified DNS endpoint. Website sockets
    // remain individually pinned and never borrow these connections.
    this.dnsAgent.createConnection=(_options,callback)=>{
      void this.connect('1.1.1.1',443,this.lifetime.signal).then(socket=>{
        callback!(null,tlsConnect({socket,servername:'cloudflare-dns.com'}));
      },error=>callback!(error,null as unknown as Socket));
      return undefined as unknown as Socket;
    };
  }
  cancelPending():void {
    this.dnsAgent.destroy();this.lifetime.abort(new Error('网页代理已关闭。'));this.lifetime=new AbortController();
    for(const request of this.pending)request.destroy(new Error('网页代理已关闭。'));for(const socket of this.sockets)socket.destroy();this.cache.clear();this.lookups.clear();this.confirmations.clear();
  }
  close():void {this.closed=true;this.cancelPending();}
  private scope(signal?:AbortSignal):AbortSignal {
    if(this.closed)throw new Error('网页代理已关闭。');
    const combined=signal?AbortSignal.any([signal,this.lifetime.signal]):this.lifetime.signal;combined.throwIfAborted();return combined;
  }
  async connect(address:string,port:number,signal?:AbortSignal):Promise<Socket>{
    signal=this.scope(signal);
    if(!isIP(address))throw new Error('上游代理连接必须固定到已校验的 IP 地址。');
    const proxy=this.proxy;
    if(!proxy)throw new Error('此解析器仅连接公共 DNS。');
    return new Promise((resolve,reject)=>{
      const authority=`${isIP(address)===6?`[${address}]`:address}:${port}`;
      const headers:Record<string,string>={host:authority};
      if(proxy.username||proxy.password)headers['Proxy-Authorization']=`Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}`;
      const request=httpRequest({hostname:proxy.hostname.replace(/^\[|\]$/g,''),port:proxy.port||80,method:'CONNECT',path:authority,headers,agent:false,signal});
      this.pending.add(request);
      const timer=setTimeout(()=>request.destroy(new Error('网页上游代理连接超时。')),this.timeoutMs);timer.unref();
      const cleanup=()=>{clearTimeout(timer);this.pending.delete(request);};
      request.once('error',error=>{cleanup();reject(error);});
      request.once('connect',(response,socket,head)=>{
        cleanup();
        if(response.statusCode!==200){socket.destroy();reject(new Error('网页上游代理拒绝连接。'));return;}
        this.sockets.add(socket);socket.on('error',()=>{});
        const abort=()=>socket.destroy(signal?.reason instanceof Error?signal.reason:new Error('网页请求已取消。'));
        socket.once('close',()=>{this.sockets.delete(socket);signal?.removeEventListener('abort',abort);});
        signal?.addEventListener('abort',abort,{once:true});
        if(signal?.aborted){abort();reject(signal.reason);return;}
        if(head.length)socket.unshift(head);resolve(socket);
      });
      request.end();
    });
  }
  async request(url:URL,address:string,options:RequestOptions={}):Promise<ClientRequest>{
    const signal=this.scope(options.signal);
    if(url.origin==='https://cloudflare-dns.com'&&url.pathname==='/dns-query'&&address==='1.1.1.1'&&options.method==='GET'){
      const request=httpsRequest(url,{...options,agent:this.dnsAgent,signal});
      this.pending.add(request);request.once('close',()=>this.pending.delete(request));return request;
    }
    const socket=await this.connect(address,Number(url.port)||(url.protocol==='https:'?443:80),signal);
    if(signal.aborted){socket.destroy();signal.throwIfAborted();}
    const hostname=url.hostname.replace(/^\[|\]$/g,'');
    const agent=url.protocol==='https:'?new HttpsAgent({keepAlive:false}):new HttpAgent({keepAlive:false});
    agent.createConnection=()=>url.protocol==='https:'?tlsConnect({socket,host:hostname,servername:isIP(hostname)?undefined:hostname}):socket;
    const headers:OutgoingHttpHeaders={...options.headers} as OutgoingHttpHeaders;
    for(const key of Object.keys(headers))if(/^proxy-(authorization|connection)$/i.test(key))delete headers[key];
    const request=(url.protocol==='https:'?httpsRequest:httpRequest)(url,{...options,headers,agent,signal});
    this.pending.add(request);request.once('close',()=>{this.pending.delete(request);agent.destroy();});
    request.once('error',()=>socket.destroy());return request;
  }
  readonly lookup:BrowserLookup=async(hostname,signal,https=true)=>{
    signal=this.scope(signal);signal.throwIfAborted();const cached=this.cache.get(hostname);
    if(this.proxy&&cached&&cached.expires>Date.now())return cached.addresses;
    const key=this.proxy||https?hostname:'http:'+hostname;
    let entry=this.lookups.get(key);
    if(!entry){
      const abort=new AbortController();
      entry={abort,users:0,promise:this.resolvePublic(hostname,abort.signal,https)};
      this.lookups.set(key,entry);
      const pending=entry;
      void entry.promise.finally(()=>{if(this.lookups.get(key)===pending)this.lookups.delete(key);}).catch(()=>{});
    }
    const pending=entry;pending.users++;
    return new Promise<BrowserAddress[]>((resolve,reject)=>{
      let done=false;
      const finish=(error:unknown,addresses?:BrowserAddress[])=>{
        if(done)return;done=true;signal.removeEventListener('abort',cancel);pending.users--;
        if(!pending.users){if(this.lookups.get(key)===pending)this.lookups.delete(key);pending.abort.abort();}
        if(error)reject(error);else resolve(addresses!);
      };
      const cancel=()=>finish(signal.reason??new Error('网页请求已取消。'));
      signal.addEventListener('abort',cancel,{once:true});
      pending.promise.then(addresses=>finish(null,addresses),error=>finish(error));
      if(signal.aborted)cancel();
    });
  };
  private async verifiedLocation(host:string,addresses:BrowserAddress[],signal:AbortSignal):Promise<BrowserAddress[]|undefined>{
    const address=addresses.find(a=>a.family===4)??addresses[0];
    const key=host+'|'+address.address;
    let entry=this.confirmations.get(key);
    if(!entry||entry.expires<=Date.now()){
      const ok=await this.confirmHttps(host,address.address,signal);
      signal.throwIfAborted();
      entry={ok,expires:Date.now()+(ok?60000:10000)};
      if(this.confirmations.size>=256)this.confirmations.delete(this.confirmations.keys().next().value!);
      this.confirmations.set(key,entry);
    }
    return entry.ok?[address]:undefined;
  }
  private async resolvePublic(hostname:string,signal:AbortSignal,https:boolean):Promise<BrowserAddress[]>{
    const group=new AbortController();const combined=AbortSignal.any([this.scope(signal),AbortSignal.timeout(this.timeoutMs),group.signal]);
    try{
    if(!this.proxy){
      const local=await resolveOnNetwork(hostname,await this.networkServers(),combined);
      if(local){
        // The policy must see negative and private answers intact. Never
        // contact one of their addresses or retry them with another resolver.
        if(!local.length||local.some(answer=>!isPublicAddress(answer.address)))return local;
        if(https){
          const verified=await this.verifiedLocation(hostname,local,combined);
          if(verified)return verified;
        }
      }
      const cached=this.cache.get(hostname);
      if(cached&&cached.expires>Date.now())return cached.addresses;
    }
    const answers=await Promise.all([1,28].map(async type=>{
      const started=Date.now();
      // A literal bootstrap address avoids the machine's DNS entirely. HTTPS verifies cloudflare-dns.com.
      const url=new URL('https://cloudflare-dns.com/dns-query');url.searchParams.set('name',hostname);url.searchParams.set('type',String(type));
      const request=await this.request(url,'1.1.1.1',{method:'GET',headers:{accept:'application/dns-json'},signal:combined});
      const response=await new Promise<IncomingMessage>((resolve,reject)=>{request.once('response',resolve);request.once('error',reject);request.end();});
      if(response.statusCode!==200){response.destroy();throw new Error('公共 DNS 查询失败。');}
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of response){size+=chunk.length;if(size>65536){response.destroy();throw new Error('公共 DNS 响应过大。');}chunks.push(Buffer.from(chunk));}
      const data=JSON.parse(Buffer.concat(chunks).toString()) as {Status?:number;Answer?:Array<{type:number;data:string;TTL?:number}>};
      if(data.Status!==0)throw new Error('公共 DNS 查询失败。');
      // Respect the shortest answer/CNAME lifetime (and HTTP cache age), with
      // a five-minute ceiling. A missing TTL keeps the conservative old default.
      const records=data.Answer??[],age=Number(response.headers?.age??0);
      const ttl=Math.min(300,...records.map(answer=>answer.TTL===undefined?30:Number.isFinite(answer.TTL)&&answer.TTL>=0?answer.TTL:0));
      const seconds=Math.max(0,(records.length?ttl:30)-(Number.isFinite(age)&&age>=0?age:0));
      const addresses=records.filter(answer=>answer.type===1||answer.type===28).map(answer=>{
        const family=answer.type===1?4:6;if(isIP(answer.data)!==family)throw new Error('公共 DNS 返回了无效地址。');
        return {address:answer.data,family};
      });
      return {addresses,expires:started+seconds*1000};
    }));
    combined.throwIfAborted();const addresses=answers.flatMap(answer=>answer.addresses);if(!addresses.length)throw new Error('公共 DNS 未返回地址。');
    if(this.cache.size>=256)this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(hostname,{expires:Math.min(...answers.map(answer=>answer.expires)),addresses});return addresses;
    }finally{group.abort();}
  }
}
