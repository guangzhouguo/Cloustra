import {afterEach,expect,it} from 'vitest';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function processProbe(){
 const child=spawn(process.execPath,[resolve('diagnostics/uw-ordinary-chat/mcp.mjs')],{stdio:['pipe','pipe','pipe'],env:{PATH:process.env.PATH,PROBE_SECRET:'must-not-escape'}});
 const lines=createInterface({input:child.stdout}),pending=new Map<number,{resolve:(value:any)=>void;reject:(error:Error)=>void}>();
 let next=0,errors='';const responses:any[]=[];child.stderr.on('data',chunk=>{errors+=chunk;});
 lines.on('line',line=>{let value:any;try{value=JSON.parse(line);}catch{for(const p of pending.values())p.reject(Error('Non-JSON stdout'));return;}responses.push(value);pending.get(value.id)?.resolve(value);pending.delete(value.id);});
 child.on('exit',()=>{for(const p of pending.values())p.reject(Error(`Probe exited: ${errors}`));pending.clear();});
 cleanup.push(async()=>{lines.close();if(child.exitCode===null&&child.signalCode===null){const done=once(child,'exit');child.stdin.end();await done;}});
 const rpc=(method:string,params?:unknown)=>new Promise<any>((resolve,reject)=>{
  if(child.exitCode!==null){reject(Error(`Probe exited: ${errors}`));return;}
  const id=++next;pending.set(id,{resolve,reject});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,...(params===undefined?{}:{params})})+'\n');
 });
 const initialize=()=>rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'probe-test',version:'1'}});
 return {child,rpc,initialize,responses,errors:()=>errors};
}

it('exposes only the inert probe tool and versioned UI resource over a real MCP process',async()=>{
 const p=processProbe();expect((await p.initialize()).result).toMatchObject({protocolVersion:'2025-06-18',capabilities:{tools:{},resources:{}}});
 p.child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
 const tools=(await p.rpc('tools/list')).result.tools;
 expect(tools.map((t:any)=>t.name)).toEqual(['uw_open_chat_probe']);
 expect(tools[0]).toMatchObject({_meta:{ui:{resourceUri:'ui://uw-ordinary-chat/probe-v1'},'openai/ui':{entrypoints:[{type:'thread'}]}}});
 const opened=(await p.rpc('tools/call',{name:'uw_open_chat_probe',arguments:{}})).result;
 expect(opened.isError).not.toBe(true);expect(opened.structuredContent).toEqual({status:'not-verified'});
 const resources=(await p.rpc('resources/list')).result.resources;
 expect(resources).toHaveLength(1);expect(resources[0].uri).toBe('ui://uw-ordinary-chat/probe-v1');
 const resource=(await p.rpc('resources/read',{uri:resources[0].uri})).result.contents[0];
 expect(resource.mimeType).toBe('text/html;profile=mcp-app');expect(resource.text).toMatch(/<!doctype html>/i);
 expect(JSON.stringify(resource)).not.toContain('must-not-escape');expect(p.errors()).toBe('');
});

it('rejects uninitialized access, arbitrary tools, unknown fields and filesystem resources',async()=>{
 const p=processProbe();expect((await p.rpc('tools/list')).error.code).toBe(-32000);await p.initialize();
 for(const name of ['shell','butler_read_session','send_message_to_thread'])expect((await p.rpc('tools/call',{name,arguments:{}})).result.isError).toBe(true);
 expect((await p.rpc('tools/call',{name:'uw_open_chat_probe',arguments:{prompt:'do not send'}})).result.isError).toBe(true);
 for(const uri of ['file:///etc/passwd','ui://other','ui://uw-ordinary-chat/probe-v1?file=secret'])expect((await p.rpc('resources/read',{uri})).error.code).toBe(-32602);
 expect((await p.rpc('resources/read',{uri:'ui://uw-ordinary-chat/probe-v1',file:'/etc/passwd'})).error.code).toBe(-32602);
 expect((await p.rpc('exec',{command:'whoami'})).error.code).toBe(-32601);
});

it('accepts standard discovery metadata but rejects unknown business fields and unsupported cursors',async()=>{
 const p=processProbe();await p.initialize();
 for(const method of ['tools/list','resources/list']){
  const result=await p.rpc(method,{_meta:{progressToken:'probe-discovery','example/trace':'ignored'}});
  expect(result.error).toBeUndefined();expect(Object.values(result.result)[0]).toHaveLength(1);
  expect((await p.rpc(method,{prompt:'do not execute'})).error.code).toBe(-32602);
  expect((await p.rpc(method,{cursor:'not-issued'})).error.code).toBe(-32602);
 }
});

it('rejects malformed and oversized input without logging secrets or consuming the next valid frame',async()=>{
 const p=processProbe();await p.initialize();
 p.child.stdin.write('{bad-json}\n');
 p.child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:800,method:'tools/call',params:{name:'uw_open_chat_probe',arguments:{text:'must-not-escape'.repeat(10000)}}})+'\n');
 expect((await p.rpc('ping')).result).toEqual({});
 expect(p.responses.filter(r=>r.id===null&&r.error?.code===-32700)).toHaveLength(2);
 expect(p.responses.some(r=>r.error?.message==='Input frame too large')).toBe(true);
 expect((await p.rpc('tools/call',{name:'uw_open_chat_probe',arguments:{}})).result.structuredContent.status).toBe('not-verified');
 expect(p.errors()).not.toContain('must-not-escape');
});
