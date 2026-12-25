import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NativeInferenceProcess} from '../src/server/brain-inference/native-process';
const dirs:string[]=[];
afterEach(()=>dirs.splice(0).forEach(p=>rmSync(p,{recursive:true,force:true})));
function fixture(config="qualified-config"){
 const dir=mkdtempSync(join(tmpdir(),'native-qualification-'));dirs.push(dir);
 const file=join(dir,'helper.cjs'),calls=join(dir,'calls');
 writeFileSync(file,`let s='';process.stdin.on('data',b=>s+=b);process.stdin.on('end',()=>{const r=JSON.parse(s);require('fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify(r)+'\\n');process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'application/json'})+'\\n'+JSON.stringify(r.operation==='status'?{identity:'a'.repeat(64),qualification:{config:${JSON.stringify(config)}}}:{reused:r.qualification?.config==='qualified-config'}));});`);
 return {native:new NativeInferenceProcess({executable:process.execPath,args:[file]}),calls:()=>readFileSync(calls,'utf8').trim().split('\n').map(s=>JSON.parse(s))};
}
it('qualifies once for concurrent status requests and keeps qualification private',async()=>{
 const f=fixture(),signal=new AbortController().signal;
 const statuses=await Promise.all([f.native.request({operation:'status'},signal),f.native.request({operation:'status'},signal)]);
 expect(await Promise.all(statuses.map(r=>r.json()))).toEqual([{identity:'a'.repeat(64)},{identity:'a'.repeat(64)}]);
 expect(f.calls()).toHaveLength(1);
 expect(await (await f.native.request({operation:'models',expectedIdentity:'a'.repeat(64)},signal)).json()).toEqual({reused:true});
});
it('invalidates qualification so the next supply inspects again',async()=>{
 const f=fixture(),signal=new AbortController().signal;
 await (await f.native.request({operation:'status'},signal)).json();
 f.native.invalidate();
 await (await f.native.request({operation:'status'},signal)).json();
 expect(f.calls().map(r=>r.operation)).toEqual(['status','status']);
});
it('does not let callers supply or leak private qualification',async()=>{
 const f=fixture();
 await expect(f.native.request({operation:'models',expectedIdentity:'a'.repeat(64),qualification:{config:'external'}} as any,new AbortController().signal)).rejects.toThrow();
});
it('does not install a stale first qualification when login changes during it',async()=>{
 const f=fixture(),signal=new AbortController().signal;
 const pending=f.native.request({operation:'status'},signal);
 f.native.invalidate();
 await expect(pending).rejects.toMatchObject({code:'native_unavailable'});
 await (await f.native.request({operation:'status'},signal)).json();
 expect(await (await f.native.request({operation:'models',expectedIdentity:'a'.repeat(64)},signal)).json()).toEqual({reused:true});
});
it('caller cancellation does not cancel a concurrent first status reader',async()=>{
 const f=fixture(),controller=new AbortController();
 const cancelled=f.native.request({operation:'status'},controller.signal);
 const normal=f.native.request({operation:'status'},new AbortController().signal);
 controller.abort();
 await expect(cancelled).rejects.toMatchObject({name:'AbortError'});
 expect(await (await normal).json()).toEqual({identity:'a'.repeat(64)});
 expect(f.calls()).toHaveLength(1);
});
it('rejects a stale request identity instead of attaching another login qualification',async()=>{
 const f=fixture(),signal=new AbortController().signal;
 await (await f.native.request({operation:'status'},signal)).json();
 await expect(f.native.request({operation:'models',expectedIdentity:'b'.repeat(64)},signal)).rejects.toMatchObject({code:'native_unavailable'});
 expect(f.calls()).toHaveLength(1);
});

it('private qualification does not reduce the allowed model context size',async()=>{
 const f=fixture('x'.repeat(200_000)),signal=new AbortController().signal;
 await (await f.native.request({operation:'status'},signal)).json();
 const result=await f.native.request({operation:'responses',expectedIdentity:'a'.repeat(64),body:{input:'x'.repeat(32*1024*1024-512)}},signal);
 expect(result.ok).toBe(true);
});
it('login invalidation aborts an active native stream without polling its chunks',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-invalidation-'));dirs.push(dir);
 const file=join(dir,'stream.cjs');
 writeFileSync(file,`process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write(JSON.stringify({protocol:1,status:200,contentType:'text/event-stream'})+'\\n: started\\n\\n');setInterval(()=>{},1000);});`);
 const native=new NativeInferenceProcess({executable:process.execPath,args:[file]}),controller=new AbortController();
 const response=await native.request({operation:'responses',expectedIdentity:'a'.repeat(64),body:{}},controller.signal);
 const reader=response.body!.getReader();await reader.read();
 const pending=reader.read();native.invalidate();
 await expect(pending).rejects.toMatchObject({code:'native_unavailable'});
 controller.abort();expect(await native.responseStopped(controller.signal)).toBe(true);
});
