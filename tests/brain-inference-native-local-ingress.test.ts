import {afterEach,expect,it,vi} from 'vitest';
import {createServer,request,ServerResponse,type IncomingHttpHeaders} from 'node:http';
import {connect} from 'node:net';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
import {NativeLocalInferenceIngress,nativeLocalInferenceArgs} from '../src/server/brain-inference/native-local-ingress';
const threadId='native-thread',turnId='original-turn';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function setup(){
 const seen:{headers:IncomingHttpHeaders;body:string}[]=[];
 let status=200,content='event: response.completed\ndata: {"type":"response.completed"}\n\n';
 const head=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;seen.push({headers:req.headers,body});res.writeHead(status,{'Content-Type':status===200?'text/event-stream':'application/json'});res.end(content);});
 await new Promise<void>(r=>head.listen(0,'127.0.0.1',r));
 cleanups.push(()=>new Promise(r=>{head.closeAllConnections();head.close(()=>r());}));
 const baseUrl=`http://127.0.0.1:${(head.address() as any).port}/v1`;
 const gateway=new NativeLocalInferenceIngress();const base=await gateway.listen();cleanups.push(()=>gateway.close());
 let valid=true,gate:Promise<void>|undefined,entered:((signal?:AbortSignal)=>void)|undefined;
 const binding={threadId,turnId,connection:{baseUrl,apiKey:'cloustra-capability',model:'test-model',revision:'owner-7',protocol:'responses' as const},assertActive:async(signal?:AbortSignal)=>{entered?.(signal);await gate;if(!valid)throw Error('private failure secret');}};
 gateway.bind(binding);
 const body={model:'test-model',stream:true,input:[{role:'user',content:'same context'}],tools:[{type:'function',name:'local_file_tool'}]};
 const headers={'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId}),Authorization:'Bearer original-native-secret',Cookie:'native-cookie', 'ChatGPT-Account-Id':'original-account'};
 const post=(extraHeaders:Record<string,string>={},payload:unknown=body)=>fetch(base+'/responses',{method:'POST',headers:{...headers,...extraHeaders},body:JSON.stringify(payload)});
 return {gateway,base,binding,seen,body,headers,post,holdAdmission:(pending:Promise<void>,onEntered:(signal?:AbortSignal)=>void)=>{gate=pending;entered=onEntered;},invalidate:()=>{valid=false;},upstream:(code:number,text:string)=>{status=code;content=text;}};
}
it('forwards the unchanged model request using only the admitted bridge capability',async()=>{
 const s=await setup();const res=await s.post();expect(res.status).toBe(200);expect(await res.text()).toContain('response.completed');
 expect(s.seen).toHaveLength(1);expect(JSON.parse(s.seen[0].body)).toEqual(s.body);
 expect(s.seen[0].headers.authorization).toBe('Bearer cloustra-capability');
 expect(JSON.stringify(s.seen)).not.toMatch(/original-native-secret|native-cookie|original-account/);
});
it.each([
 ['wrong thread',{'thread-id':'different-thread'}],
 ['stale turn',{'x-codex-turn-metadata':JSON.stringify({turn_id:'old-turn'})}],
 ['missing turn',{'x-codex-turn-metadata':'{}'}],
 ['browser origin',{Origin:'https://example.com'}],
] as const)('rejects %s before forwarding',async(_name,headers)=>{const s=await setup();expect((await s.post(headers)).status).toBe(403);expect(s.seen).toHaveLength(0);});
it('re-admits a compact request that names another model on the same thread',async()=>{
 const seen:{body:string}[]=[];const head=createServer(async(req,res)=>{let body='';for await(const part of req)body+=part;seen.push({body});res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('event: response.completed\ndata: {"type":"response.completed"}\n\n');});
 await new Promise<void>(r=>head.listen(0,'127.0.0.1',r));cleanups.push(()=>new Promise(r=>{head.closeAllConnections();head.close(()=>r());}));
 const baseUrl=`http://127.0.0.1:${(head.address() as any).port}/v1`;
 const gateway=new NativeLocalInferenceIngress({resolve:async input=>({threadId:input.threadId,turnId:input.turnId,connection:{baseUrl,apiKey:'capability',model:input.model,revision:'r',protocol:'responses' as const},assertActive:async()=>{}})});
 const base=await gateway.listen();cleanups.push(()=>gateway.close());
 gateway.bind({threadId,turnId,connection:{baseUrl,apiKey:'capability',model:'first-model',revision:'r',protocol:'responses' as const},assertActive:async()=>{}});
 const res=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:JSON.stringify({model:'compact-model',stream:true,input:'compact'})});
 expect(res.status).toBe(200);await res.text();
 expect(seen).toHaveLength(1);expect(seen[0].body).toContain('compact-model');
});

