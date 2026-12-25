#!/usr/bin/env node
// Public App Server transport only. Never invokes the desktop's private pipes.
import {createServer} from 'node:net';
import {execFile} from 'node:child_process';
import {constants,realpathSync} from 'node:fs';
import {mkdir,open,realpath,rename,unlink,access,rmdir} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import WebSocket from 'ws';
import {identity,isDesktopServerInvocation,resolveCodexExecutable} from './codex-desktop-relay.mjs';
import {desktopCandidates} from './codex-discovery.mjs';
import {nativeProxyServer} from './codex-native-proxy.mjs';

const execute=promisify(execFile),wait=ms=>new Promise(r=>setTimeout(r,ms));
const same=(a,b)=>a.pid===b.pid&&a.startTime===b.startTime&&a.executable===b.executable;
const parent=async pid=>Number((await execute('/bin/ps',['-p',String(pid),'-o','ppid='],{timeout:2000,maxBuffer:4096})).stdout.trim());
const marker=(dataDir,desktop)=>join(dataDir,`codex-sidecar-failed-${createHash('sha256').update(JSON.stringify(desktop)).digest('hex').slice(0,20)}.json`);
async function privateJson(path,value){
 const temp=`${path}.${randomUUID()}.tmp`,file=await open(temp,'wx',0o600);
 try{await file.writeFile(JSON.stringify(value));await file.sync();}finally{await file.close();}
 await rename(temp,path);
}
const unixPrefix = `/private/tmp/cloustra-codex-${process.getuid?.()}-`;
function validNativeUnix(endpoint) {
 if(typeof endpoint!=='string'||!endpoint.startsWith('unix://'+unixPrefix))return false;
 return /^[0-9a-f-]{36}\/native\.sock$/.test(endpoint.slice(7+unixPrefix.length));
}
async function supportsUnix(executable) {
 try {
  const help=await execute(executable,['app-server','--help'],{timeout:3000,maxBuffer:65536});
  return help.stdout.includes('unix://') && /\bproxy\b/.test(help.stdout);
 } catch {return false;}
}
export async function readLaunchPlan(path,serverPid){
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>16384||(stat.mode&0o077)!==0||stat.uid!==process.getuid())throw Error('Invalid sidecar plan');
  const plan=JSON.parse(await file.readFile('utf8')),url=new URL(plan.endpoint);
  if(plan.version!==1||plan.server.pid!==serverPid||!Number.isSafeInteger(serverPid)||serverPid<2
   ||(!validNativeUnix(plan.endpoint)&&(url.protocol!=='ws:'||url.hostname!=='127.0.0.1'||Number(url.port)<1024||!url.port||url.pathname!=='/'||url.search||url.hash||url.username||url.password))
   ||typeof plan.dataDir!=='string'||!plan.dataDir.startsWith('/')||typeof plan.codexHome!=='string'||!plan.codexHome.startsWith('/'))throw Error('Invalid sidecar plan');
  return plan;
 }finally{await file.close();}
}
export async function desktopOwner(serverPid,candidates=desktopCandidates(),inspect={identity,parent}){
 const direct=await inspect.identity(await inspect.parent(serverPid));
 if(candidates.some(app=>app.desktop===direct.executable))return {desktop:direct};
 const app=candidates.find(app=>app.desktopHelper===direct.executable);
 if(!app)return null;
 const desktop=await inspect.identity(await inspect.parent(direct.pid));
 return desktop.executable===app.desktop?{desktop,desktopHelper:direct}:null;
}

async function matchesDesktopOwner(plan){
 const {desktop,desktopHelper,server}=plan;
 if(!same(await identity(desktop.pid),desktop))return false;
 if(!desktopHelper)return await parent(server.pid)===desktop.pid;
 return await parent(server.pid)===desktopHelper.pid&&same(await identity(desktopHelper.pid),desktopHelper)&&await parent(desktopHelper.pid)===desktop.pid;
}

