import {afterEach,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {NativeSessionGateway} from '../src/server/native-browser/session-gateway';

const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
async function setup(){
 let allowed=true;const gateway=new NativeSessionGateway({token:'fixture-private-token'}),server=createServer(),wss=new WebSocketServer({server});
 wss.on('connection',(ws,req)=>req.url==='/host'?gateway.attachHost(ws,{authorization:req.headers.authorization,origin:req.headers.origin}):gateway.attachClient(ws,{nativeHeader:req.headers['x-cloustra-native-session'],authorized:()=>allowed}));
 server.listen(0,'127.0.0.1');await once(server,'listening');const url=`ws://127.0.0.1:${(server.address() as {port:number}).port}`;
 cleanup.push(()=>{gateway.close();for(const ws of wss.clients)ws.terminate();wss.close();return new Promise<void>(r=>server.close(()=>r()));});
 const host=new WebSocket(url+'/host',{headers:{Authorization:'Bearer fixture-private-token'}});cleanup.push(()=>host.terminate());await once(host,'open');host.send(JSON.stringify({type:'ready'}));await expect.poll(()=>gateway.connected).toBe(true);
 const client=async(native=true)=>{const ws=new WebSocket(url+'/client',{headers:native?{'X-Cloustra-Native-Session':'1'}:{}});cleanup.push(()=>ws.terminate());const ended=once(ws,'close');await once(ws,'open');return{ws,ended};};
 return {host,client,gateway,url,revoke:()=>{allowed=false;gateway.closeInvalid();}};
}
it('ordinary browser WebSocket authentication cannot export cookies without a native upgrade header',async()=>{const s=await setup(),c=await s.client(false);await c.ended;expect(c.ws.readyState).toBe(WebSocket.CLOSED);});
it('routes snapshot replies to the requesting native client only',async()=>{
 const s=await setup(),a=await s.client(),b=await s.client();let other=0;b.ws.on('message',()=>other++);
 const request=once(s.host,'message'),id=randomUUID();a.ws.send(JSON.stringify({type:'snapshot',id}));const envelope=JSON.parse((await request)[0].toString());expect(envelope.type).toBe('snapshot');expect(envelope.id).toBe(id);expect(envelope.clientId).toBeTypeOf('string');
 const response=once(a.ws,'message');s.host.send(JSON.stringify({type:'reply',clientId:envelope.clientId,id,ok:true,value:{fixture:'synthetic-cookie'}}));expect(JSON.parse((await response)[0].toString()).value).toEqual({fixture:'synthetic-cookie'});expect(other).toBe(0);
});
it('rejects a client-supplied routing identity and never forwards it',async()=>{const s=await setup(),c=await s.client();let forwarded=0;s.host.on('message',()=>forwarded++);c.ws.send(JSON.stringify({type:'snapshot',id:randomUUID(),clientId:'another-client'}));await c.ended;expect(forwarded).toBe(0);});
it('revocation closes clients and prevents pending replies from releasing credentials',async()=>{const s=await setup(),c=await s.client();let messages=0;c.ws.on('message',()=>messages++);const request=once(s.host,'message');c.ws.send(JSON.stringify({type:'snapshot',id:randomUUID()}));const r=JSON.parse((await request)[0].toString());s.revoke();await c.ended;s.host.send(JSON.stringify({type:'reply',clientId:r.clientId,id:r.id,ok:true,value:{fixture:'sensitive'}}));expect(messages).toBe(0);});
it('host disappearance disconnects replicas instead of retaining trusted readiness',async()=>{const s=await setup(),c=await s.client();s.host.close();await c.ended;expect(s.gateway.connected).toBe(false);});
it('rejects oversized or non-protocol client messages',async()=>{const s=await setup(),c=await s.client();c.ws.send(JSON.stringify({type:'write',id:randomUUID(),cookie:{value:'x'.repeat(70000)}}));await c.ended;expect(c.ws.readyState).toBe(WebSocket.CLOSED);});
it('a native header without current authorization never opens a session',async()=>{const s=await setup();s.revoke();const c=await s.client();await c.ended;expect(c.ws.readyState).toBe(WebSocket.CLOSED);});
it.each([{Authorization:'Bearer wrong'},{Authorization:'Bearer fixture-private-token',Origin:'http://site.test'}])('rejects an invalid host source without replacing the trusted source %#',async headers=>{
 const s=await setup(),bad=new WebSocket(s.url+'/host',{headers});cleanup.push(()=>bad.terminate());await once(bad,'close');expect(s.gateway.connected).toBe(true);expect(s.host.readyState).toBe(WebSocket.OPEN);
});
it('replacing the host disconnects old replicas and cannot route their pending replies',async()=>{
 const s=await setup(),c=await s.client(),request=once(s.host,'message');c.ws.send(JSON.stringify({type:'snapshot',id:randomUUID()}));await request;
 const replacement=new WebSocket(s.url+'/host',{headers:{Authorization:'Bearer fixture-private-token'}});cleanup.push(()=>replacement.terminate());await once(replacement,'open');replacement.send(JSON.stringify({type:'ready'}));await c.ended;expect(c.ws.readyState).toBe(WebSocket.CLOSED);await expect.poll(()=>s.gateway.connected).toBe(true);
});
it('host page RPC is isolated from Cookie clients and fails promptly when the host disconnects',async()=>{
 const s=await setup(),c=await s.client();let leaked=0;c.ws.on('message',()=>leaked++);
 const incoming=once(s.host,'message');const result=s.gateway.callHost({kind:'pages'});const m=JSON.parse((await incoming)[0].toString());expect(m.type).toBe('page-command');
 s.host.send(JSON.stringify({type:'page-reply',id:m.id,ok:true,value:{epoch:'host',pages:[]}}));expect(await result).toEqual({epoch:'host',pages:[]});expect(leaked).toBe(0);
 const pending=s.gateway.callHost({kind:'pages'});const rejected=expect(pending).rejects.toThrow();s.host.close();await rejected;
});

it('distinguishes a missing host on disconnect and reconnect from revoked access',async()=>{
 const s=await setup(),active=await s.client();
 s.host.close();
 const [code,reason]=await active.ended;
 expect([code,String(reason)]).toEqual([1008,'Host browser unavailable']);
 const next=await s.client();
 expect(String((await next.ended)[1])).toBe('Host browser unavailable');
 s.revoke();
 const denied=await s.client();
 expect(String((await denied.ended)[1])).toBe('Session authorization required');
});