it('rejects model or body metadata disagreement with the original admitted turn',async()=>{const s=await setup();expect((await s.post({}, {...s.body,model:'another-model'})).status).toBe(409);expect((await s.post({}, {...s.body,client_metadata:{'x-codex-turn-metadata':JSON.stringify({turn_id:'other'})}})).status).toBe(403);expect(s.seen).toHaveLength(0);});
it('binds each turn separately and never lets an older turn touch a newer one',async()=>{
 const s=await setup();
 // A compaction turn may bind alongside the original turn; the same turn twice is still rejected.
 expect(()=>s.gateway.bind({...s.binding})).toThrow();
 s.gateway.bind({...s.binding,turnId:'next-turn'});
 s.gateway.revoke(threadId,turnId);expect((await s.post()).status).toBe(403);
 const res=await s.post({'x-codex-turn-metadata':JSON.stringify({turn_id:'next-turn'})});expect(res.status).toBe(200);await res.text();
});
it('does not fall back or expose native errors when source admission fails',async()=>{
 const s=await setup();s.invalidate();const res=await s.post();expect(res.status).toBe(503);expect(await res.text()).not.toContain('secret');expect(s.seen).toHaveLength(0);
});
it('does not retry an upstream failure or forward its raw diagnostic body',async()=>{
 const s=await setup();s.upstream(409,'Bearer unexpected-secret');const res=await s.post();expect(res.status).toBe(409);expect(await res.text()).not.toContain('unexpected-secret');expect(s.seen).toHaveLength(1);
});
it.each([true,false].flatMap(direct=>[400,401,403,404,422].map(status=>({direct,status}))))('ends a recorded provider $status through native ingress (direct $direct)',async({direct,status})=>{
 const directory=mkdtempSync(join(tmpdir(),'native-provider-reject-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 let submits=0;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,v)=>{
  if(op==='submit')submits++;
  return {id:v.requestId,state:'unknown',cursor:0,events:[],failure:{code:'native_upstream_rejected',status}};
 }});await bridge.listen();cleanups.push(()=>bridge.close());
 const connection=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'test'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection,assertActive:async()=>{},...(direct?{respond:bridge.respond.bind(bridge,connection.apiKey)}:{})});
 const response=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:'{"model":"test"}'});
 expect(response.status).toBe(400);expect(await response.text()).toContain(`HTTP ${status}`);expect(submits).toBe(1);
});
it('accepts only loopback bridges without redirects or external credentials in their URLs',async()=>{
 const s=await setup();s.gateway.revoke(threadId,turnId);
 for(const baseUrl of ['https://example.com/v1','http://localhost:8080/v1','http://user:password@127.0.0.1:8080/v1','http://127.0.0.1:8080/v1?key=secret'])expect(()=>s.gateway.bind({...s.binding,connection:{...s.binding.connection,baseUrl}})).toThrow();
});
it('rejects unsupported payload types and invalid JSON without forwarding',async()=>{
 const s=await setup();expect((await s.post({'Content-Type':'text/plain'})).status).toBe(415);
 const invalid=await fetch(s.base+'/responses',{method:'POST',headers:s.headers,body:'{'});expect(invalid.status).toBe(400);expect(s.seen).toHaveLength(0);
});
it('tells native websocket clients to fall back to HTTP immediately',async()=>{
 const s=await setup(),url=new URL(s.base);const result=await new Promise<string>((resolve,reject)=>{const socket=connect(Number(url.port),'127.0.0.1');let text='';socket.on('error',reject);socket.on('data',p=>text+=p);socket.on('end',()=>resolve(text));socket.on('connect',()=>socket.write(`GET ${url.pathname}/responses HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`));});
 expect(result).toContain('426 Upgrade Required');expect(s.seen).toHaveLength(0);
});
it('only adds the public transport override, preserving original login and provider configuration',async()=>{
 const s=await setup();expect(nativeLocalInferenceArgs(s.base)).toEqual(['-c','openai_base_url='+JSON.stringify(s.base)]);
 expect(()=>nativeLocalInferenceArgs('https://example.com/v1')).toThrow();
});

