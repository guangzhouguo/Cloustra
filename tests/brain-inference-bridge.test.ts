import {afterEach,expect,it,vi} from 'vitest';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import type {ServerResponse} from 'node:http';
import {OwnerInferenceBridge} from '../src/server/brain-inference/bridge';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
const frame='event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
it.each([true,false])('reuses the host connection through slow transport and backpressure (native=%s)',async native=>{
 const directory=mkdtempSync(join(tmpdir(),'group-page-read-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const authorize=vi.fn(async()=>{}),route=vi.fn(async()=>{}),output:Buffer[]=[];let page=0,now=0;
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,pollMs:0,authorize,call:async()=>{
  now+=2000;const cursor=++page;
  return {id:'same-job',state:cursor===4?'completed':'streaming',hasMore:cursor<4,cursor,
   authorizedHostPage:true,events:[{cursor,data:'YQ=='}]};
 }});await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'original',agent:native?'codex-native':'codex',invocationId:randomUUID(),model:'fixture',modelId:'fixture',sourceRevision:1});
 const socket=Object.assign(new EventEmitter(),{headersSent:false,destroyed:false,writeHead(){this.headersSent=true;},write(chunk:Buffer){output.push(chunk);now+=2000;setImmediate(()=>socket.emit('drain'));return false;},end(){}});
 await bridge.respond(c.apiKey,{model:'fixture'},socket as unknown as ServerResponse,native?{signal:new AbortController().signal,assertLocal(){},assertSource(){},assertActive:route}:undefined);
 expect(Buffer.concat(output).toString()).toBe('aaaa');expect(authorize).toHaveBeenCalledTimes(1);
 expect(route).toHaveBeenCalledTimes(native?1:0);
});

