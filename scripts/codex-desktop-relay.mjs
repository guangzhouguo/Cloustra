#!/usr/bin/env node
// Native desktop owns the lifetime and all launch flags. No turn is created or replayed.
import {spawn, execFile} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdir, open, realpath, rename} from 'node:fs/promises';
import {existsSync, realpathSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import WebSocket from 'ws';
import {codexCliEnv,desktopCandidates,resolveCodexExecutable} from './codex-discovery.mjs';

const execute=promisify(execFile);
export const desktopExecutable='/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
export {codexCliEnv,defaultCodexExecutable,resolveCodexExecutable} from './codex-discovery.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
export async function identity(pid){
 const [start,comm]=await Promise.all(['lstart=','comm='].map(field=>execute('/bin/ps',['-p',String(pid),'-o',field],{timeout:2000,maxBuffer:4096,env:{...process.env,LC_ALL:'C'}})));
 return {pid,startTime:start.stdout.trim().replace(/\s+/g,' '),executable:comm.stdout.trim()};
}
export function isDesktopServerInvocation(args){
 let i=0;
 while(i<args.length){
  if(['-c','--config','--enable','--disable','--code-mode-host'].includes(args[i])){i+=2;continue;}
  if(args[i]==='--strict-config'){i++;continue;}
  break;
 }
 // Startup policy reads exit with JSON and reject --listen; they are not servers.
 // Startup helpers have their own stdio protocol and never expose a shared
 // app-server listener. Wrapping one would disable sharing for this desktop.
 return args[i]==='app-server' && !args.slice(i+1).some(a=>['daemon','proxy','generate-ts','generate-json-schema','help','--help','-h','--listen','--stdio','--print-startup-config','--startup-oauth','--startup-sign-out'].includes(a)||a.startsWith('--listen='));
}
async function privateJson(path,value){
 const tmp=`${path}.${process.pid}.tmp`;
 const f=await open(tmp,'wx',0o600);
 try{await f.writeFile(JSON.stringify(value));await f.sync();}finally{await f.close();}
 await rename(tmp,path);
}
async function unusedPort(){
 const s=createServer();await new Promise((ok,no)=>{s.once('error',no);s.listen(0,'127.0.0.1',ok);});
 const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
async function openSocket(endpoint,timeout=600){
 const ws=new WebSocket(endpoint,{handshakeTimeout:timeout,perMessageDeflate:false,maxPayload:128*1024*1024});
 ws.on('error',()=>{});
 try{await new Promise((ok,no)=>{ws.once('open',ok);ws.once('error',no);ws.once('close',()=>no(Error('closed')));});return ws;}
 catch(e){ws.terminate();throw e;}
}
async function ownsListener(pid,endpoint){
 if(process.platform!=='darwin')return true; // Production entry is macOS-only.
 try{
  const text=(await execute('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-iTCP','-F','nT'],{timeout:1000,maxBuffer:65536})).stdout;
  return text.includes(`n${new URL(endpoint).host}\nTST=LISTEN`);
 }catch{return false;}
}
async function originProtected(endpoint){
 const ws=new WebSocket(endpoint,{origin:'https://example.invalid',handshakeTimeout:600});ws.on('error',()=>{});
 return new Promise(resolve=>{
  let settled=false;const done=value=>{if(settled)return;settled=true;clearTimeout(timer);ws.terminate();resolve(value);};
  const timer=setTimeout(()=>done(false),800);
  ws.once('unexpected-response',(_req,res)=>{res.resume();done(res.statusCode===403);});ws.once('open',()=>done(false));ws.once('error',()=>done(false));
 });
}

/** Injectable streams/executable are for isolated tests; the CLI entry always checks the native parent. */
export async function runRelay({executable,args,dataDir,codexHome,desktop,input=process.stdin,output=process.stdout,stderr='inherit',startupTimeoutMs=6000}){
 await mkdir(dataDir,{recursive:true,mode:0o700});
 codexHome=await realpath(codexHome).catch(()=>resolve(codexHome));
 const endpoint=`ws://127.0.0.1:${await unusedPort()}`;
 const child=spawn(executable,[...args,'--listen',endpoint],{stdio:['ignore','ignore',stderr],env:{...process.env,CODEX_HOME:codexHome,CODEX_CLI_PATH:executable}});
 let childError=false;
 child.on('error',()=>{childError=true;});
 const exited=new Promise(r=>{child.once('exit',(code,signal)=>r({code,signal}));child.once('error',()=>r({code:1,signal:null}));});
 const stop=async()=>{
  if(child.exitCode===null&&child.signalCode===null&&!childError){
   child.kill('SIGTERM');
   await Promise.race([exited,wait(3000)]);
   // Only this newly spawned desktop child, never a PID read from disk.
   if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  }
  await exited;
 };
 let ws;
 const deadline=Date.now()+startupTimeoutMs;
 while(Date.now()<deadline&&!childError&&child.exitCode===null){
  try{if(await ownsListener(child.pid,endpoint)){ws=await openSocket(endpoint);break;}}catch{}
  await wait(40);
 }
 if(!ws||!await originProtected(endpoint)){ws?.terminate();await stop();return null;}
 let server,relay;
 try{server=await identity(child.pid);relay=await identity(process.pid);}
 catch{ws.terminate();await stop();return null;}
 const config={version:2,endpoint,codexHome,server,desktop,relay};
 const configPath=join(dataDir,'codex-bridge.json');
 let buffer='',initId,closing=false,published=false,write=Promise.resolve();
 let doneResolve;const done=new Promise(r=>doneResolve=r);
 const close=async()=>{
  if(closing)return done;closing=true;
  input.off('data',onData);input.off('end',onEnd);input.pause();output.off('drain',onDrain);output.off('error',onEnd);
  ws.terminate();await stop();await write.catch(()=>{});
  // Keep the last record for diagnostics; OS identity checks reject a dead
  // runtime. Never unlink here: a new launch may already be publishing its record.
  doneResolve();return done;
 };
 const onEnd=()=>{void close();};
 const onDrain=()=>ws.resume();
 const onData=bytes=>{
  buffer+=bytes.toString('utf8');
  if(Buffer.byteLength(buffer)>128*1024*1024){void close();return;}
  let index;
  while((index=buffer.indexOf('\n'))>=0){
   const line=buffer.slice(0,index);buffer=buffer.slice(index+1);if(!line.trim())continue;
   try{const m=JSON.parse(line);if(m.method==='initialize')initId=m.id;}catch{}
   if(ws.readyState!==WebSocket.OPEN){void close();return;}
   ws.send(line,error=>{if(error)void close();else if(ws.bufferedAmount<1024*1024&&!closing)input.resume();});
  }
  if(ws.bufferedAmount>1024*1024)input.pause();
 };
 input.setEncoding('utf8');
 ws.on('message',bytes=>{
  const line=bytes.toString();
  try{const m=JSON.parse(line);
   if(!published&&initId!==undefined&&m.id===initId&&m.result?.codexHome===codexHome){published=true;write=privateJson(configPath,config);write.catch(()=>close());}
  }catch{}
  if(!output.write(`${line}\n`))ws.pause();
 });
 ws.on('close',onEnd);ws.on('error',onEnd);void exited.then(onEnd);
 input.on('data',onData);input.on('end',onEnd);output.on('drain',onDrain);output.on('error',onEnd);
 if(input.readableEnded)void close();else input.resume();
 return {pid:child.pid,done,close};
}

async function main(){
 const raw=process.argv.slice(2),separator=raw.indexOf('--');
 if(raw[0]!=='--data-dir'||separator!==2)throw Error('Invalid relay invocation');
 const dataDir=resolve(raw[1]),args=raw.slice(separator+1);
 const codexExecutable=resolveCodexExecutable({dataDir});
 if(!codexExecutable){process.stderr.write(`[Mac Butler] 未找到可用的 Codex 内核；请设置 ${codexCliEnv} 指向独立的 codex 可执行文件。\n`);process.exitCode=1;return;}
 let desktop;
 try{desktop=await identity(process.ppid);}catch{}
 if(process.platform==='darwin'&&desktopCandidates().some(candidate=>candidate.desktop===desktop?.executable)&&isDesktopServerInvocation(args)){
  let relay;
  try{relay=await runRelay({executable:codexExecutable,args,dataDir,codexHome:resolve(process.env.CODEX_HOME||join(homedir(),'.codex')),desktop});}
  catch{process.stderr.write('[Mac Butler] 共享连接未就绪，使用普通桌面连接。\n');}
  if(relay){
   for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.once(signal,()=>void relay.close());
   await relay.done;return;
  }
 }
 // No input has been consumed before fallback. Native functionality takes priority.
 const child=spawn(codexExecutable,args,{stdio:'inherit',env:{...process.env,CODEX_CLI_PATH:codexExecutable}});
 for(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.once(signal,()=>child.kill(signal));
 await new Promise(r=>{child.once('error',()=>{process.exitCode=1;r();});child.once('exit',code=>{process.exitCode=code??1;r();});});
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{process.stderr.write('[Mac Butler] 桌面连接启动失败。\n');process.exitCode=1;});