it('rejects a forged Host header sent by a raw HTTP client',async()=>{
 const s=await setup();const status=await new Promise<number|undefined>((resolve,reject)=>{const req=request(s.base+'/responses',{method:'POST',headers:{...s.headers,Host:'example.com'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});req.on('error',reject);req.end(JSON.stringify(s.body));});
 expect(status).toBe(403);expect(s.seen).toHaveLength(0);
});

it('does not submit if the native client disconnects while admission is pending',async()=>{
 const s=await setup();let release=()=>{},markEntered=()=>{},markAborted=()=>{};
 const pending=new Promise<void>(r=>release=r),entered=new Promise<void>(r=>markEntered=r),aborted=new Promise<void>(r=>markAborted=r);
 s.holdAdmission(pending,signal=>{signal!.addEventListener('abort',markAborted,{once:true});markEntered();});
 const req=request(s.base+'/responses',{method:'POST',headers:s.headers});req.on('error',()=>{});req.end(JSON.stringify(s.body));await entered;
 await new Promise<void>(resolve=>{req.once('close',resolve);req.destroy();});
 // Client close precedes server close; wait for the server to observe it before admission resumes.
 await aborted;release();
 await new Promise(r=>setTimeout(r,30));expect(s.seen).toHaveLength(0);
});

it('streams the admitted in-process bridge and shares its replay journal with external HTTP callers',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-direct-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 const body={model:'fixture',input:[{type:'function_call_output',call_id:'original_tool',output:'device result'.repeat(750_000)}]};
 const requests:unknown[]=[],frame='event: response.completed\ndata: {}\n\n';
 let checks=0,allowed=true;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{if(!allowed)throw Object.assign(Error('private diagnostic'),{status:403});},call:async(op,v)=>{
  if(op==='submit')requests.push(v.body);
  return {id:v.requestId,state:'completed',cursor:1,events:[{cursor:1,data:Buffer.from(frame).toString('base64')}]};
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const c=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection:{...c,baseUrl:'http://127.0.0.1:9/v1'},assertActive:async()=>{checks++;},
  respond:(body,res,guard)=>bridge.respond(c.apiKey,body,res,guard)});
 const post=()=>fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId}),Authorization:'Bearer native-account-secret'},body:JSON.stringify(body)});
 const first=await post();expect(first.status).toBe(200);expect(await first.text()).toBe(frame);expect(checks).toBeGreaterThan(0);
 const external=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.apiKey},body:JSON.stringify(body)});
 expect(await external.text()).toBe(frame);expect(requests).toEqual([body]);
 allowed=false;const denied=await post();expect(denied.status).toBe(403);expect(await denied.text()).not.toContain('private diagnostic');
});

it('does not submit when the local native route is revoked during admission',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-stale-proof-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 let now=0,allowed=true,submits=0;
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,authorize:async()=>{if(!allowed)throw Object.assign(Error('revoked'),{status:403});},call:async(op,v)=>{
  if(op==='submit')submits++;return {id:v.requestId,state:'completed',cursor:1,events:[{cursor:1,data:'YQ=='}]};
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const c=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection:c,respond:bridge.respond.bind(bridge,c.apiKey),assertActive:async()=>{now+=60_000;allowed=false;throw Object.assign(Error('local route revoked'),{status:403});}});
 const res=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:JSON.stringify({model:'fixture'})});
 expect(res.status).toBe(403);expect(submits).toBe(0);
});

it('delivers from a slow but authorized cloud and native route without repeated proof rounds',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-slow-proof-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 let now=0,checks=0;
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,authorize:async()=>{now+=2000;checks++;},call:async(_op,v)=>({id:v.requestId,state:'completed',cursor:1,events:[{cursor:1,data:'YQ=='}]})});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const c=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection:c,respond:bridge.respond.bind(bridge,c.apiKey),assertActive:async()=>{now+=2000;}});
 const res=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:JSON.stringify({model:'fixture'})});
 expect(res.status).toBe(200);expect(await res.text()).toBe('a');expect(checks).toBe(1);
});

it('does not introduce supplemental proof rounds when admission is slow',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-proof-revoke-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 let now=0;const submits:number[]=[];
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,authorize:async()=>{now+=2000;if(now>=7000)throw Object.assign(Error('revoked'),{status:403});},
  call:async(op,v)=>{if(op==='submit')submits.push(now);return {id:v.requestId,state:'completed',cursor:1,events:[{cursor:1,data:'YQ=='}]};}});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const c=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection:c,respond:bridge.respond.bind(bridge,c.apiKey),assertActive:async()=>{now+=2000;}});
 const res=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:'{"model":"fixture"}'});
 expect(res.status).toBe(200);await res.text();expect(submits).toEqual([4000]);
});

