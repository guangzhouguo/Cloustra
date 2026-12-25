import {afterEach,describe,expect,it} from 'vitest';
import {mkdtemp,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect} from 'node:net';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {lstat} from 'node:fs/promises';
import * as sidecar from './codex-desktop-sidecar.mjs';
import {renderLauncher} from './codex-connection-install.mjs';

const cleanup=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function until(check,diagnostic=()=> ''){for(let i=0;i<300;i++){const result=await check();if(result)return result;await new Promise(r=>setTimeout(r,15));}throw Error('subprocess fixture timed out '+diagnostic());}
async function fixture({fail=false,disconnect=false,dropPlan=false,ignoreTerm=false,discoverServer=false}={}){
 const dir=await mkdtemp(join(tmpdir(),"butler sidecar ' $()-"));cleanup.push(()=>rm(dir,{recursive:true,force:true}));
 const native=join(dir,'native.mjs'),script=join(dir,'sidecar.mjs'),launcher=join(dir,'launch'),home=join(dir,'home');
 const wsUrl=new URL('../node_modules/ws/wrapper.mjs',import.meta.url).href;
 await writeFile(native,`#!${process.execPath}\nimport {WebSocketServer} from ${JSON.stringify(wsUrl)};
 if(process.argv.includes('--startup-oauth')){
  // Startup OAuth serves its own stdio protocol, never an app-server socket.
  const {createInterface}=await import('node:readline');
  const lines=createInterface({input:process.stdin});
  lines.on('line',line=>{const m=JSON.parse(line);console.log(JSON.stringify({id:m.id,result:{startupOAuth:true}}));});
  lines.on('close',()=>process.exit(0));
 }else{
 if(process.argv.includes('--print-startup-config')){
  if(process.argv.includes('--listen'))process.exit(2);
  console.log(JSON.stringify({startupConfig:true}));process.exit(0);
 }
 if(!process.argv.includes('--listen')){console.log(JSON.stringify({native:true,args:process.argv.slice(2),pid:process.pid,parent:process.ppid}));process.exit(0);}
 ${fail?'process.exit(2);':''}
 ${ignoreTerm?"process.on('SIGTERM',()=>{});":''}
 const listen=process.argv[process.argv.indexOf('--listen')+1];
 const endpoint=new URL(listen);
 const http=(await import('node:http')).createServer();
 if(endpoint.protocol==='unix:')http.listen(listen.slice(7));else http.listen(Number(endpoint.port),endpoint.hostname);
 const server=new WebSocketServer({server:http,verifyClient:({origin},done)=>done(!origin,403)});
 server.on('connection',s=>s.on('message',bytes=>{const m=JSON.parse(bytes);if(m.id!==undefined)s.send(JSON.stringify({id:m.id,result:m.method==='initialize'?{codexHome:${JSON.stringify(home)}}:{pid:process.pid,parent:process.ppid,echo:m.params}}));${disconnect?"if(m.method==='initialize')setTimeout(()=>s.close(),100);":''}}));
 }
 `);await chmod(native,0o700);
 await writeFile(script,`import {prepareSidecar,runSidecar,readLaunchPlan} from ${JSON.stringify(new URL('./codex-desktop-sidecar.mjs',import.meta.url).href)};
 const [mode,path,pid,...args]=process.argv.slice(2);
 ${discoverServer?"process.env.MAC_BUTLER_CODEX_CLI=process.execPath;":''}
 const options={checkUnix:async()=>true,dataDir:path,serverPid:Number(pid),expectedDesktop:process.execPath,...${discoverServer?'{}':'{expectedServer:process.execPath}'},codexHome:${JSON.stringify(home)},startupTimeoutMs:2000};
 if(mode==='prepare'){const value=await prepareSidecar({...options,args});if(!value)process.exitCode=10;else console.log(value);}
 else if(mode==='endpoint')console.log((await readLaunchPlan(path,Number(pid))).endpoint);
 else if(mode==='ready'){const {waitSidecarReady}=await import(${JSON.stringify(new URL('./codex-desktop-sidecar.mjs',import.meta.url).href)});if(!await waitSidecarReady({planPath:path,serverPid:Number(pid),relayPid:Number(args[0]),timeoutMs:800}))process.exitCode=10;}
 else {${dropPlan?"await (await import('node:fs/promises')).unlink(path);":''}await runSidecar({...options,planPath:path});}
 `);
 await writeFile(launcher,renderLauncher({node:process.execPath,script,dataDir:dir,codexExecutable:native}),{mode:0o700});
 const start=(args=['app-server'])=>{
  const child=spawn(launcher,args,{stdio:['pipe','pipe','pipe']});let output='',errors='';
  child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>errors+=b);
  const exited=new Promise(r=>child.once('close',(code,signal)=>r({code,signal})));
  cleanup.push(async()=>{if(child.exitCode===null&&child.signalCode===null){child.stdin.end();await Promise.race([exited,new Promise(r=>setTimeout(r,1200))]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}await exited;});
  return{child,exited,get messages(){return output.trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));},get errors(){return errors;}};
 };
 return{dir,home,start};
}

