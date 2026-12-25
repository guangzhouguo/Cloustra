import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {connect} from 'node:net';
import {Duplex} from 'node:stream';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {createOnlyOfficeRelay} from '../onlyoffice-relay.mjs';

test('relays only same-editor assets and WebSockets through the fixed authenticated carrier',async()=>{
 const observed=[],upstream=createServer((req,res)=>{
  observed.push({path:req.url,headers:req.headers});
  if(req.url.endsWith('/redirect'))res.writeHead(302,{location:'http://127.0.0.1:18483/10.0.0-build/web-apps/apps/a.js'});
  else if(req.url.endsWith('/external'))res.writeHead(302,{location:'https://untrusted.example'});
  else res.writeHead(200,{'set-cookie':'Cloustra=fake','content-type':'text/plain'});
  res.end('engine-asset');
 });
 const wsServer=new WebSocketServer({noServer:true});
 upstream.on('upgrade',(req,socket,head)=>{
  observed.push({path:req.url,headers:req.headers});wsServer.handleUpgrade(req,socket,head,peer=>peer.on('message',data=>peer.send(data)));
 });
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 let streams=0,host='';
 const relay=await createOnlyOfficeRelay({upstreamHost:()=>host,openStream:async signal=>{
  streams++;const socket=connect(upstream.address().port,'127.0.0.1');socket.on('error',()=>{});
  await once(socket,'connect',{signal});
  // Mirror the plain Duplex returned by the actual cloud transport.
  const tunnel=new Duplex({
   read(){socket.resume();},write(data,encoding,done){socket.write(data,encoding,done);},
   final(done){socket.end(done);},destroy(err,done){socket.destroy();done(err);},
  });tunnel.on('error',()=>{});socket.on('data',data=>{if(!tunnel.push(data))socket.pause();});socket.on('end',()=>tunnel.push(null));
  socket.on('error',err=>tunnel.destroy(err));return tunnel;
 }});
 const endpoint=new URL(relay.origin);
 function get(path,extra={},method='GET'){return new Promise((resolve,reject)=>{
  const req=request({method,host:'127.0.0.1',port:endpoint.port,path,headers:{host:endpoint.host,...extra}},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks).toString()}));
  });req.on('error',reject);req.end();
 });}
 try{
  assert.match(relay.origin,/^http:\/\/[a-f0-9]{32}\.localhost:\d+$/);
  assert.equal((await get('/cloustra-editor.html')).status,403);host='127.0.0.1:18483';
  const ok=await get('/web-apps/apps/api/documents/api.js',{cookie:'secret','X-Cloustra-Account':'true','X-Butler-Token':'secret',authorization:'Bearer secret','X-Forwarded-Host':'evil.tld'});
  assert.equal(ok.body,'engine-asset');assert(!ok.headers['set-cookie']);
  assert.equal(observed[0].headers.host,endpoint.host);
  for(const h of ['cookie','x-cloustra-account','x-butler-token','authorization','x-forwarded-host'])assert(!observed[0].headers[h]);
  assert.equal((await get('/web-apps/redirect')).headers.location,relay.origin+'/10.0.0-build/web-apps/apps/a.js');
  assert.equal((await get('/web-apps/external')).status,502);
  const before=streams;
  for(const path of ['/info','/internal/cluster/inactive','http://example.org/web-apps/a','//example.org/web-apps/a','/web-apps/%2e%2e/internal','/web-apps/%252fetc/passwd']){
   assert.equal((await get(path)).status,403,path);
  }
  assert.equal((await get('/cloustra-editor.html',{host:'evil.tld:'+endpoint.port})).status,403);
  assert.equal((await get('/cloustra-editor.html',{origin:'https://evil.tld'})).status,403);
  assert.equal(streams,before);
  const socket=new WebSocket('ws://127.0.0.1:'+endpoint.port+'/10.0.0-build/doc/abc123/c/?transport=websocket',{origin:relay.origin,headers:{Host:endpoint.host,Cookie:'secret'}});
  await once(socket,'open');const reply=once(socket,'message');socket.send('hello');assert.equal((await reply)[0].toString(),'hello');
  assert.equal(observed.at(-1).headers.origin,relay.origin);assert(!observed.at(-1).headers.cookie);
  const closed=once(socket,'close');await relay.close();await closed;
 }finally{await relay.close();wsServer.close();upstream.closeAllConnections();await new Promise(resolve=>upstream.close(resolve));}
});