it('bounds the compatibility HTTP reader when its native socket never drains',async()=>{
 const f=await setup(),path=new URL(f.base).pathname+'/responses';
 const oldNow=performance.now.bind(performance),oldWrite=ServerResponse.prototype.write;
 let offset=0,markBlocked!:()=>void;const blocked=new Promise<void>(r=>markBlocked=r);
 const clock=vi.spyOn(performance,'now').mockImplementation(()=>oldNow()+offset);
 const write=vi.spyOn(ServerResponse.prototype,'write').mockImplementation(function(this:ServerResponse,...args:any[]){
  if(this.req.url!==path)return oldWrite.apply(this,args as Parameters<typeof oldWrite>);
  offset=600_000-40;markBlocked();return false;
 });
 const client=f.post().then(r=>r.text()).catch(()=>'disconnected');
 try{
  await blocked;
  const outcome=await Promise.race([client,new Promise(resolve=>setTimeout(()=>resolve('reader still attached'),250))]);
  expect(outcome).toBe('disconnected');expect(f.seen).toHaveLength(1);
 }finally{clock.mockRestore();write.mockRestore();f.gateway.revoke(threadId,turnId);await client;}
});
it('checks the synchronous native source again after a slow supplemental cloud check',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-source-proof-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 let now=0,checks=0,pool='original',submits=0;
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,authorize:async()=>{if(++checks===1)pool='replaced';},call:async(op,v)=>{
  if(op==='submit')submits++;return {id:v.requestId,state:'completed',cursor:1,events:[{cursor:1,data:'YQ=='}]};
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const c=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection:c,respond:bridge.respond.bind(bridge,c.apiKey),assertActive:async()=>{now+=2000;},
  assertSource:()=>{if(pool!=='original')throw Object.assign(Error('source changed'),{status:403});}});
 const res=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:'{"model":"fixture"}'});
 expect(res.status).toBe(403);expect(submits).toBe(0);
});

