import {createServer,request,Agent} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';

/** A loopback-only authenticated native Chromium proxy. TLS stays in Chromium. */
export async function createClientProxy(openStream){
 const username='butler',password=randomBytes(32).toString('base64url');
 const expected=Buffer.from(`Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`);
 const authenticated=req=>{const actual=Buffer.from(req.headers['proxy-authorization']??'');return actual.length===expected.length&&timingSafeEqual(actual,expected);};
 const sockets=new Set(),pending=new Set();let closed=false;
 const server=createServer();
 const scope=()=>{const controller=new AbortController();pending.add(controller);return controller;};
 const destination=value=>{
  const url=new URL(value);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||![80,443].includes(Number(url.port)||(url.protocol==='https:'?443:80)))throw Error('Unsupported destination');
  return {url,host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port)||(url.protocol==='https:'?443:80)};
 };
 server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));});
 server.on('connect',async(req,socket,head)=>{
  if(closed||!authenticated(req)){socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Butler"\r\n\r\n');return;}
  const controller=scope();socket.once('close',()=>{controller.abort();pending.delete(controller);});
  try{
   const {host,port}=destination('https://'+req.url);
   const remote=await openStream(host,port,controller.signal);
   if(controller.signal.aborted){remote.destroy();return;}
   socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
   remote.on('error',()=>socket.destroy());socket.on('error',()=>remote.destroy());socket.on('close',()=>remote.destroy());
   if(head.length)remote.write(head);socket.pipe(remote).pipe(socket);
  }catch{socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');}
 });
 const forward=async(req,res,upgradeHead)=>{
  if(closed||!authenticated(req)){
   if(upgradeHead!==undefined)res.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Butler"\r\n\r\n');
   else {res.writeHead(407,{'proxy-authenticate':'Basic realm="Butler"'});res.end();}return;
  }
  const controller=scope();res.once('close',()=>{controller.abort();pending.delete(controller);});
  try{
   const {url,host,port}=destination(req.url);if(url.protocol!=='http:')throw Error('Use CONNECT for TLS');
   const remote=await openStream(host,port,controller.signal);if(controller.signal.aborted){remote.destroy();return;}
   const headers={...req.headers,host:url.host};delete headers['proxy-authorization'];delete headers['proxy-connection'];
   const agent=new Agent({keepAlive:false});agent.createConnection=()=>remote;
   const upstream=request(url,{method:req.method,headers,agent});
   controller.signal.addEventListener('abort',()=>{upstream.destroy();remote.destroy();agent.destroy();},{once:true});
   const fail=()=>{if(upgradeHead!==undefined)res.destroy();else{if(!res.headersSent)res.writeHead(502);res.end();}};
   upstream.on('error',fail);
   upstream.on('response',response=>{if(upgradeHead!==undefined){response.destroy();res.destroy();return;}res.writeHead(response.statusCode,response.headers);response.on('error',()=>res.destroy());response.pipe(res);});
   upstream.on('upgrade',(response,connection,head)=>{
    res.write(`HTTP/1.1 ${response.statusCode} Switching Protocols\r\n`+response.rawHeaders.reduce((all,value,i,array)=>i%2?all:all+value+': '+array[i+1]+'\r\n','')+'\r\n');
    if(head.length)res.write(head);if(upgradeHead?.length)connection.write(upgradeHead);
    connection.on('error',()=>res.destroy());res.on('error',()=>connection.destroy());res.pipe(connection).pipe(res);
   });
   req.pipe(upstream);
  }catch{if(upgradeHead!==undefined)res.destroy();else{if(!res.headersSent)res.writeHead(502);res.end();}}
 };
 server.on('request',(req,res)=>void forward(req,res));server.on('upgrade',(req,socket,head)=>void forward(req,socket,head));
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const disconnect=()=>{for(const c of pending)c.abort();for(const s of sockets)s.destroy();};
 return {server:`http://127.0.0.1:${server.address().port}`,username,password,disconnect,close:async()=>{if(closed)return;closed=true;disconnect();await new Promise(r=>server.close(r));}};
}
