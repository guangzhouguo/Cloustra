import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {zstdCompressSync} from 'node:zlib';
import {NativeLocalInferenceIngress} from '../src/server/brain-inference/native-local-ingress';
const clean:Array<()=>unknown|Promise<unknown>>=[];afterEach(async()=>{for(const f of clean.splice(0).reverse())await f();});
const body={model:'fixture',stream:true,input:[]};
const headers={'Content-Type':'application/json','thread-id':'original','x-codex-turn-metadata':JSON.stringify({turn_id:'turn'})};
async function setup(){
 const upstream=createServer((req,res)=>{req.resume();res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('event: response.completed\ndata: {}\n\n');});
 await new Promise<void>(r=>upstream.listen(0,'127.0.0.1',r));clean.push(()=>new Promise<void>(r=>upstream.close(()=>r())));
 return {threadId:'original',turnId:'turn',connection:{baseUrl:`http://127.0.0.1:${(upstream.address() as any).port}/v1`,apiKey:'cloustra-only',model:'fixture',revision:'fixture',protocol:'responses' as const},assertActive:async()=>{}};
}
it('admits the exact original turn once when concurrent native HTTP requests arrive before its lease is ready',async()=>{
 const binding=await setup();let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 const resolve=vi.fn(async()=>{await gate;return binding;});const ingress=new NativeLocalInferenceIngress({resolve});clean.push(()=>ingress.close());const url=await ingress.listen();
 const post=()=>fetch(url+'/responses',{method:'POST',headers,body:JSON.stringify(body)});
 const first=post(),second=post();await vi.waitFor(()=>expect(resolve).toHaveBeenCalledTimes(1));release();
 for(const result of await Promise.all([first,second])){expect(result.status).toBe(200);await result.text();}
 expect(resolve).toHaveBeenCalledWith({threadId:'original',turnId:'turn',model:'fixture'});
});
it('does not resolve a native lease for browser-origin or malformed model requests',async()=>{
 const resolve=vi.fn(async()=>await setup());const ingress=new NativeLocalInferenceIngress({resolve});clean.push(()=>ingress.close());const url=await ingress.listen();
 for(const [h,b] of [[{...headers,Origin:'https://example.com'},body],[headers,{...body,model:42}]]){
  const res=await fetch(url+'/responses',{method:'POST',headers:h as any,body:JSON.stringify(b)});expect(res.ok).toBe(false);await res.text();
 }expect(resolve).not.toHaveBeenCalled();
});
it('does not revive a binding revoked while original turn admission is pending',async()=>{
 const binding=await setup();let release!:()=>void;const gate=new Promise<void>(r=>release=r);const resolve=vi.fn(async()=>{await gate;return binding;});
 const ingress=new NativeLocalInferenceIngress({resolve});clean.push(()=>ingress.close());const url=await ingress.listen();const result=fetch(url+'/responses',{method:'POST',headers,body:JSON.stringify(body)});
 await vi.waitFor(()=>expect(resolve).toHaveBeenCalledOnce());ingress.revoke('original','turn');release();expect((await result).status).toBe(403);
});
it('retains its private endpoint across host backend restarts',async()=>{
 const root=mkdtempSync(join(tmpdir(),'native-ingress-address-'));clean.push(()=>rmSync(root,{recursive:true,force:true}));
 const endpointFile=join(root,'endpoint.json'),first=new NativeLocalInferenceIngress({endpointFile});const url=await first.listen();await first.close();
 const second=new NativeLocalInferenceIngress({endpointFile});clean.push(()=>second.close());expect(await second.listen()).toBe(url);
});
it('can close while admission is unresolved without waiting forever or resurrecting a binding',async()=>{
 const binding=await setup();let release!:(value:typeof binding)=>void;
 const resolve=vi.fn(()=>new Promise<typeof binding>(r=>{release=r;})),ingress=new NativeLocalInferenceIngress({resolve});const url=await ingress.listen();
 const result=fetch(url+'/responses',{method:'POST',headers,body:JSON.stringify(body)}).catch(()=>null);
 await vi.waitFor(()=>expect(resolve).toHaveBeenCalledOnce());await ingress.close();release(binding);await result;
 expect(()=>ingress.bind(binding)).toThrow();
});
it('accepts native ChatGPT zstd requests but rejects invalid or oversized expansion before admission',async()=>{
 const binding=await setup(),resolve=vi.fn(async()=>binding),ingress=new NativeLocalInferenceIngress({resolve});clean.push(()=>ingress.close());const url=await ingress.listen();
 const post=(bytes:Buffer)=>fetch(url+'/responses',{method:'POST',headers:{...headers,'Content-Encoding':'zstd'},body:new Uint8Array(bytes)});
 const accepted=await post(zstdCompressSync(Buffer.from(JSON.stringify(body))));expect(accepted.status).toBe(200);await accepted.text();expect(resolve).toHaveBeenCalledTimes(1);
 expect((await post(Buffer.from('invalid zstd'))).status).toBe(400);
 expect((await post(zstdCompressSync(Buffer.alloc(128*1024*1024+1)))).status).toBe(413);
 expect(resolve).toHaveBeenCalledTimes(1);
});