it.each([true,false].flatMap(direct=>[
 {direct,status:409,wireCode:'GROUP_CONTEXT_REJECTED_BEFORE_DISPATCH',expected:400,message:'未投递'},
 {direct,status:413,wireCode:'INFERENCE_BODY_REJECTED_BEFORE_DISPATCH',expected:413,message:'请求体过大'},
]))('ends a certified $status rejection without polling or resubmitting (direct bridge $direct)',async({direct,status,wireCode,expected,message})=>{
 const {requestOwnerInferenceHub}=await import('../src/server/brain-inference/hub');
 const directory=mkdtempSync(join(tmpdir(),'group-context-rejection-'));
 cleanups.push(async()=>{rmSync(directory,{recursive:true,force:true});});
 const operations:string[]=[];
 const connector={origin:'https://fixture.invalid',basePath:'/computers/'+randomUUID(),secret:'fixture'};
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(operation,input)=>{
  operations.push(operation);
  return requestOwnerInferenceHub(connector,operation,input,async()=>Response.json(
   {code:wireCode,error:'private upstream detail'},{status}));
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const invocationId=randomUUID();
 const connection=bridge.bind({agent:'codex-native',invocationId,sessionId:threadId,sourceRevision:1,modelId:'test',model:'test'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection,assertActive:async()=>{},...(direct?{respond:bridge.respond.bind(bridge,connection.apiKey)}:{})});
 for(let i=0;i<2;i++){
  const response=await fetch(base+'/responses',{method:'POST',headers:{'Content-Type':'application/json','thread-id':threadId,
   'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})},body:JSON.stringify({model:'test',input:'hello'})});
  expect(response.status).toBe(expected);
  const text=await response.text();expect(text).toContain(message);expect(text).not.toContain('private upstream detail');
 }
 expect(operations).toEqual(['submit']);expect(bridge.confirmed(invocationId)).toBe(true);
});

it('preserves a native zstd multimodal request above eight MiB through the authenticated bridge',async()=>{
 const s=await setup();
 const image='data:image/png;base64,'+Buffer.alloc(6750000,0xa3).toString('base64');
 const body={...s.body,input:[{role:'user',content:[{type:'input_image',image_url:image},{type:'input_text',text:'fixture'}]}]};
 const json=JSON.stringify(body);
 const {zstdCompressSync}=await import('node:zlib');
 const res=await fetch(s.base+'/responses',{method:'POST',headers:{...s.headers,'Content-Encoding':'zstd'},body:zstdCompressSync(Buffer.from(json))});
 expect(res.status).toBe(200);await res.text();
 expect(s.seen).toHaveLength(1);expect(s.seen[0].body===json).toBe(true);
});

it('accepts 128 MiB and rejects larger inference bodies at both local receivers',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-local-large-body-'));
 cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 const limit=128*1024*1024;
 const prefix='{"model":"fixture","input":"',suffix='"}';
 const inputLength=limit-Buffer.byteLength(prefix+suffix);
 const body=Buffer.alloc(limit+1,0x78);
 body.write(prefix);
 body.write(suffix,limit-Buffer.byteLength(suffix));
 const frame='event: response.completed\ndata: {}\n\n';
 let acceptedBytes=0;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,value)=>{
  if(op==='submit')acceptedBytes=Buffer.byteLength(String(value.body?.input));
  return {id:value.requestId,state:'completed',cursor:1,events:[{cursor:1,data:Buffer.from(frame).toString('base64')}]};
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const connection=bridge.bind({sessionId:threadId,agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const ingress=new NativeLocalInferenceIngress(),base=await ingress.listen();
 cleanups.push(()=>ingress.close());
 ingress.bind({threadId,turnId,connection,assertActive:async()=>{}});

 const {zstdCompressSync}=await import('node:zlib');
 const postNative=(data:Buffer)=>fetch(base+'/responses',{method:'POST',headers:{
  'Content-Type':'application/json','Content-Encoding':'zstd','thread-id':threadId,
  'x-codex-turn-metadata':JSON.stringify({turn_id:turnId})
 },body:zstdCompressSync(data)});
 const response=await postNative(body.subarray(0,limit));
 expect(response.status).toBe(200);
 expect(await response.text()).toBe(frame);
 expect(acceptedBytes).toBe(inputLength);

 body[limit-Buffer.byteLength(suffix)]=0x78;
 body.write(suffix,limit+1-Buffer.byteLength(suffix));
 acceptedBytes=0;
 const oversizedNative=await postNative(body);
 expect(oversizedNative.status).toBe(413);
 await oversizedNative.text();
 const oversizedBridge=await fetch(connection.baseUrl+'/responses',{method:'POST',headers:{
  'Content-Type':'application/json',Authorization:'Bearer '+connection.apiKey,
 },body});
 expect(oversizedBridge.status).toBe(413);
 await oversizedBridge.text();
 expect(acceptedBytes).toBe(0);
},20000);

it('reports a provider 413 without certifying an unconfirmed provider job as never sent',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'native-upstream-413-'));cleanups.push(async()=>rmSync(directory,{recursive:true,force:true}));
 const operations:string[]=[];
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,v)=>{
  operations.push(op);return {id:v.requestId,state:'unknown',cursor:0,events:[],failure:{code:'native_upstream_rejected',status:413}};
 }});
 await bridge.listen();cleanups.push(()=>bridge.close());
 const invocationId=randomUUID(),c=bridge.bind({agent:'codex-native',invocationId,sessionId:threadId,sourceRevision:1,model:'test'});
 for(let attempt=0;attempt<2;attempt++){
  const response=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+c.apiKey},body:JSON.stringify({model:'test',input:'fixture'})});
  expect(response.status).toBe(413);expect(await response.text()).toContain('请求体过大');
 }
 expect(operations.filter(op=>op==='submit')).toHaveLength(1);expect(bridge.confirmed(invocationId)).toBe(false);
});
it.each(['bridge','direct'])('preserves the fixed unresolved-prior-request diagnosis on the %s route without forwarding',async route=>{
 const {GroupQueueBlocked,groupQueueBlockedMessage}=await import('../src/shared/brain-inference');const s=await setup();
 s.gateway.revoke(threadId,turnId);s.gateway.bind({...s.binding,...route==='bridge'?{respond:async()=>{throw new GroupQueueBlocked();}}:{assertActive:async()=>{throw new GroupQueueBlocked();}}});
 const response=await s.post();expect(response.status).toBe(409);expect(await response.json()).toMatchObject({error:{message:groupQueueBlockedMessage}});expect(s.seen).toEqual([]);
});