it('stops a verified group page when the local source changes during socket drain',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'group-page-source-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let changed=false;const output:Buffer[]=[];
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async()=>({id:'job',state:'completed',cursor:2,authorizedHostPage:true,events:[{cursor:1,data:'YQ=='},{cursor:2,data:'Yg=='}]})});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'original',agent:'codex-native',invocationId:randomUUID(),model:'fixture',modelId:'fixture',sourceRevision:1});
 const socket=Object.assign(new EventEmitter(),{headersSent:false,destroyed:false,writeHead(){this.headersSent=true;},write(chunk:Buffer){output.push(chunk);setImmediate(()=>{changed=true;socket.emit('drain');});return false;},end(){}});
 await expect(bridge.respond(c.apiKey,{model:'fixture'},socket as unknown as ServerResponse,{signal:new AbortController().signal,assertLocal(){if(changed)throw Error('source changed');},assertSource(){},assertActive:async()=>{}})).rejects.toThrow('source changed');
 expect(Buffer.concat(output).toString()).toBe('a');
});
it.each([['cancelled',false],['failed',false],['cancelled',true],['unknown',true]] as const)('steers only proven appended input with predecessor %s (managed Server=%s)',async(terminal,managed)=>{
 const dir=mkdtempSync(join(tmpdir(),'brain-native-steer-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
 const submitted:string[]=[],cancelled:string[]=[];
 let stopped=false;
 const bridge=new OwnerInferenceBridge({directory:dir,pollMs:5,authorize:async()=>{},call:async(op,v)=>{
  if(op==='submit')submitted.push(v.requestId);
  if(op==='cancel'){cancelled.push(v.requestId);stopped=true;}
  const old=v.requestId===submitted[0],state=old?(stopped?terminal:'streaming'):'completed';
  return {id:v.requestId,state,cursor:1,events:v.after>=1?[]:[{cursor:1,data:Buffer.from(old?': streaming\n\n':frame).toString('base64')}]};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'air',...managed?{agent:'codex',headId:randomUUID()}:{agent:'codex-native',modelId:'fixture'},invocationId:randomUUID(),sourceRevision:1,model:'fixture'},true);
 // Use the private in-process transport used by the original native desktop.
 const {createServer}=await import('node:http');
 const {once}=await import('node:events');
 const server=createServer(async(req,res)=>{
  try{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   await bridge.respond(c.apiKey,JSON.parse(Buffer.concat(chunks).toString()),res,{signal:new AbortController().signal,assertLocal(){},async assertActive(){}});
  }catch(error){if(!res.headersSent)res.writeHead((error as {status?:number}).status??500);res.end();}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 cleanup.push(()=>{server.closeAllConnections();server.close();});
 const url='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const send=(input:unknown[],attempt=1,turnId='turn')=>fetch(managed?c.baseUrl+'/responses':url,{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input,client_metadata:{attempt,turn_id:turnId}})});
 const msg=(role:string,text:string)=>({type:'message',role,content:[{type:'input_text',text}]});
 const first=[msg('user','draft')];
 const report={type:'agent_message',author:'/root/review',recipient:'/root',content:[{type:'input_text',text:'review complete'}],
  internal_chat_message_metadata_passthrough:{turn_id:'turn',content_item_metadata:[{provenance:{type:'tool',namespace:'collaboration'}}]}};
 const next=[...first,msg('user','change the introduction'),report,msg('user','keep the title')];
 const original=await send(first);const reader=original.body!.getReader();await reader.read();
 await reader.cancel();
 expect((await send([...first,msg('assistant','changed output')])).status).toBe(409);
 expect((await send([msg('user','unrelated'),next[1]])).status).toBe(409);
 expect((await send([...first,next[1],{...report,role:'developer'}])).status).toBe(409);
 expect((await send([...first,next[1],{...report,internal_chat_message_metadata_passthrough:{...report.internal_chat_message_metadata_passthrough,turn_id:'other'}}])).status).toBe(409);
 expect((await send([...first,next[1],{...report,internal_chat_message_metadata_passthrough:{...report.internal_chat_message_metadata_passthrough,turn_id:'other'}}],1,'other')).status).toBe(409);
 if(managed){expect((await send(next)).status).toBe(409);expect(cancelled).toEqual([]);const withdraw=bridge.allowOwnedSteer(c.apiKey);withdraw();expect((await send(next)).status).toBe(409);bridge.allowOwnedSteer(c.apiKey);}
 expect(cancelled).toEqual([]);
 if(terminal==='unknown'){expect((await send(next)).status).toBe(409);expect(submitted).toHaveLength(1);return;}
 const steered=await send(next,2);expect(steered.status).toBe(200);expect(await steered.text()).toBe(frame);
 expect(cancelled).toEqual([submitted[0]]);expect(submitted).toHaveLength(2);
 expect((await send(first)).status).toBe(409);
 expect((await send(first,3)).status).toBe(409);
 expect((await send(next.slice(0,3),3)).status).toBe(409);
 expect(await (await send(next,3)).text()).toBe(frame);expect(submitted).toHaveLength(2);
});
it.each([400,401,403,404,413,422,429,500,502,503,504])('ends a recorded provider HTTP %s rejection without retrying its stopped job or submitting twice',async(status)=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-source-status-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let submits=0;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(operation,input)=>{
  if(operation==='submit')submits++;
  return {id:input.requestId,state:'unknown',cursor:0,events:[],failure:{code:'native_upstream_rejected',status}};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const connection=bridge.bind({sessionId:'original',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 for(let attempt=0;attempt<2;attempt++){
  const response=await fetch(connection.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+connection.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
  expect(response.status).toBe(status===413?413:400);
  const diagnostic=await response.text();if(status!==413){expect(diagnostic).toContain(`HTTP ${status}`);expect(response.headers.get('X-Cloustra-Provider-Rejection')).toBe(String(status));}
 }
 expect(submits).toBe(1);
});
it('retires a request that never reached the head without replaying it',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-absent-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let submits=0;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async op=>{if(op==='submit'){submits++;throw Error('transport lost before dispatch');}throw Object.assign(Error('absent'),{status:404});}});await bridge.listen();cleanup.push(()=>bridge.close());
 const binding={sessionId:'original',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'},c=bridge.bind(binding);
 const response=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});await response.text();
 await expect(bridge.retire(binding.invocationId)).resolves.toBeUndefined();expect(submits).toBe(1);expect(bridge.confirmed(binding.invocationId)).toBe(false);expect(()=>bridge.bind(binding)).toThrow();
});
it('fences an already-authorizing handler when its original invocation is retired',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-retire-race-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let release!:()=>void,entered!:()=>void,checks=0,submits=0;const waiting=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{if(++checks===1){entered();await gate;}},call:async()=>{submits++;return {id:'late',state:'completed',cursor:1,events:[{cursor:1,data:Buffer.from(frame).toString('base64')}]};}});await bridge.listen();cleanup.push(()=>bridge.close());
 const binding={sessionId:'original',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'},c=bridge.bind(binding);
 const response=fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});await waiting;await bridge.retire(binding.invocationId);release();const result=await response;await result.text();expect(result.ok).toBe(false);expect(submits).toBe(0);
});
it('keeps an approved original turn usable after a long human wait but rechecks live authorization and explicit revocation',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-human-wait-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let now=0,allowed=true,checks=0;const invocationId=randomUUID();
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,authorize:async()=>{checks++;if(!allowed)throw Object.assign(Error('revoked'),{status:403});},call:async()=>{throw Error('not a model request');}});
 await bridge.listen();cleanup.push(()=>bridge.close());const c=bridge.bind({sessionId:'original',agent:'codex',invocationId,sourceRevision:1,model:'fixture'});
 const authorize=()=>fetch(c.baseUrl+'/authorize',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey}});
 expect((await authorize()).status).toBe(204);now=30*60*1000;
 expect((await authorize()).status).toBe(204);expect(checks).toBe(2);
 allowed=false;expect((await authorize()).status).toBe(403);
 allowed=true;bridge.revoke(invocationId);expect((await authorize()).status).toBe(403);
});
it('reconciles the original receipt before continuing after the native reader closes on the terminal SSE event',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-terminal-race-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let completed=false,submits=0;const operations:string[]=[];
 const bridge=new OwnerInferenceBridge({directory,pollMs:2,authorize:async()=>{},call:async(op,input)=>{
  operations.push(op+':'+input.requestId);if(op==='submit')submits++;
  return {id:input.requestId,state:completed?'completed':'streaming',cursor:1,hasMore:false,events:input.after?[]:[{cursor:1,data:Buffer.from(frame).toString('base64')}]};
 }});await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'original',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const send=(input:string)=>fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input})});
 const first=await send('first'),reader=first.body!.getReader();expect(new TextDecoder().decode((await reader.read()).value)).toBe(frame);await reader.cancel();
 // The head finishes after the native provider stopped reading, so the caller
 // must query the original durable receipt instead of rejecting the next turn.
 await new Promise(r=>setTimeout(r,20));completed=true;
 const next=await send('tool result');expect(next.status).toBe(200);expect(await next.text()).toBe(frame);expect(submits).toBe(2);
 expect(operations.at(-2)?.startsWith('poll:')).toBe(true);
});
it('checks the original turn capability at the tool boundary without submitting another inference',async()=>{
 const f=await fixture();
 const check=(headers:Record<string,string>)=>fetch(f.connection.baseUrl+'/authorize',{method:'POST',headers});
 expect((await check({Authorization:'Bearer wrong'})).status).toBe(403);
 expect((await check({Authorization:'Bearer '+f.connection.apiKey,Origin:'https://untrusted.example'})).status).toBe(403);
 expect((await check({Authorization:'Bearer '+f.connection.apiKey})).status).toBe(204);
 f.revoke();expect((await check({Authorization:'Bearer '+f.connection.apiKey})).status).toBe(403);
 expect(f.calls()).toBe(0);expect(f.inputs).toHaveLength(0);
});
async function fixture(){const directory=mkdtempSync(join(tmpdir(),'brain-bridge-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let calls=0,allowed=true;const inputs:any[]=[];const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{if(!allowed)throw Object.assign(Error('revoked'),{status:403});},call:async(op,input)=>{inputs.push({op,input});if(op==='submit')calls++;return {id:'fixed',state:'completed',events:input.after?[]:[{cursor:1,data:Buffer.from(frame).toString('base64')}],cursor:1,hasMore:false};}});await bridge.listen();cleanup.push(()=>bridge.close());const connection=bridge.bind({sessionId:'original',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});return {bridge,connection,inputs,calls:()=>calls,revoke:()=>allowed=false};}
it('passes complete native tool and image input, preserves SSE and deduplicates retrying the same original turn',async()=>{const f=await fixture(),body={model:'fixture',input:[{role:'user',content:[{type:'input_image',image_url:'data:image/png;base64,AA=='}]},{type:'function_call_output',call_id:'original-tool',output:'device result'}],tools:[{type:'function',name:'local_tool',parameters:{type:'object'}}]};const send=()=>fetch(f.connection.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+f.connection.apiKey,'Content-Type':'application/json'},body:JSON.stringify(body)});expect(await(await send()).text()).toBe(frame);expect(await(await send()).text()).toBe(frame);expect(f.calls()).toBe(1);expect(f.inputs.find(v=>v.op==='submit').input).toMatchObject({sessionId:'original',agent:'codex',sourceRevision:1,body});});
it('rejects invalid capability, caller origins and revoked Sessions before returning events',async()=>{const f=await fixture();const request=(headers:Record<string,string>)=>fetch(f.connection.baseUrl+'/responses',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify({model:'fixture'})});expect((await request({Authorization:'Bearer wrong'})).status).toBe(403);expect((await request({Authorization:'Bearer '+f.connection.apiKey,Origin:'https://attacker.example'})).status).toBe(403);f.revoke();expect((await request({Authorization:'Bearer '+f.connection.apiKey})).status).toBe(403);expect(f.calls()).toBe(0);});
it('queries a lost submission receipt before retry and never automatically resubmits unknown work',async()=>{const directory=mkdtempSync(join(tmpdir(),'brain-lost-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let submits=0,polls=0;const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async op=>{if(op==='submit'){submits++;throw Error('response lost');}polls++;throw Object.assign(Error('unknown'),{status:404});}});await bridge.listen();cleanup.push(()=>bridge.close());const c=bridge.bind({sessionId:'session',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});for(let i=0;i<2;i++){const res=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});await res.text();expect(res.status).toBe(404);}expect(submits).toBe(1);expect(polls).toBe(2);});
it('rejects an event gap before exposing a truncated native stream',async()=>{const directory=mkdtempSync(join(tmpdir(),'brain-gap-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async()=>({id:'gap',state:'completed',cursor:2,hasMore:false,events:[{cursor:2,data:Buffer.from(frame).toString('base64')}]})});await bridge.listen();cleanup.push(()=>bridge.close());const c=bridge.bind({sessionId:'session',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});const res=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});expect(res.status).toBe(502);expect(await res.text()).not.toContain('response.completed');});

it('blocks a changed retry body within an uncertain original invocation, including after bridge restart',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-uncertain-invocation-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));let submits=0;
 const binding={sessionId:'session',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'};
 const call=async(op:string)=>{if(op==='submit')submits++;return {id:'unknown',state:'unknown',cursor:0,events:[],hasMore:false};};
 let bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call});await bridge.listen();
 const send=async(c:any,nonce:number)=>{const response=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',metadata:{retry_nonce:nonce}})});await response.text();return response.status;};
 try{
  const c=bridge.bind(binding);expect(await send(c,1)).toBe(400);expect(await send(c,2)).toBe(409);expect(submits).toBe(1);
  await bridge.close();bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call});await bridge.listen();
  expect(await send(bridge.bind(binding),3)).toBe(409);expect(submits).toBe(1);
 }finally{await bridge.close();}
});
it('allows a new tool-result request only after the preceding response completes',async()=>{
 const f=await fixture();
 for(const input of ['first request','subsequent tool result']){const res=await fetch(f.connection.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+f.connection.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input})});expect(await res.text()).toBe(frame);}
 expect(f.calls()).toBe(2);
});
it('does not rebind a completed original invocation to a different Session or source for its next model request',async()=>{
 const f=await fixture(),invocationId=randomUUID();
 const first=f.bridge.bind({sessionId:'original',agent:'codex',invocationId,sourceRevision:1,model:'fixture'});
 const send=async(c:any,text:string)=>{const res=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input:text})});await res.text();return res.status;};
 expect(await send(first,'first')).toBe(200);
 const changed=f.bridge.bind({sessionId:'different',agent:'codex',invocationId,sourceRevision:2,model:'fixture'});
 expect(await send(changed,'second')).toBe(409);expect(f.calls()).toBe(1);
});

