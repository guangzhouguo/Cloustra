import {describe, expect, it} from 'vitest';
import {isPublicAddress, BrowserNetworkPolicy,getPinnedResponse,createBrowserProxy} from '../src/server/browser/network.js';
import {createServer,request} from 'node:http';

describe('browser public network boundary', () => {
  it.each(['0.0.0.0','10.4.3.2','100.64.1.2','127.0.0.1','169.254.169.254','172.31.2.4','192.168.1.2','192.0.0.1','198.18.0.1','224.0.0.1','255.255.255.255','::','::1','::ffff:127.0.0.1','::ffff:7f00:1','fc00::1','fe80::1','ff02::1','2001:db8::1','64:ff9b::a00:1','2002:7f00:1::'])('rejects non-public address %s', address => {
    expect(isPublicAddress(address)).toBe(false);
  });
  it.each(['8.8.8.8','93.184.216.34','2606:4700:4700::1111'])('accepts public address %s', address => {
    expect(isPublicAddress(address)).toBe(true);
  });
  it.each(['file:///etc/passwd','javascript:alert(1)','http://user:secret@example.com','http://localhost','http://foo.local','http://127.1','http://2130706433','http://[::1]','http://169.254.169.254'])('rejects unsafe URL %s', async url => {
    await expect(new BrowserNetworkPolicy().validate(url)).rejects.toMatchObject({status:400});
  });
  it('scopes local test exceptions to a supplied exact origin', async () => {
    const policy = new BrowserNetworkPolicy(['http://127.0.0.1:41234']);
    await expect(policy.validate('http://127.0.0.1:41234/fixture')).resolves.toMatchObject({address:'127.0.0.1'});
    await expect(policy.validate('http://127.0.0.1:41235/fixture')).rejects.toThrow();
    await expect(policy.validate('http://x:y@127.0.0.1:41234/fixture')).rejects.toThrow();
  });
  it('pins a DNS hostname request to its checked address',async()=>{
    const fixture=createServer((_q,r)=>r.end('pinned'));
    await new Promise<void>(r=>fixture.listen(0,r));
    const url=`http://localhost:${(fixture.address() as {port:number}).port}`;
    try{const response=await getPinnedResponse(new BrowserNetworkPolicy([url]),url,{});let text='';for await(const chunk of response)text+=chunk;expect(text).toBe('pinned');}
    finally{await new Promise<void>(r=>fixture.close(()=>r()));}
  });
  it('requires proxy authentication and blocks private destinations at the socket boundary',async()=>{
    const proxy=await createBrowserProxy(new BrowserNetworkPolicy());
    const fetchProxy=(authorized:boolean)=>new Promise<number>((resolve,reject)=>{
      const req=request(proxy.server,{path:'http://127.0.0.1:9/private',headers:authorized?{'Proxy-Authorization':`Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`}:{}});
      req.on('response',r=>{r.resume();resolve(r.statusCode!);});req.on('error',reject);req.end();
    });
    try{expect(await fetchProxy(false)).toBe(407);expect(await fetchProxy(true)).toBe(403);}finally{await proxy.close();}
  });
});

it('resolves TUN placeholders again for a public website and validates the resulting address',async()=>{
  const fake=async()=>[{address:'198.18.0.68',family:4},{address:'2001:2::43',family:6}];
  let calls=0;
  const policy=new BrowserNetworkPolicy([],{lookup:fake,syntheticDns:async()=>{calls++;return [{address:'8.8.8.8',family:4}];}});
  expect((await policy.validate('https://www.example.com/search')).address).toBe('8.8.8.8');
  await expect(policy.validate('https://198.18.0.68/')).rejects.toThrow();
  await expect(policy.validate('https://printer/')).rejects.toThrow();
  expect(calls).toBe(1);
  for(const address of ['127.0.0.1','198.18.0.68']){
    const guarded=new BrowserNetworkPolicy([],{lookup:fake,syntheticDns:async()=>[{address,family:4}]});
    await expect(guarded.validate('https://www.example.com')).rejects.toThrow();
  }
  const mixed=new BrowserNetworkPolicy([],{lookup:async()=>[...await fake(),{address:'192.168.1.1',family:4}],syntheticDns:async()=>{throw Error('unexpected lookup');}});
  await expect(mixed.validate('https://www.example.com')).rejects.toMatchObject({status:400});
});
