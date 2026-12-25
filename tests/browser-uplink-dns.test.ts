import {Resolver} from 'node:dns/promises';
import {afterEach, expect, it, vi} from 'vitest';
import {BrowserUpstream} from '../src/server/browser/upstream.js';
import {BrowserNetworkPolicy} from '../src/server/browser/network.js';

afterEach(()=>vi.restoreAllMocks());

function dnsFixture(){
  const configured=vi.fn(async()=>['192.168.1.1']);
  const confirm=vi.fn(async(_host:string,_ip:string,_signal:AbortSignal)=>true);
  const upstream=new BrowserUpstream(null,500,configured,confirm);
  const remote=vi.spyOn(upstream,'request').mockRejectedValue(Error('external DNS used'));
  const servers=vi.spyOn(Resolver.prototype,'setServers').mockImplementation(()=>{});
  const a=vi.spyOn(Resolver.prototype,'resolve4').mockResolvedValue(['58.246.163.58']);
  const aaaa=vi.spyOn(Resolver.prototype,'resolve6').mockRejectedValue(Object.assign(Error('no records'),{code:'ENODATA'}));
  const policy=new BrowserNetworkPolicy([],{lookup:async()=>[{address:'198.18.1.12',family:4}],syntheticDns:upstream.lookup});
  return {upstream,policy,configured,remote,servers,a,aaaa,confirm};
}

it('uses the current network DNS when the system returns a TUN placeholder',async()=>{
  const f=dnsFixture();
  try{
    const target=await f.policy.validate('https://sports.example/');
    expect(target.address).toBe('58.246.163.58');expect(f.servers).toHaveBeenCalledWith(['192.168.1.1']);
    expect(f.remote).not.toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it('does not replace a local or negative answer with an external DNS result',async()=>{
  const f=dnsFixture();
  try{
    f.a.mockResolvedValue(['58.246.163.58','192.168.1.50']);
    await expect(f.policy.validate('https://mixed.example')).rejects.toMatchObject({status:400});
    f.a.mockRejectedValue(Object.assign(Error('no records'),{code:'ENOTFOUND'}));
    await expect(f.policy.validate('https://missing.example')).rejects.toThrow();
    expect(f.remote).not.toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it.each(['no servers','timeout','still synthetic'])('retains the previous DNS fallback for %s',async reason=>{
  const f=dnsFixture();
  try{
    if(reason==='no servers')f.configured.mockResolvedValue([]);
    if(reason==='timeout'){const err=Object.assign(Error('timeout'),{code:'ETIMEOUT'});f.a.mockRejectedValue(err);f.aaaa.mockRejectedValue(err);}
    if(reason==='still synthetic')f.a.mockResolvedValue(['198.18.1.33']);
    await expect(f.upstream.lookup('fallback.example')).rejects.toThrow('external DNS used');
    expect(f.configured).toHaveBeenCalled();expect(f.remote).toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it('does not change resolver or accept a partial answer on an incomplete dual-stack lookup',async()=>{
  const f=dnsFixture();
  try{
    f.aaaa.mockRejectedValue(Object.assign(Error('timeout'),{code:'ETIMEOUT'}));
    await expect(f.policy.validate('https://partial.example')).rejects.toMatchObject({status:502});
    expect(f.remote).not.toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it('shares simultaneous lookups and rechecks the network for subsequent connections',async()=>{
  const f=dnsFixture();
  try{
    const [first,second]=await Promise.all([f.upstream.lookup('cdn.example'),f.upstream.lookup('cdn.example')]);
    expect(first).toEqual(second);expect(f.a).toHaveBeenCalledTimes(1);
    f.a.mockResolvedValue(['61.241.178.243']);
    expect(await f.upstream.lookup('cdn.example')).toEqual([{address:'61.241.178.243',family:4}]);
  }finally{f.upstream.close();}
});

it('discards the entire uplink answer when a public A record accompanies a DNS placeholder',async()=>{
  const f=dnsFixture();
  try{
    f.aaaa.mockResolvedValue(['2001::1']);
    await expect(f.policy.validate('https://search.example')).rejects.toThrow();
    expect(f.remote).toHaveBeenCalled();
    expect(f.confirm).not.toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it('uses authenticated DNS when a public HTTPS candidate cannot authenticate the requested host',async()=>{
  const f=dnsFixture();
  try{
    f.confirm.mockResolvedValue(false);
    await expect(f.policy.validate('https://search.example')).rejects.toThrow();
    expect(f.remote).toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it('never probes or replaces private addresses even in a response containing a placeholder',async()=>{
  const f=dnsFixture();
  try{
    f.a.mockResolvedValue(['169.254.169.254']);f.aaaa.mockResolvedValue(['2001::1']);
    await expect(f.policy.validate('https://search.example')).rejects.toMatchObject({status:400});
    expect(f.confirm).not.toHaveBeenCalled();expect(f.remote).not.toHaveBeenCalled();
  }finally{f.upstream.close();}
});

it('reuses TLS confirmation only for the same public address and hostname',async()=>{
  const f=dnsFixture();
  try{
    await f.policy.validate('https://first.example');await f.policy.validate('https://first.example');
    expect(f.confirm).toHaveBeenCalledTimes(1);
    await f.policy.validate('https://second.example');
    f.a.mockResolvedValue(['61.241.178.243']);await f.policy.validate('https://first.example');
    expect(f.confirm).toHaveBeenCalledTimes(3);
  }finally{f.upstream.close();}
});

it('keeps cleartext lookups separate from HTTPS confirmations and never probes port 443 on their behalf',async()=>{
  const f=dnsFixture();
  try{
    const [clear,secure]=await Promise.allSettled([f.policy.validate('http://cdn.example'),f.policy.validate('https://cdn.example')]);
    expect(clear.status).toBe('rejected');expect(secure.status).toBe('fulfilled');
    expect(f.confirm).toHaveBeenCalledTimes(1);
    expect(f.remote).toHaveBeenCalled();
  }finally{f.upstream.close();}
});