it('retires an ended native request behind a gateway that masks missing receipts, only on head acknowledgement',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-ended-missing-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const binding={sessionId:'original',agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'};
 let reachable=false;
 const calls:Array<[string,string]>=[];
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,input)=>{
  calls.push([op,input.requestId]);
  if(op==='cancel'&&reachable)return {id:'cancel-receipt',state:'cancelled',cursor:0,events:[]};
  throw Object.assign(Error('gateway unavailable'),{status:503});
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const conn=bridge.bind(binding);
 const r=await fetch(conn.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+conn.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
 await r.text();
 await expect(bridge.retire(binding.invocationId)).rejects.toMatchObject({status:503});expect(bridge.confirmed(binding.invocationId)).toBe(false);
 reachable=true;await bridge.retire(binding.invocationId);
 expect(bridge.confirmed(binding.invocationId)).toBe(true);
 expect(new Set(calls.map(x=>x[1])).size).toBe(1);
 expect(calls.filter(x=>x[0]==='submit')).toHaveLength(1);
});

it('isolates an uncertain invocation only after its original head confirms every model request ended',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-fuel-isolation-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const calls:string[]=[];let terminal=false;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,input)=>{
   calls.push(op);
   return {id:input.requestId,state:terminal?'completed':'unknown',cursor:0,events:[]};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const binding={invocationId:randomUUID(),sessionId:'original',agent:'codex',model:'fixture',sourceRevision:0,headId:randomUUID()};
 const c=bridge.bind(binding),res=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
 await res.text();
 expect(await bridge.confirmForIsolation(binding)).toBe(false);
 terminal=true;expect(await bridge.confirmForIsolation(binding)).toBe(true);
 expect(()=>bridge.bind(binding)).toThrow();
 expect(calls).toEqual(['submit','poll','poll']);
});

