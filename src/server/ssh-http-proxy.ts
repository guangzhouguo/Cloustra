import {createServer,connect,type Server,type Socket} from 'node:net';

/** A private, app-owned bridge. SSH still verifies the enrolled server key;
 * the HTTP proxy carries encrypted SSH bytes and never receives its key. */
export function sshHttpProxy(target:{host:string;port:number},proxy:{host:'127.0.0.1';port:number}):{server:Server;close:()=>void} {
 const sockets=new Set<Socket>();
 const server=createServer(client=>{
  const upstream=connect(proxy.port,proxy.host);sockets.add(client);sockets.add(upstream);
  let header=Buffer.alloc(0),ready=false;
  client.pause();
  const timer=setTimeout(()=>close(),15000);timer.unref();
  const close=()=>{clearTimeout(timer);client.destroy();upstream.destroy();};
  for(const socket of [client,upstream]){socket.on('error',close);socket.once('close',()=>{sockets.delete(socket);close();});}
  upstream.once('connect',()=>upstream.write(`CONNECT ${target.host}:${target.port} HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n\r\n`));
  const receive=(chunk:Buffer)=>{
   if(ready)return;
   header=Buffer.concat([header,chunk]);const end=header.indexOf('\r\n\r\n');
   if(end<0){if(header.length>8192)close();return;}
   if(end>8192||!/^HTTP\/1\.[01] 200(?: |\r\n)/.test(header.toString('latin1',0,end+2))){close();return;}
   ready=true;clearTimeout(timer);upstream.pause();upstream.removeListener('data',receive);
   const rest=header.subarray(end+4);header=Buffer.alloc(0);
   if(rest.length)upstream.unshift(rest);
   upstream.pipe(client);client.pipe(upstream);upstream.resume();client.resume();
  };
  upstream.on('data',receive);
 });
 return {server,close:()=>{for(const socket of sockets)socket.destroy();server.close();}};
}
