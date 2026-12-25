import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,lstat,rm,chmod,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {connect} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {AsyncLocalStorage} from 'node:async_hooks';
import * as fs from 'node:fs/promises';
import {callSessionBridge,startSessionBridge,sessionBridgePath} from '../src/server/session-mcp/transport';
import {SessionToolError} from '../src/server/session-mcp/service';

vi.mock('node:fs/promises',async importOriginal=>({...await importOriginal<typeof import('node:fs/promises')>()}));

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function directory(){const dir=await mkdtemp(join(tmpdir(),'mcp-wire-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));return dir;}
async function start(dir:string,call:(name:string,args:unknown)=>Promise<unknown>=async(name,args)=>({name,args})){
 const host=await startSessionBridge(dir,call);cleanup.push(()=>host.close());return host;
}
async function raw(dir:string,text:string){return new Promise<string>((resolve,reject)=>{
 const socket=connect(sessionBridgePath(dir));let result='';socket.setTimeout(3000,()=>socket.destroy(Error('test timeout')));socket.on('error',reject);socket.on('data',c=>{result+=c;});socket.on('end',()=>resolve(result));socket.on('connect',()=>socket.write(text));
});}

it('forwards calls through an owner-only socket and rejects an offline host',async()=>{
 const dir=await directory();await expect(callSessionBridge(dir,'x',{})).rejects.toThrow(/主机/);await start(dir);
 expect(await callSessionBridge(dir,'butler_read_session',{sessionId:'explicit'})).toEqual({name:'butler_read_session',args:{sessionId:'explicit'}});
 expect((await lstat(sessionBridgePath(dir))).mode&0o777).toBe(0o600);
 await chmod(sessionBridgePath(dir),0o666);await expect(callSessionBridge(dir,'x',{})).rejects.toThrow(/权限/);await chmod(sessionBridgePath(dir),0o600);
});

it('rejects malformed and oversized frames without leaking internal errors',async()=>{
 const dir=await directory();await start(dir,async(name)=>{if(name==='known')throw new SessionToolError('会话已归档。');throw Error('SECRET_DATABASE_PATH');});
 expect(JSON.parse(await raw(dir,'bad json\n')).error).toMatch(/格式/);
 expect(JSON.parse(await raw(dir,JSON.stringify({name:'x',args:{},extra:true})+'\n')).error).toMatch(/格式/);
 expect(JSON.parse(await raw(dir,'x'.repeat(600000))).error).toMatch(/过大/);
 await expect(callSessionBridge(dir,'known',{})).rejects.toThrow('会话已归档。');
 await expect(callSessionBridge(dir,'unknown',{})).rejects.not.toThrow('SECRET_DATABASE_PATH');
});

it('does not replace an active socket or another file and recovers its stale socket',async()=>{
 const dir=await directory();await start(dir);await expect(startSessionBridge(dir,async()=>null)).rejects.toThrow(/运行/);
 expect(await callSessionBridge(dir,'still-alive',{})).toMatchObject({name:'still-alive'});
 const other=await directory(),path=sessionBridgePath(other);await writeFile(path,'do not remove',{mode:0o600});
 await expect(startSessionBridge(other,async()=>null)).rejects.toThrow(/路径/);expect((await lstat(path)).isFile()).toBe(true);await rm(path);
 const child=spawn(process.execPath,['-e',"const net=require('node:net');const fs=require('node:fs');net.createServer().listen(process.argv[1],()=>{fs.chmodSync(process.argv[1],0o600);process.stdout.write('ready');});",path],{stdio:['ignore','pipe','pipe']});
 try{await once(child.stdout,'data');const exited=once(child,'exit');child.kill('SIGKILL');await exited;await start(other);expect(await callSessionBridge(other,'recovered',{})).toMatchObject({name:'recovered'});}finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
});

it('drains pending operations before closing so stores may safely close afterwards',async()=>{
 const dir=await directory();let release!:()=>void,entered=false;
 const host=await start(dir,async()=>{entered=true;await new Promise<void>(r=>release=r);return 'saved';});
 const receipt=callSessionBridge(dir,'save',{});await vi.waitFor(()=>expect(entered).toBe(true));let closed=false;const closing=host.close().then(()=>{closed=true;});
 await new Promise(r=>setImmediate(r));expect(closed).toBe(false);release();expect(await receipt).toBe('saved');await closing;expect(closed).toBe(true);
 await expect(callSessionBridge(dir,'x',{})).rejects.toThrow(/主机/);
});

it('speaks MCP over stdio and exposes Session tools plus wrapped host credential actions',async()=>{
 const dir=await directory();await start(dir);
 const child=spawn(process.execPath,['--import','tsx',resolve('src/server/session-mcp/stdio.ts'),'--data-dir',dir],{stdio:['pipe','pipe','pipe']});
 const lines=createInterface({input:child.stdout});
 let errors='';child.stderr.on('data',c=>{errors+=c;});
 const rpc=async(id:number,method:string,params?:unknown)=>{
  const reply=once(lines,'line',{signal:AbortSignal.timeout(8000)});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  const [line]=await reply;
  const message=JSON.parse(line);
  expect(message.id,errors).toBe(id);
  return message;
 };
 try{
  expect((await rpc(1,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'1'}})).result).toMatchObject({protocolVersion:'2025-06-18',capabilities:{tools:{}}});
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n');
  const listed=(await rpc(2,'tools/list')).result.tools;expect(listed.map((t:any)=>t.name)).toEqual(['antenna_devices','antenna_list','antenna_settings','antenna_configure','antenna_read','antenna_send','antenna_stop','butler_mail_accounts','butler_mail_folders','butler_mail_messages','butler_mail_read','butler_mail_drafts','butler_mail_save_draft','butler_mail_import_attachment','cloustra_browser_request_login','cloustra_browser_login_status','butler_list_sessions','butler_read_session','butler_save_discussion','butler_credential_request','butler_credential_execute','butler_credentials_list','butler_host_unlock','butler_ssh_run',...(process.platform==='darwin'?['butler_mac_request','butler_mac_status']:[]),...(process.platform==='linux'?['butler_sudo_run']:[]),'cloustra_browser_clients','cloustra_browser_open','cloustra_browser_act','cloustra_browser_request_human','cloustra_browser_status','cloustra_browser_close','cloustra_help']);
  const description=listed.find((t:any)=>t.name==='cloustra_help').description;
  for(const label of ['账号与密钥','主机解锁','M 空间','云舱浏览器','接管到本机','返回原设备','返回会话'])expect(description).toContain(label);
  const guide=await rpc(20,'tools/call',{name:'cloustra_help',arguments:{query:'M 空间'}});
  expect(JSON.parse(guide.result.content[0].text).topics[0]).toMatchObject({id:'mspace',name:'Magic Space'});
  const browserHelp=await rpc(22,'tools/call',{name:'cloustra_help',arguments:{query:'Agent 任务网页'}});
  expect(JSON.parse(browserHelp.result.content[0].text).topics[0]).toMatchObject({
   id:'browser',zhDescription:expect.stringContaining('接管到本机'),
   tools:expect.arrayContaining(['cloustra_browser_open','cloustra_browser_act','cloustra_browser_close'])
  });
  expect((await rpc(21,'tools/call',{name:'cloustra_help',arguments:{path:'invalid'}})).result.isError).toBe(true);
  expect(listed.filter((t:any)=>t.name.startsWith('butler_mail_')).some((t:any)=>/send|password|token|credential/.test(t.name))).toBe(false);
  expect(listed.some((t:any)=>/read.*password|password.*read|credential.*export/.test(t.name))).toBe(false);
  const catalog=(await rpc(6,'tools/call',{name:'butler_credentials_list',arguments:{}})).result;expect(JSON.parse(catalog.content[0].text)).toEqual({name:'butler_credentials_list',args:{}});
  const unlock=(await rpc(7,'tools/call',{name:'butler_host_unlock',arguments:{}})).result;expect(JSON.parse(unlock.content[0].text)).toEqual({name:'butler_host_unlock',args:{}});
  const result=(await rpc(3,'tools/call',{name:'butler_list_sessions',arguments:{limit:1}})).result;expect(JSON.parse(result.content[0].text)).toEqual({name:'butler_list_sessions',args:{limit:1}});
  expect((await rpc(4,'unknown/method')).error.code).toBe(-32601);
  expect((await rpc(5,'tools/call',{name:'shell',arguments:{}})).result.isError).toBe(true);
  const exited=once(child,'exit');child.stdin.end();await exited;expect(child.exitCode).toBe(0);expect(errors).not.toContain('SECRET');
 }finally{lines.close();if(child.exitCode===null&&child.signalCode===null){const exited=once(child,'exit');child.kill();await exited;}}
},20000);

it('serializes competing stale-socket recovery through shutdown',async()=>{
 const dir=await directory();const seed=await start(dir);await seed.close();const path=sessionBridgePath(dir);
 const child=spawn(process.execPath,['-e',"const net=require('node:net');const fs=require('node:fs');net.createServer().listen(process.argv[1],()=>{fs.chmodSync(process.argv[1],0o600);process.stdout.write('ready');});",path],{stdio:['ignore','pipe','pipe']});
 await once(child.stdout,'data');const exited=once(child,'exit');child.kill('SIGKILL');await exited;
 // Schedule a real OS interleaving: both readers see the stale inode, then the
 // second one resumes after the first has bound. No stat results are fabricated.
 const context=new AsyncLocalStorage<'first'|'second'>(),counts={first:0,second:0};
 let releaseFirst!:()=>void,releaseSecond!:()=>void;
 const firstMayContinue=new Promise<void>(r=>releaseFirst=r),secondMayContinue=new Promise<void>(r=>releaseSecond=r);
 const original=fs.lstat,spy=vi.spyOn(fs,'lstat').mockImplementation(async(...args:Parameters<typeof fs.lstat>)=>{
  const info=await original(...args);const who=context.getStore();
  if(args[0]===path&&who&&++counts[who]===2){if(who==='first')await firstMayContinue;else{releaseFirst();await secondMayContinue;}}
  return info;
 });
 const hosts:Array<{close():Promise<void>}>=[];
 try{
  const first=context.run('first',()=>startSessionBridge(dir,async()=>({owner:'first'}))).then(h=>{hosts.push(h);releaseSecond();return h;},e=>{releaseSecond();throw e;});
  const second=context.run('second',()=>startSessionBridge(dir,async()=>({owner:'second'}))).then(h=>{hosts.push(h);releaseFirst();return h;},e=>{releaseFirst();throw e;});
  const results=await Promise.allSettled([first,second]);
  expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(await callSessionBridge(dir,'read',{})).toMatchObject({owner:results[0].status==='fulfilled'?'first':'second'});
  await hosts[0].close();const replacement=await start(dir,async()=>({owner:'replacement'}));
  await hosts[0].close();expect(await callSessionBridge(dir,'read',{})).toMatchObject({owner:'replacement'});await replacement.close();
 }finally{releaseFirst();releaseSecond();spy.mockRestore();for(const host of hosts)await host.close();}
});