it('sends only the proven-ended scoped reservation digest and accepts only a provider acknowledgement',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-scoped-resolve-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const calls:Array<{op:string;input:any}>=[],jobId=randomUUID();let reachable=false;
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,input)=>{
  calls.push({op,input});
  if(op==='resolve-scoped-reservation'&&reachable)return {id:jobId,state:'cancelled'};
  throw Object.assign(Error('unavailable'),{status:503});
 }});
 cleanup.push(()=>bridge.close());await bridge.listen();
 const binding={invocationId:randomUUID(),sessionId:'original',agent:'codex',model:'fixture',sourceRevision:0,headId:randomUUID()};
 const c=bridge.bind(binding),res=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
 await res.text();
 await expect(bridge.confirmForIsolation(binding)).rejects.toMatchObject({status:503});
 expect(calls.map(c=>c.op)).toEqual(['submit','poll','poll']);
 await expect(bridge.confirmForIsolation(binding,1)).rejects.toMatchObject({status:503});
 expect(bridge.confirmed(binding.invocationId)).toBe(false);
 reachable=true;expect(await bridge.confirmForIsolation(binding,1)).toBe(true);
 const {model,...source}=binding;
 const expected={...source,requestId:calls[0].input.requestId,revision:1,fingerprint:createHash('sha256').update('{"model":"fixture"}').digest('hex')};
 expect(calls.slice(-2)).toEqual([{op:'resolve-scoped-reservation',input:expected},{op:'resolve-scoped-reservation',input:expected}]);
 expect(bridge.confirmed(binding.invocationId)).toBe(true);
});

