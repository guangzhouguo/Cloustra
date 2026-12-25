import {randomBytes} from 'node:crypto';
import {Agent,createServer,request} from 'node:http';

const versionPrefix=/^\/\d+\.\d+(?:\.\d+)*(?:[-.][\w-]+)?(?=\/)/;
const docKey='[a-zA-Z0-9_.=-]{1,128}';
const socketRoute=new RegExp('^/doc/'+docKey+'/c(?:/|$)');
const fileAction=new RegExp('^/(?:upload|downloadas|savefile|printfile|downloadfile)/'+docKey+'(?:/|$)');
const assets=/^\/(?:web-apps|sdkjs|sdkjs-plugins|fonts|dictionaries|cache\/files)\//;
const staticPaths=new Set(['/cloustra-editor.html','/cloustra-editor.js','/document_editor_service_worker.js','/meta/formats','/plugins.json','/themes.json','/baseurl']);
const requestHeaderNames=new Set(['accept','accept-encoding','accept-language','content-type','content-length','range','if-range','if-none-match','if-modified-since','user-agent','cache-control','pragma']);
const wsHeaderNames=new Set(['sec-websocket-key','sec-websocket-version','sec-websocket-protocol','sec-websocket-extensions']);

function permitted(target,method,upgrade,base){
  if(typeof target!=='string'||!target.startsWith('/')||target.startsWith('//')||target.length>16384||target.includes('#'))return false;
  const raw=target.split('?',1)[0];
  if(/[%](?:2f|5c|25)/i.test(raw))return false;
  let path;
  try{path=decodeURIComponent(raw);}catch{return false;}
  if(/[\\\u0000-\u001f\u007f]/.test(path)||path.includes('//')||path.split('/').some(part=>part==='.'||part==='..'))return false;
  if(base){if(!path.startsWith(base+'/'))return false;path=path.slice(base.length);}
  path=path.replace(versionPrefix,'');
  if(upgrade)return method==='GET'&&socketRoute.test(path);
  if(method==='GET'||method==='HEAD')return assets.test(path)||staticPaths.has(path)||socketRoute.test(path)||fileAction.test(path);
  return method==='POST'&&(socketRoute.test(path)||fileAction.test(path));
}
function trustedUpstream(host){
  if(typeof host!=='string'||!host)return null;
  try{
    const url=new URL('http://'+host);
    return ['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&url.host===host?url:null;
  }catch{return null;}
}
function outputHeaders(response){
  const strip=new Set(['connection','keep-alive','transfer-encoding','upgrade','set-cookie','set-cookie2','clear-site-data','alt-svc','proxy-authenticate','refresh','location','link','report-to','reporting-endpoints','nel']);
  for(const name of String(response.headers.connection??'').split(','))strip.add(name.trim().toLowerCase());
  return Object.fromEntries(Object.entries(response.headers).filter(([name])=>!strip.has(name)));
}

/** One unpredictable local browser origin forwards only the Docs editor protocol.
 * The carrier opens the already-authorized endpoint, never a browser-selected host. */
export async function createOnlyOfficeRelay({openStream,upstreamHost='127.0.0.1:18483',basePath=''}){
  const hostname=randomBytes(16).toString('hex')+'.localhost';
  const clients=new Set(),pending=new Set();
  let origin,host,closing;
  const server=createServer({maxHeaderSize:16384,headersTimeout:15000,requestTimeout:120000});
  server.maxConnections=128;
  server.on('connection',socket=>{
    clients.add(socket);socket.on('error',()=>{});socket.once('close',()=>clients.delete(socket));
  });
  const forward=async(req,dest,head)=>{
    const upgrade=head!==undefined;
    function deny(code){
      if(dest.destroyed)return;
      if(upgrade){if(!dest.destroyed)dest.end('HTTP/1.1 '+code+' Rejected\r\nConnection: close\r\n\r\n');}
      else if(!dest.headersSent){dest.writeHead(code,{'cache-control':'no-store'});dest.end();}
      else dest.destroy();
    }
    if(closing||req.headersDistinct.host?.length!==1||req.headers.host!==host||
      req.headers.origin!==undefined&&req.headers.origin!==origin||
      upgrade&&(req.headers.origin!==origin||req.headers.upgrade?.toLowerCase()!=='websocket'))return deny(403);
    let base,fixed;
    try{
      base=typeof basePath==='function'?basePath():basePath;
      fixed=trustedUpstream(typeof upstreamHost==='function'?upstreamHost():upstreamHost);
    }catch{return deny(403);}
    if(!fixed||typeof base!=='string')return deny(403);
    base=base.replace(/\/$/,'');
    if(!permitted(req.url,req.method,upgrade,base))return deny(403);
    const controller=new AbortController();pending.add(controller);
    const release=()=>{pending.delete(controller);controller.abort();};
    dest.once('close',release);
    try{
      const remote=await openStream(controller.signal);
      if(controller.signal.aborted){remote.destroy();return;}
      // Docs embeds this authority in signed cache URLs returned over the socket.
      // The named carrier still connects only to the laptop's configured Docs port.
      const headers={host,connection:upgrade?'Upgrade':'close'};
      for(const [name,value] of Object.entries(req.headers)){
        if(requestHeaderNames.has(name)||upgrade&&wsHeaderNames.has(name))headers[name]=value;
      }
      if(req.headers.origin)headers.origin=origin;
      if(upgrade)headers.upgrade='websocket';
      const agent=new Agent({keepAlive:false});
      agent.createConnection=()=>remote;
      const upstream=request({method:req.method,host:fixed.hostname,port:fixed.port||80,path:req.url,headers,agent});
      controller.signal.addEventListener('abort',()=>{upstream.destroy();remote.destroy();agent.destroy();},{once:true});
      upstream.on('error',()=>deny(502));
      upstream.on('response',response=>{
        if(upgrade){response.destroy();return deny(502);}
        const filtered=outputHeaders(response);
        if(response.headers.location){
          let url;
          try{url=new URL(response.headers.location,new URL(req.url,origin));}catch{}
          if(!url||url.origin!==origin&&url.origin!==fixed.origin||url.username||url.password||
             !permitted(url.pathname+url.search,'GET',false,base)){response.destroy();return deny(502);}
          filtered.location=origin+url.pathname+url.search+url.hash;
        }
        dest.writeHead(response.statusCode??502,filtered);
        response.on('error',()=>dest.destroy());response.pipe(dest);
      });
      upstream.on('upgrade',(response,connection,initial)=>{
        if(!upgrade||response.statusCode!==101||response.headers.upgrade?.toLowerCase()!=='websocket'){
          connection.destroy();return deny(502);
        }
        const allowed=['sec-websocket-accept','sec-websocket-protocol','sec-websocket-extensions'];
        const fields=allowed.filter(name=>typeof response.headers[name]==='string').map(name=>name+': '+response.headers[name]);
        dest.write(['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade',...fields,'',''].join('\r\n'));
        if(initial.length)dest.write(initial);
        if(head.length)connection.write(head);
        connection.on('error',()=>dest.destroy());connection.once('close',()=>dest.destroy());
        dest.pipe(connection).pipe(dest);
      });
      if(upgrade)upstream.end();else req.pipe(upstream);
    }catch{deny(502);}
  };
  server.on('connect',(_req,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
  server.on('request',(req,res)=>void forward(req,res));
  server.on('upgrade',(req,socket,head)=>void forward(req,socket,head));
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  host=hostname+':'+server.address().port;origin='http://'+host;
  return {origin,close(){
    if(!closing){
      for(const controller of pending)controller.abort();
      for(const socket of clients)socket.destroy();
      closing=new Promise(resolve=>server.close(resolve));
    }
    return closing;
  }};
}
