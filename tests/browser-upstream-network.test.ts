import {afterEach,describe,expect,it} from 'vitest';
import {createServer,request} from 'node:http';
import {type Socket} from 'node:net';
import {TLSSocket,createSecureContext} from 'node:tls';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BrowserNetworkPolicy,createBrowserProxy,getPinnedResponse} from '../src/server/browser/network.js';
import {browserUpstreamFromEnv} from '../src/server/browser/upstream.js';
import {desktopNetworkSettings} from '../src/server/desktop-network.js';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function fixture(onConnect:(authority:string,headers:Record<string,unknown>,socket:Socket)=>void){
  const server=createServer();const sockets=new Set<Socket>();
  server.on('connection',socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});});
  server.on('connect',(req,socket)=>onConnect(req.url!,req.headers,socket as Socket));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  cleanups.push(async()=>{for(const socket of sockets)socket.destroy();await new Promise<void>(r=>server.close(()=>r()));});
  return `http://127.0.0.1:${(server.address() as {port:number}).port}`;
}
async function body(response:Awaited<ReturnType<typeof getPinnedResponse>>){let text='';for await(const chunk of response)text+=chunk;return text;}
const publicLookup=async()=>[{address:'93.184.216.34',family:4}];

describe('browser trusted upstream proxy',()=>{
  it('routes connected browser streams through the Linux desktop proxy without changing the host environment',async()=>{
    const authorities:string[]=[];
    const proxy=await fixture((authority,_headers,socket)=>{authorities.push(authority);socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');});
    const settings:Record<string,string>={
      'org.gnome.system.proxy.mode':'manual','org.gnome.system.proxy.use-same-proxy':'true',
      'org.gnome.system.proxy.http.host':'localhost','org.gnome.system.proxy.http.port':new URL(proxy).port,
    };
    const env={NO_PROXY:'localhost'};
    const {codexEnv,browserUpstream}=await desktopNetworkSettings(env,'linux',async(schema,key)=>settings[schema+'.'+key]??'');
    expect(env).toEqual({NO_PROXY:'localhost'});
    expect(codexEnv.HTTPS_PROXY).toBe(proxy.replace('127.0.0.1','localhost'));
    expect(browserUpstream).toBe(proxy+'/');
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:browserUpstream,lookup:publicLookup});
    try{
      const socket=await policy.connect(await policy.validate('https://search.example/'));
      socket.destroy();
      await expect(policy.validate('https://127.0.0.1/')).rejects.toThrow(/公网地址/);
      expect(authorities).toEqual(['93.184.216.34:443']);
    }finally{policy.close();}
  });
  it('respects explicit proxy settings and only accepts local manual Linux desktop proxies',async()=>{
    const settings:Record<string,string>={
      'org.gnome.system.proxy.mode':'manual','org.gnome.system.proxy.use-same-proxy':'false',
      'org.gnome.system.proxy.https.host':'::1','org.gnome.system.proxy.https.port':'8042',
    };
    const read=async(schema:string,key:string)=>settings[schema+'.'+key]??'';
    expect((await desktopNetworkSettings({},'linux',read)).browserUpstream).toBe('http://[::1]:8042/');
    expect((await desktopNetworkSettings({HTTPS_PROXY:'http://127.0.0.1:8020'},'linux',read)).browserUpstream).toBe('http://127.0.0.1:8020/');
    expect((await desktopNetworkSettings({HTTPS_PROXY:'http://proxy.example:8020'},'linux',read)).browserUpstream).toBeUndefined();
    for(const [key,value] of [['mode','none'],['mode','auto'],['host','proxy.example'],['port','65536']]){
      const setting=async(schema:string,field:string)=>field===key?value:read(schema,field);
      expect((await desktopNetworkSettings({},'linux',setting)).browserUpstream).toBeUndefined();
    }
    expect((await desktopNetworkSettings({},'linux',async()=>{throw Error('unavailable');})).browserUpstream).toBeUndefined();
  });
  it('uses the scheme default port for raw native browser streams',async()=>{
    const authorities:string[]=[];
    const upstream=await fixture((authority,_headers,socket)=>{authorities.push(authority);socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');});
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:upstream,lookup:publicLookup});
    for(const url of ['http://plain.example:80/','https://secure.example:443/']){
      const socket=await policy.connect(await policy.validate(url));socket.destroy();
    }
    policy.close();expect(authorities).toEqual(['93.184.216.34:80','93.184.216.34:443']);
  });
  it('uses only loopback HTTP environment proxies without inheriting unrelated system routing',()=>{
    expect(browserUpstreamFromEnv({HTTPS_PROXY:'http://127.0.0.1:7898'})).toBe('http://127.0.0.1:7898/');
    expect(browserUpstreamFromEnv({HTTPS_PROXY:'http://localhost:7898'})).toBe('http://127.0.0.1:7898/');
    expect(browserUpstreamFromEnv({HTTPS_PROXY:'http://untrusted.example:8080'})).toBeUndefined();
    expect(browserUpstreamFromEnv({HTTPS_PROXY:'socks5://127.0.0.1:7898'})).toBeUndefined();
    expect(browserUpstreamFromEnv({})).toBeUndefined();
  });
  it('pins the target IP through CONNECT and keeps upstream credentials out of the origin request',async()=>{
    let authority='',proxyAuth='',originRequest='';
    const proxy=await fixture((path,headers,socket)=>{
      authority=path;proxyAuth=String(headers['proxy-authorization']);socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.once('data',data=>{originRequest=data.toString();socket.end('HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\npinned');});
    });
    const configured=proxy.replace('http://','http://upstream:secret@');
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:configured,lookup:publicLookup});
    const response=await getPinnedResponse(policy,'http://dns-rebinding.example/page',{});
    expect(await body(response)).toBe('pinned');expect(authority).toBe('93.184.216.34:80');
    expect(proxyAuth).toBe('Basic dXBzdHJlYW06c2VjcmV0');
    expect(originRequest).toContain('Host: dns-rebinding.example');expect(originRequest.toLowerCase()).not.toContain('proxy-authorization');expect(originRequest).not.toContain('secret');
  });
  it('rejects mixed public/private DNS answers before contacting the upstream',async()=>{
    let connections=0;const proxy=await fixture((_p,_h,s)=>{connections++;s.destroy();});
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:proxy,lookup:async()=>[{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]});
    await expect(getPinnedResponse(policy,'https://mixed.example/',{})).rejects.toMatchObject({status:400});expect(connections).toBe(0);
  });
  it('fails closed on DNS failure and blocks private literal destinations',async()=>{
    let connections=0;const proxy=await fixture((_p,_h,s)=>{connections++;s.destroy();});
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:proxy,lookup:async()=>{throw new Error('DNS failed');}});
    await expect(getPinnedResponse(policy,'https://failed.example/',{})).rejects.toMatchObject({status:502});
    await expect(getPinnedResponse(policy,'https://169.254.169.254/',{})).rejects.toMatchObject({status:400});expect(connections).toBe(0);
  });
  it('cancels an upstream CONNECT that never responds',async()=>{
    let connected!:()=>void;const ready=new Promise<void>(resolve=>connected=resolve);
    const proxy=await fixture(()=>connected());const controller=new AbortController();
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:proxy,lookup:publicLookup});
    const result=getPinnedResponse(policy,'http://cancel.example/',{},controller.signal);const rejected=expect(result).rejects.toThrow();
    await ready;controller.abort();await rejected;
  });
  it('reuses authenticated DNS TLS connections across different website domains',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'browser-dns-pool-'));cleanups.push(()=>rm(dir,{recursive:true,force:true}));
    const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=cloudflare-dns.com'],{stdio:'ignore'});
    const secureContext=createSecureContext({key:await readFile(key),cert:await readFile(cert)});let connections=0,queries=0;
    const dns=createServer((req,res)=>{queries++;const type=Number(new URL(req.url!,'https://cloudflare-dns.com').searchParams.get('type'));res.setHeader('Content-Type','application/dns-json');res.end(JSON.stringify({Status:0,Answer:[{type,data:type===1?'8.8.8.8':'2606:4700:4700::1111'}]}));});
    const upstream=await fixture((authority,_headers,socket)=>{expect(authority).toBe('1.1.1.1:443');connections++;socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');const tls=new TLSSocket(socket,{isServer:true,secureContext});tls.on('error',()=>tls.destroy());dns.emit('connection',tls);});
    const script=`import{BrowserUpstream}from './src/server/browser/upstream.ts';const u=new BrowserUpstream(process.argv[1]);try{for(const h of ['one.example','two.example','three.example'])await u.lookup(h);}finally{u.close();}`;
    const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',script,upstream],{env:{...process.env,NODE_EXTRA_CA_CERTS:cert},stdio:['ignore','ignore','pipe']});let errors='';child.stderr.on('data',d=>errors+=d);
    const [code]=await once(child,'exit');expect(code,errors).toBe(0);expect(queries).toBe(6);expect(connections).toBe(2);dns.closeAllConnections();
  });
  it('bounds stalled DoH lookup and bootstraps without machine DNS',async()=>{
    const destinations:string[]=[];const proxy=await fixture(authority=>{destinations.push(authority);});
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:proxy,timeoutMs:40});
    await expect(policy.validate('https://lookup.example/')).rejects.toMatchObject({status:502});
    expect(destinations).toEqual(['1.1.1.1:443','1.1.1.1:443']);policy.close();
  });
  it('bounds stalled target CONNECT and rejects upstream refusal',async()=>{
    const stalled=await fixture(()=>{});const policy=new BrowserNetworkPolicy([],{upstreamProxy:stalled,lookup:publicLookup,timeoutMs:40});
    await expect(getPinnedResponse(policy,'http://timeout.example/',{})).rejects.toThrow(/超时/);
    const refused=await fixture((_p,_h,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    await expect(getPinnedResponse(new BrowserNetworkPolicy([],{upstreamProxy:refused,lookup:publicLookup}),'http://refused.example/',{})).rejects.toThrow(/拒绝/);
  });
  it('preserves TLS certificate verification through an upstream tunnel',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'browser-tls-'));
    cleanups.push(()=>rm(dir,{recursive:true,force:true}));
    const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=secure.example'],{stdio:'ignore'});
    const secureContext=createSecureContext({key:await readFile(key),cert:await readFile(cert)});
    const proxy=await fixture((_p,_h,socket)=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      const tls=new TLSSocket(socket,{isServer:true,secureContext});tls.on('error',()=>tls.destroy());
      tls.on('data',()=>tls.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n'));
    });
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:proxy,lookup:publicLookup});
    await expect(getPinnedResponse(policy,'https://secure.example/',{})).rejects.toMatchObject({code:'DEPTH_ZERO_SELF_SIGNED_CERT'});
  });
  it('closing the browser proxy cancels pending upstream connections',async()=>{
    let connected!:()=>void;const ready=new Promise<void>(resolve=>connected=resolve);
    const upstream=await fixture(()=>connected());const policy=new BrowserNetworkPolicy([],{upstreamProxy:upstream,lookup:publicLookup});
    const proxy=await createBrowserProxy(policy);cleanups.push(proxy.close);
    const result=getPinnedResponse(policy,'http://close.example/',{});const rejected=expect(result).rejects.toThrow();
    await ready;await proxy.close();await rejected;cleanups.pop();
  });
  it('a closed policy cannot reopen the upstream',async()=>{
    let connections=0;const proxy=await fixture((_p,_h,s)=>{connections++;s.end('HTTP/1.1 403 Forbidden\r\n\r\n');});
    const policy=new BrowserNetworkPolicy([],{upstreamProxy:proxy,lookup:publicLookup});policy.close();
    await expect(getPinnedResponse(policy,'http://closed.example/',{})).rejects.toThrow(/关闭/);expect(connections).toBe(0);
  });
  it('disconnecting an HTTP browser request cancels its pending tunnel',async()=>{
    let connected!:()=>void,disconnected!:()=>void;const ready=new Promise<void>(r=>connected=r);const ended=new Promise<void>(r=>disconnected=r);
    const upstream=await fixture((_p,_h,s)=>{s.once('end',()=>{s.end();disconnected();});connected();});
    const proxy=await createBrowserProxy(new BrowserNetworkPolicy([],{upstreamProxy:upstream,lookup:publicLookup}));cleanups.push(proxy.close);
    const client=request(proxy.server,{path:'http://abandoned.example/',headers:{'Proxy-Authorization':`Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`}});
    client.on('error',()=>{});client.end();await ready;client.destroy();
    await Promise.race([ended,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Tunnel was not cancelled')),200))]);
  });
});
