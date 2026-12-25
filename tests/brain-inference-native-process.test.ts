import {afterEach, expect, it, vi} from 'vitest';
import {copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {NativeInferenceProcess} from '../src/server/brain-inference/native-process';

const directories:string[]=[];
afterEach(()=>{for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});});
function helper(program:string,proxy?:()=>string|undefined){
 const directory=mkdtempSync(join(tmpdir(),'brain-native-wire-'));directories.push(directory);
 const path=join(directory,'fixture.cjs');writeFileSync(path,program);
 return new NativeInferenceProcess({executable:process.execPath,args:[path],headerTimeoutMs:3000,proxy});
}
const prelude="let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>input+=s);process.stdin.on('end',()=>{const request=JSON.parse(input);";
it.each(['responses','status'] as const)('uses the operation budget for a pending %s helper',async operation=>{
 const wallTimeout=setTimeout;
 const directory=mkdtempSync(join(tmpdir(),'brain-slow-model-'));directories.push(directory);
 const path=join(directory,'fixture.cjs'),ready=join(directory,'ready'),release=join(directory,'release');
 writeFileSync(path,prelude+`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(ready)},'ready');
 const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(release)}))return;clearInterval(timer);
 process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'text/event-stream'})+'\\n'+'data: {"type":"response.completed"}\\n\\n');},10);});`);
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 const native=new NativeInferenceProcess({executable:process.execPath,args:[path]}),controller=new AbortController();
 const input=operation==='responses'?{operation,expectedIdentity:'a'.repeat(64),body:{model:'fixture'}}:{operation};
 const pending=native.request(input,controller.signal)
  .then(async response=>({status:response.status,text:await response.text()}),error=>({error}));
 try{
  const started=Date.now();
  while(!existsSync(ready)&&Date.now()-started<3000)await new Promise(resolve=>wallTimeout(resolve,10));
  expect(existsSync(ready)).toBe(true);
  await vi.advanceTimersByTimeAsync(61_000);
  writeFileSync(release,'return the original response');
  expect(await pending).toEqual(operation==='responses'
   ?{status:200,text:'data: {"type":"response.completed"}\n\n'}
   :{error:expect.objectContaining({code:'native_unavailable'})});
 }finally{
  controller.abort();await vi.advanceTimersByTimeAsync(2001);vi.useRealTimers();
  await native.responseStopped(controller.signal);
 }
},10000);
it('requires an account identity before starting inference',async()=>{
 const native=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'application/json'})+'\\n{}');});`);
 await expect(native.request({operation:'responses',body:{model:'example'}},new AbortController().signal)).rejects.toThrow();
});
it('accepts only an identity-bound read-only model catalog operation',async()=>{
 const native=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'application/json'})+'\\n'+JSON.stringify({operation:request.operation,identity:request.expectedIdentity,models:[{id:'fixture',efforts:['low','high'],defaultEffort:'high'}]}));});`);
 const response=await native.request({operation:'models',expectedIdentity:'a'.repeat(64)},new AbortController().signal);
 expect(await response.json()).toEqual({operation:'models',identity:'a'.repeat(64),models:[{id:'fixture',efforts:['low','high'],defaultEffort:'high'}]});
 await expect(native.request({operation:'models'},new AbortController().signal)).rejects.toThrow();
 await expect(native.request({operation:'models',expectedIdentity:'a'.repeat(64),body:{url:'https://untrusted.invalid'}},new AbortController().signal)).rejects.toThrow();
});
it('preserves native model tool events and receives the untouched original Agent request',async()=>{
 const process=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'text/event-stream'})+'\\n');
 process.stdout.write('event: response.output_item.done\\ndata: '+JSON.stringify({type:'response.output_item.done',item:{type:'function_call',call_id:'tool-1',name:request.body.tools[0].name,arguments:JSON.stringify({path:request.body.input[0].content})}})+'\\n\\n');});`);
 const response=await process.request({operation:'responses',expectedIdentity:'a'.repeat(64),body:{model:'example',input:[{content:'/receiver/project/result.txt'}],tools:[{type:'function',name:'write_file'}]}},new AbortController().signal);
 expect(response.status).toBe(200);
 expect(await response.text()).toBe('event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"type":"function_call","call_id":"tool-1","name":"write_file","arguments":"{\\"path\\":\\"/receiver/project/result.txt\\"}"}}\n\n');
});
it('does not replay or replace a failed native request and hides stderr',async()=>{
 const process=helper(prelude+`process.stderr.write('private-native-diagnostic');process.exit(7);});`);
 await expect(process.request({operation:'status'},new AbortController().signal)).rejects.toMatchObject({code:'native_unavailable'});
});
it('rejects a malformed native preamble without returning its private content',async()=>{
 const process=helper(prelude+`process.stdout.write('private-native-content\\n');});`);
 try{await process.request({operation:'status'},new AbortController().signal);expect.fail('must reject');}
 catch(error){expect(error).toMatchObject({code:'native_protocol_error'});expect(String(error)).not.toContain('private-native-content');}
});
it('cancels the owned helper and closes an already started native stream',async()=>{
 const process=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'text/event-stream'})+'\\n');process.stdout.write(': started\\n\\n');setInterval(()=>{},1000);});`);
 const controller=new AbortController();
 const response=await process.request({operation:'responses',expectedIdentity:'a'.repeat(64),body:{model:'example'}},controller.signal);
 const reader=response.body!.getReader();expect((await reader.read()).done).toBe(false);
 const other=new AbortController();
 const concurrent=await process.request({operation:'responses',expectedIdentity:'a'.repeat(64),body:{model:'example'}},other.signal);
 try{
  expect(await process.responseStopped(controller.signal)).toBe(false);
  controller.abort();await expect(reader.read()).rejects.toMatchObject({name:'AbortError'});
  expect(await process.responseStopped(controller.signal)).toBe(true);
  expect(await process.responseStopped(other.signal)).toBe(false);
 }finally{other.abort();await concurrent.body?.cancel().catch(()=>{});await process.responseStopped(other.signal);}
});
it('keeps a truncated native stream failed rather than reporting successful completion',async()=>{
 const process=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'text/event-stream'})+'\\n: partial\\n\\n',()=>process.exit(4));});`);
 const response=await process.request({operation:'responses',expectedIdentity:'a'.repeat(64),body:{model:'example'}},new AbortController().signal);
 await expect(response.text()).rejects.toMatchObject({code:'native_unavailable'});
});
it('rejects a response status that cannot carry a body without leaving the caller hanging',async()=>{
 const process=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:204,contentType:'application/json'})+'\\n');});`);
 await expect(process.request({operation:'status'},new AbortController().signal)).rejects.toMatchObject({code:'native_protocol_error'});
},1000);
it('does not launch an already cancelled model request',async()=>{
 const process=new NativeInferenceProcess({executable:'/missing/native-helper'}),controller=new AbortController();controller.abort();
 await expect(process.request({operation:'status'},controller.signal)).rejects.toMatchObject({name:'AbortError'});
});

