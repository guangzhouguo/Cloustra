import {it,expect,afterEach} from 'vitest';
import {randomUUID} from 'node:crypto';
import {NativeBrowserBroker} from '../src/server/browser/human/broker.js';
const brokers:NativeBrowserBroker[]=[];
const make=()=>{const b=new NativeBrowserBroker({timeoutMs:1000});brokers.push(b);return b;};
afterEach(()=>brokers.splice(0).forEach(b=>b.close()));
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const client=()=>({clientId:randomUUID(),label:'Cloustra'});
it('requires an online native client and an explicit target when multiple clients exist',async()=>{
 const b=make();await expect(b.factory({taskId:randomUUID(),url:'https://example.com'})).rejects.toThrow(/云舱/);
 b.exchange('a',client());b.exchange('b',client());
 await expect(b.factory({taskId:randomUUID(),url:'https://example.com'})).rejects.toThrow(/选择/);
});
it('keeps command identity over lost response, rejects a different owner, and preserves the native page ID',async()=>{
 const b=make(),c=client(),taskId=randomUUID();b.exchange('a',c);
 const opening=b.factory({taskId,url:'https://example.com',clientId:c.clientId});await tick();
 const job=b.exchange('a',c).job!;expect(job.kind).toBe('open');expect(b.exchange('a',c).job?.id).toBe(job.id);
 expect(()=>b.exchange('b',c)).toThrow(/设备/);
 const info={pageId:randomUUID(),epoch:randomUUID(),origin:'https://example.com',pages:[]};
 b.exchange('a',{...c,result:{id:job.id,ok:true,info}});const runtime=await opening;
 expect(runtime.info().pageId).toBe(info.pageId);
 expect(runtime.clientId).toBe(c.clientId);
 const reading=runtime.read();await tick();const read=b.exchange('a',c).job!;
 b.exchange('a',{...c,result:{id:read.id,ok:true,info,value:{text:'Original page'}}});
 expect(await reading).toEqual({text:'Original page'});
 // A repeated receipt is harmless and cannot create another operation.
 expect(b.exchange('a',{...c,result:{id:read.id,ok:true,info}}).job).toBeNull();
});
it('expires an unacknowledged operation without silently reissuing it as a new command',async()=>{
 const b=new NativeBrowserBroker({timeoutMs:20});brokers.push(b);const c=client();b.exchange('a',c);
 const open=b.factory({taskId:randomUUID(),url:'https://example.com',clientId:c.clientId});await tick();const old=b.exchange('a',c).job!;
 await expect(open).rejects.toThrow(/确认/);
 expect(b.exchange('a',c).job?.id).not.toBe(old.id);
});

it('receives original-client tab loss while an ordinary heartbeat does not lose its session',async()=>{const b=make(),c=client(),taskId=randomUUID();b.exchange('a',c);const opened=b.factory({taskId,url:'https://example.com',clientId:c.clientId});await tick();const job=b.exchange('a',c).job!;b.exchange('a',{...c,result:{id:job.id,ok:true,info:{pageId:randomUUID(),epoch:randomUUID(),origin:'https://example.com',pages:[]}}});const runtime=await opened;expect(runtime.alive()).toBe(true);b.exchange('a',c);expect(runtime.alive()).toBe(true);b.exchange('a',{...c,lostTasks:[taskId]} as any);expect(runtime.alive()).toBe(false);});