it('authorizes once per model request, independent of stream pages or chunk count',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-receipt-batch-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let checks=0;
 const events=Array.from({length:48},(_,i)=>({cursor:i+1,data:Buffer.from(frame).toString('base64')}));
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{checks++;},call:async()=>({id:'batch',state:'completed',cursor:48,events})});
 cleanup.push(()=>bridge.close());await bridge.listen();
 const c=bridge.bind({sessionId:'original',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const res=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'})});
 expect(await res.text()).toBe(frame.repeat(48));expect(checks).toBe(1);
});

async function blockedDelivery(cloud:()=>Promise<void>=async()=>{},route:()=>Promise<void>=async()=>{},clock?:{now:()=>number;onWrite:()=>void},lastChunk=false){
 const directory=mkdtempSync(join(tmpdir(),'brain-blocked-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const chunks:string[]=[],operations:Array<[string,string]>=[];let markBlocked!:()=>void;
 const blocked=new Promise<void>(resolve=>markBlocked=resolve);
 const socket=Object.assign(new EventEmitter(),{
  headersSent:false,destroyed:false,
  writeHead(){this.headersSent=true;},
  write(chunk:Buffer){chunks.push(chunk.toString());clock?.onWrite();markBlocked();return false;},
  destroy(){this.destroyed=true;},end(){}
 });
 const bridge=new OwnerInferenceBridge({directory,now:clock?.now,authorize:cloud,call:async(op,input)=>{
  operations.push([op,input.requestId]);
  const events=[{cursor:1,data:'YQ=='},...lastChunk?[]:[{cursor:2,data:'Yg=='}]];
  return {id:'blocked',state:'completed',cursor:events.length,events};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const invocationId=randomUUID(),connection=bridge.bind({sessionId:'s',agent:'codex-native',invocationId,sourceRevision:1,model:'fixture'});
 const guard={signal:new AbortController().signal,assertLocal:()=>{},assertActive:route};
 const streaming=bridge.respond(connection.apiKey,{model:'fixture'},socket as unknown as ServerResponse,guard);
 await blocked;
 return {bridge,connection,invocationId,socket,chunks,streaming,operations};
}
it('ends a backpressured delivery when its bridge capability is revoked without waiting for a drain',async()=>{
 const f=await blockedDelivery(),rejected=expect(f.streaming).rejects.toMatchObject({status:403});
 f.bridge.revoke(f.invocationId);await rejected;
 expect(f.chunks).toEqual(['a']);expect(f.bridge.confirmed(f.invocationId)).toBe(false);
});
it('closes a completed delivery after the last blocked chunk without a remote recheck',async()=>{
 let checks=0;
 const f=await blockedDelivery(async()=>{checks++;},undefined,undefined,true);
 const beforeDrain=checks;
 f.socket.emit('drain');await f.streaming;
 expect(checks).toBe(beforeDrain);
 expect(f.chunks).toEqual(['a']);
});
it('cancels delivery on an explicit native route loss without probing after backpressure',async()=>{
 const f=await blockedDelivery();
 const rejected=expect(f.streaming).rejects.toMatchObject({status:403});
 f.bridge.revoke(f.invocationId);f.socket.emit('drain');await rejected;
 expect(f.chunks).toEqual(['a']);expect(f.bridge.confirmed(f.invocationId)).toBe(false);
});
it('stops a blocked reader immediately when another tool-boundary check observes revocation',async()=>{
 let allowed=true;
 const f=await blockedDelivery(async()=>{if(!allowed)throw Object.assign(Error('grant lost'),{status:403});});
 const rejected=expect(f.streaming).rejects.toMatchObject({status:403});
 allowed=false;
 const check=await fetch(f.connection.baseUrl+'/authorize',{method:'POST',headers:{Authorization:'Bearer '+f.connection.apiKey}});
 expect(check.status).toBe(403);await rejected;
 expect(f.chunks).toEqual(['a']);expect(f.bridge.confirmed(f.invocationId)).toBe(false);
});

it('lets a disconnected in-flight submission settle once and reconnects only to the original receipt',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-detached-submit-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const operations:Array<[string,string]>=[];let release!:()=>void,entered!:()=>void;
 const submitted=new Promise<void>(resolve=>entered=resolve),blocked=new Promise<void>(resolve=>release=resolve);
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{},call:async(op,input)=>{
  operations.push([op,input.requestId]);if(op==='submit'){entered();await blocked;}
  return {id:'original',state:'completed',cursor:1,events:[{cursor:1,data:Buffer.from(frame).toString('base64')}]};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'native-original',agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const post=(signal?:AbortSignal)=>fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture'}),signal});
 const controller=new AbortController(),first=post(controller.signal).catch(()=>null);
 try{await submitted;controller.abort();expect(await first).toBeNull();}finally{release();}
 const retry=await post();expect(await retry.text()).toBe(frame);
 expect(operations.map(([op])=>op)).toEqual(['submit','poll']);
 expect(new Set(operations.map(([,requestId])=>requestId)).size).toBe(1);
});

it('detaches a reader that never drains at the original response deadline and reuses its receipt',async()=>{
 let now=0;
 const f=await blockedDelivery(undefined,undefined,{now:()=>now,onWrite:()=>{now=600_000-20;}});
 const status=f.streaming.then(()=>200,(error:{status:number})=>error.status);
 try{
  expect(await Promise.race([status,new Promise(resolve=>setTimeout(()=>resolve('reader still attached'),250))])).toBe(504);
  expect(f.socket.destroyed).toBe(true);expect(f.socket.listenerCount('drain')).toBe(0);expect(f.bridge.confirmed(f.invocationId)).toBe(false);
  const c=f.connection;
  const retry=await fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:'{"model":"fixture"}'});
  expect(await retry.text()).toBe('ab');expect(f.operations.map(([op])=>op)).toEqual(['submit','poll']);
  expect(new Set(f.operations.map(([,id])=>id)).size).toBe(1);
 }finally{f.bridge.revoke(f.invocationId);await status;}
});
it('does not repeat an established connection check while delivering slow chunks',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-proof-time-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let now=0,allowed=true;const chunks:string[]=[];
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,authorize:async()=>{if(!allowed)throw Object.assign(Error('revoked'),{status:403});},call:async()=>({
  id:'r',state:'completed',cursor:2,events:[{cursor:1,data:'YQ=='},{cursor:2,data:'Yg=='}]
 })});await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'s',agent:'codex-native',invocationId:randomUUID(),sourceRevision:1,model:'fixture'});
 const socket=Object.assign(new EventEmitter(),{headersSent:false,destroyed:false,writeHead(){this.headersSent=true;},
  write(chunk:Buffer){chunks.push(chunk.toString());now+=600;allowed=false;return true;},end(){}});
 const guard={signal:new AbortController().signal,assertLocal:()=>{},assertActive:async()=>{now+=600;}};
 await bridge.respond(c.apiKey,{model:'fixture'},socket as unknown as ServerResponse,guard);
 expect(chunks).toEqual(['a','b']);
});