it('applies an explicitly configured proxy only to the native child without changing the host environment',async()=>{
 const before=process.env.HTTPS_PROXY;
 const native=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'application/json'})+'\\n'+JSON.stringify({https:process.env.HTTPS_PROXY,http:process.env.http_proxy,all:process.env.ALL_PROXY}));});`,()=> 'http://127.0.0.1:17890');
 const result=await native.request({operation:'status'},new AbortController().signal);
 expect(await result.json()).toEqual({https:'http://127.0.0.1:17890',http:'http://127.0.0.1:17890',all:'http://127.0.0.1:17890'});
 expect(process.env.HTTPS_PROXY).toBe(before);
});
it('rejects proxy configuration failure before starting a native inference',async()=>{
 const native=new NativeInferenceProcess({executable:'/missing/native-helper',proxy:()=>{throw Error('Invalid native proxy configuration');}});
 await expect(native.request({operation:'status'},new AbortController().signal)).rejects.toThrow('Invalid native proxy configuration');
});

it.skipIf(process.platform!=='darwin')('withholds stopped evidence while a native helper from an earlier install is still running',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'brain-previous-install-'));directories.push(dir);
 const executable=join(dir,'cloustra-native-inference');copyFileSync('/bin/cat',executable);
 const native=new NativeInferenceProcess({executable:'/current/install/cloustra-native-inference'});
 const child=spawn(executable,[],{stdio:['pipe','ignore','ignore']}),exited=once(child,'exit');
 try{
  await once(child,'spawn');
  expect(await native.helpersStopped()).toBe(false);
 }finally{child.stdin.end();await exited;}
 await expect.poll(()=>native.helpersStopped(),{timeout:3000}).toBe(true);
});

it('writes the entire multi-MiB request to the identity-bound native helper',async()=>{
 const native=helper(prelude+`process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'application/json'})+'\\n'+JSON.stringify({length:request.body.input.length,identity:request.expectedIdentity}));});`);
 const identity='a'.repeat(64),input='a'.repeat(33*1024*1024);
 const res=await native.request({operation:'responses',expectedIdentity:identity,body:{model:'fixture',input}},new AbortController().signal);
 expect(await res.json()).toEqual({length:input.length,identity});
});
