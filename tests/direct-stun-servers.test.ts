import {expect,it} from 'vitest';
import * as native from 'node-datachannel';
import {nativeStunServers} from '../src/server/direct-stun-servers.js';

it.each([
 ['stun:192.0.2.1','192.0.2.1',3478],
 ['stun:192.0.2.1:80','192.0.2.1',80],
 ['stun:stun.example.org','stun.example.org',3478],
 ['stun:stun.example.org:19302','stun.example.org',19302],
 ['stun:[2001:db8::1]','2001:db8::1',3478],
 ['stun:[2001:db8::1]:443','2001:db8::1',443],
 ['stun:[::1]:65535','::1',65535],
 ['stun:[::1]:00080','::1',80],
] as const)('adapts %s without changing its host or port', (uri,hostname,port)=>{
 const servers=nativeStunServers([uri]);
 expect(servers).toEqual([{hostname,port}]);
 // Exercise the installed native parser, including default and HTTP-default ports.
 const pc=new native.PeerConnection('stun-adapter-fixture',{iceServers:servers,disableAutoNegotiation:true});
 try{expect(pc.state()).toBe('new');}finally{pc.close();native.cleanup();}
});

it.each([
 'turn:example.org:3478','turns:example.org:5349','stuns:example.org:5349',
 'stun:user:password@example.org','stun:example.org/path','stun:example.org?transport=udp',
 'stun:example.org#fragment','https://example.org','stun:example.org:0','stun:example.org:65536',
 'stun:[not-ipv6]:3478','stun:2001:db8::1','stun:[::1]:3478?transport=udp',
])('preserves the existing rejection of %s',uri=>expect(()=>nativeStunServers([uri])).toThrow());

it('preserves empty lists, ordering, and list/URI bounds',()=>{
 expect(nativeStunServers([])).toEqual([]);
 expect(nativeStunServers(['stun:[::1]','stun:192.0.2.1:1234','stun:localhost'])).toEqual([
  {hostname:'::1',port:3478},{hostname:'192.0.2.1',port:1234},{hostname:'localhost',port:3478},
 ]);
 expect(()=>nativeStunServers(Array(9).fill('stun:localhost'))).toThrow();
 expect(()=>nativeStunServers(['stun:'+ 'a'.repeat(301)])).toThrow();
 expect(()=>nativeStunServers([{hostname:'::1',port:3478}])).toThrow();
});
