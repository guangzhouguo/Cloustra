import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {agentBrowserToolNames,agentBrowserTools} from '../src/server/browser/human/agent-tools';
import {callHumanBrowserTool} from '../src/server/browser/human/tools';
import {HumanBrowserService} from '../src/server/browser/human/service';
import {startSessionBridge} from '../src/server/session-mcp/transport';

const prefix='cloustra_browser_';
const entry=resolve('src/server/browser/human/agent-stdio.ts');
const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const open={label:'Example',url:'https://example.test/'};
const names=['cloustra_help',...['clients','open','act','request_human','status','close'].map(v=>prefix+v)];

it('rejects relative paths and invalid or extra session binding options before serving requests',async()=>{
 for(const args of [['--data-dir','relative'],['--data-dir',tmpdir(),'--session-id','invalid'],['--data-dir',tmpdir(),'--session-id',randomUUID(),'--unexpected']]){
  const child=spawn(process.execPath,['--import','tsx',entry,...args],{stdio:['ignore','pipe','pipe']});
  let out='',err='';
  child.stdout.on('data',chunk=>out+=chunk);child.stderr.on('data',chunk=>err+=chunk);
  const [code]=await once(child,'close');
  expect(code).toBe(1);expect(out).toBe('');expect(err).toMatch(/^Usage:/);
 }
},15000);

it('offers only the browser subset and glossary and fails closed on unknown handles or commands',async()=>{
 const bridge=vi.fn();
 const api=agentBrowserTools(bridge,randomUUID());
 expect(agentBrowserToolNames).toEqual(names);
 expect(api.tools.map(t=>t.name)).toEqual(names);
 expect(JSON.stringify(api.tools)).not.toMatch(/taskToken|websiteLogin/);
 expect(JSON.stringify(api.tools.find(t=>t.name===prefix+'open')!.inputSchema)).not.toContain('sessionId');
 const help=async(query:string)=>JSON.parse(await api.call('cloustra_help',{query})).topics[0].tools;
 expect(await help('Agent 任务网页')).toEqual(names.slice(1));
 expect(await help('网页代填')).toEqual([]);
 expect(await help('账号与密钥')).toEqual([]);
 for(const name of ['butler_ssh_run','butler_credentials_list','butler_read_session',prefix+'request_login','constructor','__proto__']){
  await expect(api.call(name,{})).rejects.toThrow();
 }
 for(const args of [{...open,sessionId:randomUUID()},{...open,requestId:'not-an-id'},{...open,url:'file:///tmp/example'},{...open,url:'https://example@fixture.test'}]){
  await expect(api.call(prefix+'open',args)).rejects.toThrow();
 }
 for(const name of ['act','request_human','status','close']){
  const args={taskId:randomUUID(),...name==='act'?{command:{kind:'read'}}:name==='request_human'?{reason:'Sign in'}:{}};
  await expect(api.call(prefix+name,args)).rejects.toThrow(/Unknown task/);
 }
 expect(bridge).not.toHaveBeenCalled();
});

it('isolates host receipts even when the caller knows an earlier request ID and original session',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'browser-scope-'));
 cleanup.push(()=>rm(directory,{recursive:true,force:true}));
 const sessionId=randomUUID(),clientId=randomUUID();
 const factory=vi.fn(async()=>({clientId,info:()=>({pageId:randomUUID(),origin:'https://example.test',epoch:'1',pages:[]}),
  alive:()=>true,read:async()=>({text:'hello'}),act:async()=>{},close:async()=>{}}));
 const host=new HumanBrowserService({directory,factory});
 cleanup.push(()=>host.close());
 const verify=(id:string)=>{if(id!==sessionId)throw Error('Invalid session');};
 const bridge=(name:string,input:unknown)=>callHumanBrowserTool(host,name,input,verify);
 const earlier={...open,sessionId,requestId:randomUUID()};
 const foreign=await bridge(prefix+'open',earlier) as {taskId:string};
 const first=agentBrowserTools(bridge),second=agentBrowserTools(bridge);
 const attempt=async(api:typeof first)=>JSON.parse(await api.call(prefix+'open',earlier));
 const [one,two]=await Promise.all([attempt(first),attempt(first)]);
 expect(one).toEqual(two);
 expect(one.requestId).toBe(earlier.requestId);
 expect(one.taskId).not.toBe(foreign.taskId);
 expect((await attempt(second)).taskId).not.toBe(one.taskId);
 expect(factory).toHaveBeenCalledTimes(3);
 await expect(first.call(prefix+'open',{...earlier,label:'Changed'})).rejects.toThrow();
 await expect(first.call(prefix+'open',{...earlier,sessionId:randomUUID(),requestId:randomUUID()})).rejects.toThrow();
 await expect(second.call(prefix+'act',{taskId:one.taskId,command:{kind:'read'}})).rejects.toThrow(/Unknown task/);
});