describe('native desktop direct launch',()=>{
 it('resolves only an installed desktop or its exact app-server helper under that desktop',async()=>{
  const desktop={pid:10,executable:'/Apps/ChatGPT.app/Contents/MacOS/ChatGPT',startTime:'desktop start'};
  const helper={pid:20,executable:'/Apps/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/158.0.8127.37/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)',startTime:'helper start'};
  const app={desktop:desktop.executable,desktopHelper:helper.executable};
  const readIdentity=async pid=>pid===10?desktop:helper;
  const owner=async (parentPid,grandparent,installed=app)=>sidecar.desktopOwner(30,[installed],{identity:readIdentity,parent:async pid=>pid===30?parentPid:grandparent});
  expect(await owner(10,1)).toEqual({desktop});
  expect(await owner(20,10)).toEqual({desktop,desktopHelper:helper});
  expect(await owner(20,1)).toBeNull();
  expect(await owner(20,10,{...app,desktopHelper:'/different/helper'})).toBeNull();
 });
 it('passes startup policy reads through without disabling the subsequent shared connection',async()=>{
  const f=await fixture();
  for(const extra of [[],['--startup-sign-out']]){
   const policy=f.start(['app-server','--print-startup-config','--startup-client-info','{"name":"codex_desktop","version":"1.0.0"}',...extra]);
   expect(await policy.exited).toEqual({code:0,signal:null});
   expect(policy.messages).toEqual([{startupConfig:true}]);
  }
  const p=f.start();p.child.stdin.write('{"id":1,"method":"initialize"}\n');
  await until(()=>p.messages.length===1,()=>JSON.stringify({messages:p.messages,errors:p.errors,exit:p.child.exitCode}));
  expect(p.messages[0].result.codexHome).toBe(f.home);
  const config=await until(async()=>{try{return JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'));}catch{return null;}});
  expect(config.server.pid).toBe(p.child.pid);
 });
 it('keeps the full desktop server connectable after the startup OAuth helper exits',async()=>{
  const f=await fixture();
  const startup=f.start(['-c','features.code_mode_host=true','app-server','--startup-oauth','--startup-client-info','{"name":"codex_desktop","version":"1.0.0"}']);
  startup.child.stdin.end('{"id":7,"method":"startup/read"}\n');
  await startup.exited;
  const p=f.start();p.child.stdin.write('{"id":1,"method":"initialize"}\n');
  await until(()=>p.messages.length===1,()=>JSON.stringify({messages:p.messages,errors:p.errors,exit:p.child.exitCode}));
  expect(p.messages[0].result?.codexHome).toBe(f.home);
  expect(startup.messages).toEqual([{id:7,result:{startupOAuth:true}}]);
  const config=await until(async()=>{try{return JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'));}catch{return null;}});
  expect(config.server.pid).toBe(p.child.pid);
 });
 it('retains the launch PID and desktop parent while serving both stdio and another RPC client',async()=>{
  const f=await fixture(),p=f.start();
  p.child.stdin.write('{"id":1,"method":"initialize"}\n');
  await until(()=>p.messages.length===1,()=>JSON.stringify({messages:p.messages,errors:p.errors,exit:p.child.exitCode}));
  expect(p.messages[0].result.codexHome).toBe(f.home);
  const config=await until(async()=>{try{return JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'));}catch{return null;}});
  expect(config.version).toBe(5);expect(config.nativeEndpoint).not.toBe(config.endpoint);expect(config.server.pid).toBe(p.child.pid);expect(config.desktop.pid).toBe(process.pid);
  p.child.stdin.write('{"id":2,"method":"fixture/read","params":{"message":"中文 😀"}}\n');
  await until(()=>p.messages.length===2);
  expect(p.messages[1].result).toEqual({pid:p.child.pid,parent:process.pid,echo:{message:'中文 😀'}});
  expect(config.nativeEndpoint).toMatch(/^unix:\/\//);
  const socket=config.endpoint;
  expect((await lstat(socket)).isSocket()).toBe(true);
  // Closing and reconnecting a backend client leaves the original desktop alive.
  for(const value of ['first client','reconnected client']){
   const peer=connect(socket);cleanup.push(()=>peer.destroy());await once(peer,'connect');
   const lines=createInterface({input:peer});const reply=once(lines,'line');
   peer.write(JSON.stringify({id:3,method:'fixture/read',params:value})+'\n');
   expect(JSON.parse((await reply)[0]).result).toEqual({pid:p.child.pid,parent:process.pid,echo:value});
   peer.end();await once(peer,'close');
  }
  await writeFile(join(f.dir,'codex-bridge.json'),'{"newRecord":true}');
  p.child.stdin.end();await p.exited;
  expect(JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'))).toEqual({newRecord:true});
  await until(()=>{try{process.kill(config.relay.pid,0);return false;}catch{return true;}});
 });
 it('uses the discovered kernel for a sidecar plan instead of assuming the legacy bundle path',async()=>{
  const f=await fixture({discoverServer:true}),p=f.start();
  p.child.stdin.write('{"id":1,"method":"initialize"}\n');
  await until(()=>p.messages.length===1,()=>JSON.stringify({messages:p.messages,errors:p.errors,exit:p.child.exitCode}));
  expect(p.messages[0].result?.codexHome).toBe(f.home);
  const config=await until(async()=>{try{return JSON.parse(await readFile(join(f.dir,'codex-bridge.json'),'utf8'));}catch{return null;}});
  expect(config.server.executable).toBe(process.execPath);
 },15000); // Includes real process discovery; the fixture's startup deadlines remain unchanged.
 it('directly executes ordinary CLI commands with literal arguments and original parent',async()=>{
  const f=await fixture(),args=['exec','spaces and 中文',"literal ' $() `echo bad`"],p=f.start(args);
  await p.exited;
  expect(p.messages).toEqual([{native:true,args,pid:p.child.pid,parent:process.pid}]);
 });
 it('falls back to ordinary native stdio on the next desktop launch after sidecar startup fails',async()=>{
  const f=await fixture({fail:true}),first=f.start();await first.exited;
  await until(async()=>{try{const next=await import('node:fs/promises');return(await next.readdir(f.dir)).some(n=>n.startsWith('codex-sidecar-failed-'));}catch{return false;}});
  const second=f.start();await second.exited;
  expect(second.messages).toEqual([{native:true,args:['app-server'],pid:second.child.pid,parent:process.pid}]);
 });
 it('falls back after an unexpected transport close following successful initialization',async()=>{
  const f=await fixture({disconnect:true}),first=f.start();first.child.stdin.write('{"id":1,"method":"initialize"}\n');
  await first.exited;
  const second=f.start();await until(()=>second.messages.length>0);
  expect(second.messages[0]).toMatchObject({native:true,parent:process.pid,args:['app-server']});
 });
 it('keeps native stdio when the sidecar cannot read its startup plan',async()=>{
  const f=await fixture({dropPlan:true}),p=f.start();
  await until(()=>p.messages.length>0);
  expect(p.messages).toEqual([{native:true,args:['app-server'],pid:p.child.pid,parent:process.pid}]);
 });
 it('waits for shutdown and terminates only its original server if SIGTERM is ignored',async()=>{
  const f=await fixture({ignoreTerm:true}),p=f.start();p.child.stdin.write('{"id":1,"method":"initialize"}\n');
  await until(()=>p.messages.length===1,()=>JSON.stringify({pid:p.child.pid,exitCode:p.child.exitCode,signalCode:p.child.signalCode,errors:p.errors}));p.child.stdin.end();
  const exit=await Promise.race([p.exited,new Promise(r=>setTimeout(()=>r(null),3500))]);
  expect(exit).toEqual({code:null,signal:'SIGKILL'});
 },10000);
});
