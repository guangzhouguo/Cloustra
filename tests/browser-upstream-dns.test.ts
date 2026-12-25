import {describe,it,expect,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {BrowserUpstream} from '../src/server/browser/upstream.js';
function fixture(delay=20,ttl?:number,age?:string,aliasTTL?:number){
 const upstream=new BrowserUpstream('http://127.0.0.1:1');let requests=0;
 vi.spyOn(upstream,'request').mockImplementation(async(url,_ip,options={})=>{
  requests++;const request=new EventEmitter() as any;
  request.end=()=>{const timer=setTimeout(()=>{const response=Readable.from([JSON.stringify({Status:0,Answer:[...(aliasTTL===undefined?[]:[{type:5,data:'alias.example',TTL:aliasTTL}]),{type:Number(url.searchParams.get('type')),data:url.searchParams.get('type')==='1'?'8.8.8.8':'2606:4700:4700::1111',TTL:ttl}]})]);Object.assign(response,{statusCode:200,headers:{age}});request.emit('response',response);},delay);options.signal?.addEventListener('abort',()=>{clearTimeout(timer);request.emit('error',new Error('aborted'));},{once:true});};
  return request;
 });return{upstream,count:()=>requests};
}
describe('shared public DNS work',()=>{
 it('six simultaneous website connections share one address lookup and its cache',async()=>{
  const {upstream,count}=fixture();try{const results=await Promise.all(Array.from({length:6},()=>upstream.lookup('assets.example')));expect(count()).toBe(2);expect(results.every(x=>x.length===2)).toBe(true);await upstream.lookup('assets.example');expect(count()).toBe(2);const abort=new AbortController();abort.abort();await expect(upstream.lookup('assets.example',abort.signal)).rejects.toThrow();}finally{upstream.close();}
 });
 it('cancelling one tab does not cancel another tab looking up the same host',async()=>{
  const {upstream,count}=fixture(),abort=new AbortController();try{const first=upstream.lookup('assets.example',abort.signal),second=upstream.lookup('assets.example');const rejected=expect(first).rejects.toThrow();abort.abort();await rejected;expect(await second).toHaveLength(2);expect(count()).toBe(2);}finally{upstream.close();}
 });
 it('cancels all abandoned lookups and allows a fresh request',async()=>{
  const {upstream}=fixture(),abort=new AbortController();try{const first=upstream.lookup('assets.example',abort.signal);const rejected=expect(first).rejects.toThrow();abort.abort();await rejected;expect(await upstream.lookup('assets.example')).toHaveLength(2);}finally{upstream.close();}
 });
});

it('keeps validated DNS answers for their real TTL beyond 30 seconds',async()=>{
 const {upstream,count}=fixture(1,300);let now=100000;const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
 try{await upstream.lookup('assets.example');now+=31000;await upstream.lookup('assets.example');expect(count()).toBe(2);now+=270000;await upstream.lookup('assets.example');expect(count()).toBe(4);}finally{clock.mockRestore();upstream.close();}
});
it.each([{ttl:300,age:undefined,aliasTTL:10,advance:11000},{ttl:300,age:'290',aliasTTL:undefined,advance:11000},{ttl:0,age:undefined,aliasTTL:undefined,advance:1},{ttl:3600,age:undefined,aliasTTL:undefined,advance:301000}])('never caches past a shorter alias TTL, Age, zero TTL or five minute cap: %o',async({ttl,age,aliasTTL,advance})=>{
 const {upstream,count}=fixture(1,ttl,age,aliasTTL);let now=100000;const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
 try{await upstream.lookup('assets.example');now+=advance;await upstream.lookup('assets.example');expect(count()).toBe(4);}finally{clock.mockRestore();upstream.close();}
});
it('does not extend a short DNS lifetime while the response body is still arriving',async()=>{
 const upstream=new BrowserUpstream('http://127.0.0.1:1');let now=100000,requests=0;const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
 vi.spyOn(upstream,'request').mockImplementation(async(url)=>{requests++;const request=new EventEmitter() as any;
  request.end=()=>{const response=new Readable({read(){now+=2000;this.push(JSON.stringify({Status:0,Answer:[{type:Number(url.searchParams.get('type')),data:url.searchParams.get('type')==='1'?'8.8.8.8':'2606:4700:4700::1111',TTL:1}]}));this.push(null);}});Object.assign(response,{statusCode:200,headers:{}});request.emit('response',response);};return request;
 });
 try{await upstream.lookup('slow.example');await upstream.lookup('slow.example');expect(requests).toBe(4);}finally{clock.mockRestore();upstream.close();}
});