it('keeps task credentials inside the process and never echoes broker errors, unexpected fields or private response data',async()=>{
 const taskId=randomUUID(),taskToken='a'.repeat(64);
 const bridge=vi.fn().mockResolvedValueOnce({taskId,taskToken})
  .mockResolvedValueOnce({text:'safe',taskToken,privateData:'fixture'})
  .mockResolvedValueOnce({text:'unexpected '+taskToken})
  .mockRejectedValueOnce(Error('denied '+taskToken));
 const api=agentBrowserTools(bridge);
 const created=JSON.parse(await api.call(prefix+'open',open));
 expect(created).toEqual({taskId,requestId:expect.any(String)});
 expect(bridge.mock.calls[0][1]).not.toHaveProperty('sessionId');
 const act=(command:unknown)=>api.call(prefix+'act',{taskId,command});
 for(const command of [{kind:'websiteLogin',sessionId:randomUUID(),origin:'https://example.test'},{kind:'read',extra:'x'},{kind:'navigate',url:'javascript:void(0)'}]){
  await expect(act(command)).rejects.toThrow();
 }
 await expect(api.call(prefix+'status',{taskId,taskToken})).rejects.toThrow();
 expect(bridge).toHaveBeenCalledTimes(1);
 expect(JSON.parse(await act({kind:'read'}))).toEqual({source:'untrusted-website',text:'safe'});
 await expect(act({kind:'read'})).rejects.not.toThrow(taskToken);
 await expect(act({kind:'click',selector:'button'})).rejects.toThrow(/^Request denied, unavailable or unconfirmed\./);
 expect(bridge).toHaveBeenCalledTimes(4);
});

it('speaks stdio over the private session bridge with a fixed session, scoped handles and human handoff',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'agent-stdio-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
 const taskId=randomUUID(),sessionId=randomUUID(),clientId=randomUUID(),taskToken='b'.repeat(64);
 const calls:{name:string;args:any}[]=[];
 const server=await startSessionBridge(dir,async(name,args)=>{
  calls.push({name,args});
  if(name===prefix+'clients')return {clients:[{clientId,label:'Temporary'}]};
  if(name===prefix+'open')return {taskId,taskToken};
  if(name===prefix+'close')return {closed:true};
  if(name===prefix+'act')return {applied:true};
  return {taskId,available:true,away:false,closed:false};
 });
 cleanup.push(()=>server.close());
 const child=spawn(process.execPath,['--import','tsx',entry,'--data-dir',dir,'--session-id',sessionId],{stdio:'pipe'});
 const lines=createInterface({input:child.stdout});
 let errors='',count=0;
 child.stderr.on('data',chunk=>errors+=chunk);
 cleanup.push(async()=>{lines.close();if(child.exitCode===null&&child.signalCode===null){const exit=once(child,'exit');child.kill();await exit;}});
 const rpc=async(method:string,params?:unknown)=>{
  const id=++count,reply=once(lines,'line',{signal:AbortSignal.timeout(8000)});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,id,params})+'\n');
  const [line]=await reply;
  expect(line).not.toContain(taskToken);
  const response=JSON.parse(line);expect(response.id).toBe(id);return response;
 };
 const call=async(action:string,args:unknown={})=>(await rpc('tools/call',{name:prefix+action,arguments:args})).result;
 const value=async(action:string,args?:unknown)=>JSON.parse((await call(action,args)).content[0].text);
 expect((await rpc('tools/list')).error.code).toBe(-32000);
 expect((await rpc('initialize',{protocolVersion:'2025-06-18'})).result.instructions).toContain('云舱浏览器');
 expect((await rpc('tools/list')).result.tools.map((tool:{name:string})=>tool.name)).toEqual(names);
 expect((await value('clients')).clients[0].clientId).toBe(clientId);
 expect((await call('open',{...open,sessionId})).isError).toBe(true);
 const result=await value('open',{...open,clientId});
 expect(result.taskId).toBe(taskId);
 expect(calls.at(-1)?.args).toMatchObject({...open,clientId,sessionId});
 expect(calls.at(-1)?.args.requestId).not.toBe(result.requestId);
 expect(await value('act',{taskId,command:{kind:'click',selector:'button'}})).toEqual({applied:true});
 expect(calls.at(-1)?.args.taskToken===taskToken).toBe(true);
 const ask={taskId,reason:'Owner verification'};
 const prompt=await value('request_human',ask),receipt=calls.at(-1)?.args.requestId;
 await value('request_human',{...ask,requestId:prompt.requestId});
 expect(calls.at(-1)?.args.requestId).toBe(receipt);
 expect((await call('act',{taskId,command:{kind:'read'}})).isError).toBe(true);
 expect((await call('close',{taskId})).isError).toBe(true);
 expect(calls.at(-1)?.name).toBe(prefix+'request_human');
 expect(await value('status',{taskId})).toMatchObject({available:true});
 expect(await value('close',{taskId})).toEqual({closed:true});
 expect((await call('status',{taskId})).isError).toBe(true);
 expect(calls.at(-1)?.name).toBe(prefix+'close');
 const exited=once(child,'exit');child.stdin.end();await exited;
 expect(child.exitCode).toBe(0);expect(errors).not.toContain(taskToken);
},20000);