it('expires an unused owned Server steer grant when its original model generation finishes naturally',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'owned-steer-grant-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const submitted:string[]=[],finished=new Set<string>(),cancel=vi.fn();
 const bridge=new OwnerInferenceBridge({directory,pollMs:5,authorize:async()=>{},call:async(op,v)=>{
  if(op==='submit')submitted.push(v.requestId);
  if(op==='cancel'){cancel();finished.add(v.requestId);}
  return {id:v.requestId,state:finished.has(v.requestId)?'completed':'streaming',cursor:1,
   events:v.after>=1?[]:[{cursor:1,data:Buffer.from(': working\n\n').toString('base64')}]};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const binding={sessionId:'server',agent:'codex',invocationId:randomUUID(),sourceRevision:1,model:'fixture'};
 expect(()=>bridge.allowOwnedSteer(bridge.bind(binding).apiKey)).toThrow();
 const c=bridge.bind(binding,true);
 const send=(input:unknown[])=>fetch(c.baseUrl+'/responses',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'fixture',input})});
 const user=(text:string)=>({role:'user',content:[{type:'input_text',text}]});
 const initial=[user('task')],tool=[...initial,{type:'function_call_output',call_id:'c',output:'result'}];
 const close=async(res:Response)=>{const reader=res.body!.getReader();await reader.read();await reader.cancel();};
 await close(await send(initial));bridge.allowOwnedSteer(c.apiKey);finished.add(submitted[0]);
 await close(await send(tool));
 const res=await send([...tool,user('later without a new receipt')]);await res.body?.cancel();
 expect(res.status).toBe(409);expect(cancel).not.toHaveBeenCalled();expect(submitted).toHaveLength(2);
});