export async function prepareSidecar({dataDir,serverPid,args,codexHome=resolve(process.env.CODEX_HOME||join(homedir(),'.codex')),expectedDesktop,checkUnix=supportsUnix,expectedServer=resolveCodexExecutable({dataDir})}){
 if(!isDesktopServerInvocation(args)||!Number.isSafeInteger(serverPid)||serverPid<2||!expectedServer)return null;
 const owner=await desktopOwner(serverPid,expectedDesktop?[{desktop:expectedDesktop}]:desktopCandidates());
 if(!owner)return null;
 const {desktop}=owner;
 dataDir=resolve(dataDir);await mkdir(dataDir,{recursive:true,mode:0o700});
 try{await access(marker(dataDir,desktop));return null;}catch(e){if(e.code!=='ENOENT')throw e;}
 const shell=await identity(serverPid);
 let endpoint;
 if(await checkUnix(expectedServer)){
  endpoint='unix://'+join(unixPrefix+randomUUID(),'native.sock');
 }else{
  const listener=createServer();
  await new Promise((r,j)=>{listener.once('error',j);listener.listen(0,'127.0.0.1',r);});
  const port=listener.address().port;await new Promise(r=>listener.close(r));
  endpoint=`ws://127.0.0.1:${port}`;
 }
 const plan={version:1,endpoint,dataDir,codexHome:await realpath(codexHome).catch(()=>resolve(codexHome)),...owner,server:{...shell,executable:expectedServer}};
 const path=join(dataDir,`codex-sidecar-launch-${randomUUID()}.json`);await privateJson(path,plan);return path;
}
async function ownsListener(pid,endpoint){
 if(process.platform!=='darwin')return true;
 if(validNativeUnix(endpoint)){
  try{
   const result=await execute('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-U','-F','n'],{timeout:1000,maxBuffer:65536});
   const bound=await realpath(endpoint.slice(7));
   return result.stdout.split('\n').includes('n'+bound);
  }catch{return false;}
 }
 try{return(await execute('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-iTCP','-F','nT'],{timeout:1000,maxBuffer:65536})).stdout.includes(`n${new URL(endpoint).host}\nTST=LISTEN`);}catch{return false;}
}
async function openSocket(endpoint){
 const ws=new WebSocket(endpoint,{handshakeTimeout:500,perMessageDeflate:false,maxPayload:128*1024*1024});ws.on('error',()=>{});
 try{await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);ws.once('close',()=>j(Error('closed')));});return ws;}catch(e){ws.terminate();throw e;}
}
async function originProtected(endpoint){
 const ws=new WebSocket(endpoint,{origin:'https://example.invalid',handshakeTimeout:500});ws.on('error',()=>{});
 return new Promise(r=>{let done=false;const finish=v=>{if(done)return;done=true;clearTimeout(timer);ws.terminate();r(v);};const timer=setTimeout(()=>finish(false),700);
  ws.once('unexpected-response',(_q,res)=>{res.resume();finish(res.statusCode===403);});ws.once('open',()=>finish(false));ws.once('error',()=>finish(false));});
}
// Readiness is acknowledged before the launcher relinquishes native stdio.
// A failed sidecar therefore leaves the original native invocation usable.
export async function waitSidecarReady({planPath,serverPid,relayPid,timeoutMs=2000}){
 const deadline=Date.now()+timeoutMs;
 try{
  const plan=await readLaunchPlan(planPath,serverPid);
  while(Date.now()<deadline){
   try{
    const ready=await readLaunchPlan(`${planPath}.ready`,serverPid);
    if(JSON.stringify({...ready,relay:undefined})!==JSON.stringify(plan))return false;
    if(ready.relay.pid!==relayPid||!same(await identity(relayPid),ready.relay)
     ||ready.relay.executable!==process.execPath||await parent(relayPid)!==serverPid
     ||(await identity(serverPid)).startTime!==plan.server.startTime
     ||!await matchesDesktopOwner(plan))return false;
    return true;
   }catch{}
   await wait(20);
  }
  return false;
 }finally{
  await unlink(`${planPath}.ready`).catch(()=>{});
  await unlink(planPath).catch(()=>{});
 }
}
export async function runSidecar({planPath,serverPid,input=process.stdin,output=process.stdout,startupTimeoutMs=6000}){
 const plan=await readLaunchPlan(planPath,serverPid);
 const unix=validNativeUnix(plan.endpoint);
 const endpoint=unix?'ws+unix://'+plan.endpoint.slice(7)+':/':plan.endpoint;
 const socketDir=unix?dirname(plan.endpoint.slice(7)):null;
 let ownsSocketDir=false;
 const isOwned=async()=>{try{return same(await identity(serverPid),plan.server)&&await matchesDesktopOwner(plan)&&process.ppid===serverPid;}catch{return false;}};
 const stopOwned=async()=>{
  if(!await isOwned())return;
  try{process.kill(serverPid,'SIGTERM');}catch{return;}
  const deadline=Date.now()+1800;
  while(Date.now()<deadline){if(!await isOwned())return;await wait(50);}
  // Recheck identity and ancestry immediately before escalation; never a reused PID.
  if(await isOwned())try{process.kill(serverPid,'SIGKILL');}catch{}
 };
 let ws,proxy,closing=false,failed=false,write=Promise.resolve();
 let onData,onDrain,onFailure,onEnd,finish;
 const done=new Promise(r=>finish=r);
 const close=async(failure=false)=>{
  if(closing)return done;closing=true;failed=failure;
  if(onData)input.off('data',onData);
  input.off('end',onEnd);input.off('error',onFailure);input.pause();
  if(onDrain)output.off('drain',onDrain);
  output.off('error',onEnd);
  for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.off(signal,onEnd);
  await proxy?.close();ws?.terminate();
  try{
   if(failed)await privateJson(marker(plan.dataDir,plan.desktop),{failedAt:Date.now()});
  }catch{
   process.stderr.write('[Mac Butler] 原生连接回退标记无法保存。\n');
  }finally{
   await stopOwned();await write.catch(()=>{});
   if(ownsSocketDir){
    for(const name of ['native.sock','backend.sock'])await unlink(join(socketDir,name)).catch(()=>{});
    await rmdir(socketDir).catch(()=>{});
   }
   finish();
  }
  return done;
 };
 onEnd=()=>{void close();};onFailure=()=>{void close(true);};
 for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.once(signal,onEnd);
 try{
  const relay=await identity(process.pid);
  if(process.ppid!==serverPid||!await matchesDesktopOwner(plan)
   ||(await identity(serverPid)).startTime!==plan.server.startTime)throw Error('Invalid sidecar owner');
  if(socketDir){await mkdir(socketDir,{mode:0o700});ownsSocketDir=true;}
  await privateJson(`${planPath}.ready`,{...plan,relay});
  const deadline=Date.now()+startupTimeoutMs;
  while(!closing&&Date.now()<deadline){
   try{if(await isOwned()&&await ownsListener(serverPid,plan.endpoint)){ws=await openSocket(endpoint);break;}}catch{}
   await wait(30);
  }
  if(closing){ws?.terminate();return;}
  if(!ws||!unix&&!await originProtected(endpoint))throw Error('Native transport unavailable');
  let buffer='',initId,published=false,config;
  proxy=await nativeProxyServer({endpoint,stdioSocket:socketDir?join(socketDir,'backend.sock'):undefined,directory:plan.dataDir,codexHome:plan.codexHome,gui:ws,onGuiClose:onFailure,output:line=>{
   try{const m=JSON.parse(line);if(!published&&initId!==undefined&&m.id===initId&&m.result?.codexHome===plan.codexHome){
    published=true;write=privateJson(join(plan.dataDir,'codex-bridge.json'),config);write.catch(onFailure);
   }}catch{}
   if(!output.write(`${line}\n`))ws.pause();
  }});
  config={version:unix?5:4,endpoint:proxy.endpoint,nativeEndpoint:plan.endpoint,codexHome:plan.codexHome,server:plan.server,desktop:plan.desktop,...(plan.desktopHelper?{desktopHelper:plan.desktopHelper}:{}),relay};
  onDrain=()=>ws.resume();
  onData=bytes=>{
   buffer+=bytes;if(Buffer.byteLength(buffer)>128*1024*1024){onFailure();return;}
   let at;while((at=buffer.indexOf('\n'))>=0){
    const line=buffer.slice(0,at);buffer=buffer.slice(at+1);if(!line.trim())continue;
    try{const m=JSON.parse(line);if(m.method==='initialize')initId=m.id;}catch{}
    void proxy.input(line).catch(onFailure);
   }
  };
  input.setEncoding('utf8');input.on('data',onData);input.on('end',onEnd);input.on('error',onFailure);output.on('drain',onDrain);output.on('error',onEnd);
  if(input.readableEnded)onEnd();else input.resume();await done;
 }catch{await close(true);}
 finally{
  await close();
  await unlink(`${planPath}.ready`).catch(()=>{});
  await unlink(planPath).catch(()=>{});
 }
}
function trustedPlan(plan){
 return desktopCandidates().some(app=>app.desktop===plan.desktop.executable&&(!plan.desktopHelper||app.desktopHelper===plan.desktopHelper.executable))
  &&plan.server.executable===resolveCodexExecutable({dataDir:plan.dataDir});
}
async function main(){
 const [mode,path,pid,...args]=process.argv.slice(2),serverPid=Number(pid);
 if(process.platform!=='darwin')throw Error('Unsupported platform');
 if(mode==='prepare'){
  const plan=await prepareSidecar({dataDir:path,serverPid,args});if(plan)process.stdout.write(plan+'\n');else process.exitCode=10;
 }else if(mode==='endpoint'){
  const plan=await readLaunchPlan(path,serverPid);
  if(!trustedPlan(plan)||!await matchesDesktopOwner(plan))throw Error('Invalid native owner');
  process.stdout.write(plan.endpoint+'\n');
 }else if(mode==='ready'){
  if(!await waitSidecarReady({planPath:path,serverPid,relayPid:Number(args[0])}))process.exitCode=10;
 }else if(mode==='serve'){
  const plan=await readLaunchPlan(path,serverPid);
  if(!trustedPlan(plan)||process.ppid!==serverPid)throw Error('Invalid native owner');
  await runSidecar({planPath:path,serverPid});
 }else throw Error('Invalid sidecar invocation');
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{process.stderr.write('[Mac Butler] 原生会话共享连接未就绪。\n');process.exitCode=1;});
