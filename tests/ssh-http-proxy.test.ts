import {afterEach,expect,it} from 'vitest';
import {createServer,connect,type Server,type Socket} from 'node:net';
import {once} from 'node:events';
import {sshHttpProxy} from '../src/server/ssh-http-proxy';

const cleanup:(()=>void)[]=[];
afterEach(()=>cleanup.splice(0).reverse().forEach(fn=>fn()));
async function listen(server:Server){server.listen(0,'127.0.0.1');await once(server,'listening');const address=server.address();if(!address||typeof address==='string')throw Error('Missing test listener');return address.port;}
async function fixture(handle:(socket:Socket)=>void){const sockets=new Set<Socket>(),server=createServer(s=>{sockets.add(s);handle(s);});cleanup.push(()=>{for(const s of sockets)s.destroy();server.close();});const port=await listen(server);const bridge=sshHttpProxy({host:'example.com',port:22},{host:'127.0.0.1',port});cleanup.push(bridge.close);const local=await listen(bridge.server);const client=connect(local,'127.0.0.1');cleanup.push(()=>client.destroy());client.on('error',()=>{});return {client,bridge};}

it('preserves fragmented CONNECT headers, early SSH bytes and bidirectional streaming',async()=>{
 let request='';const {client}=await fixture(socket=>{
  let opened=false;socket.on('data',b=>{if(opened){socket.write(b);return;}request+=b.toString();if(request.includes('\r\n\r\n')){opened=true;socket.write('HTTP/1.1 200 Connection');setTimeout(()=>socket.write(' established\r\n\r\nSSH-2.0-fixture\r\n'),10);}});
 });
 const banner=await once(client,'data');expect(banner[0].toString()).toBe('SSH-2.0-fixture\r\n');
 expect(request).toBe('CONNECT example.com:22 HTTP/1.1\r\nHost: example.com:22\r\n\r\n');
 const reply=once(client,'data');client.write('encrypted SSH fixture');expect((await reply)[0].toString()).toBe('encrypted SSH fixture');
});
it.each(['HTTP/1.1 407 Proxy Authentication Required\r\n\r\n','HTTP/1.1 500 Failed\r\n\r\n','x'.repeat(8193)])('closes rejected or oversized proxy responses without forwarding them (%#)',async response=>{
 const {client}=await fixture(s=>s.once('data',()=>s.write(response)));let received=false;client.on('data',()=>received=true);await once(client,'close');expect(received).toBe(false);
});
it('closes active encrypted streams when the owner stops',async()=>{
 const {client,bridge}=await fixture(s=>s.once('data',()=>s.write('HTTP/1.1 200 OK\r\n\r\nSSH-2.0-fixture\r\n')));
 await once(client,'data');const closed=once(client,'close');bridge.close();await closed;
});