it.each([[true,0,1],[false,0,1],[true,1100,1]] as const)('uses one host connection without legacy team-page negotiation (negotiated=%s, poll ms=%i)',async (fused,latency,checks)=>{
 const directory=mkdtempSync(join(tmpdir(),'team-page-read-'));
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const authorize=vi.fn(async()=>{}),route=vi.fn(async()=>{}),polls:boolean[]=[];
 let page=0,now=0;
 const bridge=new OwnerInferenceBridge({directory,now:()=>now,pollMs:0,authorize,call:async(op,input)=>{
  if(op==='poll'){polls.push(input.activeTeamPage===true);now+=latency;}
  const cursor=++page;
  return {id:'same-job',state:cursor===4?'completed':'streaming',hasMore:cursor<4,cursor,
   ...(fused?{activeTeamPages:true}:{}),events:[{cursor,data:'YQ=='}]};
 }});
 await bridge.listen();cleanup.push(()=>bridge.close());
 const c=bridge.bind({sessionId:'native',agent:'codex-native',invocationId:randomUUID(),model:'fixture',modelId:'fixture',sourceRevision:1});
 const output:Buffer[]=[];
 const socket=Object.assign(new EventEmitter(),{headersSent:false,destroyed:false,writeHead(){this.headersSent=true;},write(chunk:Buffer){output.push(chunk);return true;},end(){}});
 await bridge.respond(c.apiKey,{model:'fixture'},socket as unknown as ServerResponse,{signal:new AbortController().signal,assertLocal(){},assertActive:route});
 expect(polls).toEqual([false,false,false]);
 expect(Buffer.concat(output).toString()).toBe('aaaa');
 expect(authorize).toHaveBeenCalledTimes(checks);
 expect(route).toHaveBeenCalledTimes(1);
});

it.each([false,true])('distinguishes a closed response reader from a revoked capability (revoked=%s)',async revoked=>{
 const directory=mkdtempSync(join(tmpdir(),'brain-reader-stop-'));cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 let notify!:()=>void,finish!:()=>void;
 const entered=new Promise<void>(resolve=>{notify=resolve;}),released=new Promise<void>(resolve=>{finish=resolve;});
 const bridge=new OwnerInferenceBridge({directory,authorize:async()=>{notify();await released;},call:async()=>{throw Error('unexpected submit');}});
 await bridge.listen();cleanup.push(()=>bridge.close());const invocationId=randomUUID();
 const conn=bridge.bind({sessionId:'thread',agent:'codex-native',invocationId,sourceRevision:1,model:'fixture'});
 const res=new EventEmitter() as ServerResponse;
 const result=bridge.respond(conn.apiKey,{model:'fixture'},res);
 await entered;if(revoked)bridge.revoke(invocationId);else res.emit('close');finish();
 await expect(result).rejects.toMatchObject({status:revoked?403:499});
});
