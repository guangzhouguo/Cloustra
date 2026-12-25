import {fork, type Serializable} from 'node:child_process';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {isIP} from 'node:net';

export interface ProbeConfig {
 iceServers: {urls:string[];username:string;credential:string}[];
 stunServers:string[];
 expiresAt:number;
}
export interface RelayPath {browserLocal:'relay';nativeRemote:'relay';family:'ipv4'|'ipv6';relayProtocol:'udp'|'tcp'}
export type ProbeResult = {outcome:'verified';echoes:3;path:RelayPath}|{outcome:'failed';code:'TIMEOUT'|'PROBE_FAILED';echoes:0};
const invalid=()=>new Error('CONFIG_INVALID');
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function keys(value:Record<string,unknown>,expected:string[]){return Object.keys(value).length===expected.length&&expected.every(key=>Object.hasOwn(value,key));}

export function parseServer(value:unknown,kind:'turn'|'stun') {
 if(typeof value!=='string'||value.length>512)throw invalid();
 const match=/^(turn|stun):(\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9.-]+):([0-9]{1,5})(?:\?transport=(udp|tcp))?$/.exec(value);
 if(!match||match[1]!==kind||(kind==='turn'?!match[4]:!!match[4]))throw invalid();
 const hostname=match[2].replace(/^\[|\]$/g,'');
 if(match[2].startsWith('[')?isIP(hostname)!==6:!hostname.split('.').every(part=>/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(part)))throw invalid();
 const port=Number(match[3]);if(port<1||port>65535)throw invalid();
 return {hostname,port,protocol:match[4] as 'udp'|'tcp'|undefined};
}

export function validateConfig(value:unknown,now=Date.now()/1000):ProbeConfig {
 if(!record(value)||!keys(value,['iceServers','stunServers','expiresAt'])||!Number.isSafeInteger(value.expiresAt)||Number(value.expiresAt)<=now||Number(value.expiresAt)>now+3600)throw invalid();
 if(!Array.isArray(value.iceServers)||value.iceServers.length<1||value.iceServers.length>4||!Array.isArray(value.stunServers)||value.stunServers.length>4)throw invalid();
 let count=0;const destinations=new Set<string>();
 for(const server of value.iceServers){
  if(!record(server)||!keys(server,['urls','username','credential'])||!Array.isArray(server.urls)||server.urls.length<1)throw invalid();
  for(const key of ['username','credential'])if(typeof server[key]!=='string'||!server[key]||server[key].length>1024||/[\x00-\x1f\x7f]/.test(server[key]))throw invalid();
  for(const url of server.urls){
   const {hostname,port,protocol}=parseServer(url,'turn');
   const host=isIP(hostname)===6?new URL(`http://[${hostname}]/`).hostname:hostname.toLowerCase();
   const destination=JSON.stringify([host,port,protocol]);
   if(destinations.has(destination))throw invalid();
   destinations.add(destination);count++;
  }
 }
 if(count>4)throw invalid();
 for(const url of value.stunServers)parseServer(url,'stun');
 return value as unknown as ProbeConfig;
}

export async function readPrivateConfig(path:string):Promise<ProbeConfig> {
 let file:Awaited<ReturnType<typeof open>>|undefined;
 try{
  if(!isAbsolute(path)||typeof process.getuid!=='function')throw invalid();
  file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=await file.stat();
  if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0||stat.size>16384)throw invalid();
  const buffer=Buffer.alloc(16385);const {bytesRead}=await file.read(buffer,0,buffer.length,0);
  if(bytesRead>16384)throw invalid();
  return validateConfig(JSON.parse(buffer.subarray(0,bytesRead).toString('utf8')));
 }catch{throw invalid();}finally{await file?.close().catch(()=>{});}
}

interface Candidate {type:string;address:string;port:number;relayProtocol?:string}
export interface ProbeEvidence {echoes:string[];nativeEchoes:string[];browser:Candidate;native:Candidate}
export function verifyEvidence(nonces:string[],evidence:ProbeEvidence):RelayPath {
 const fail=()=>{throw new Error('PROOF_INVALID');};
 if(nonces.length!==3||new Set(nonces).size!==3||nonces.some(n=>!/^[0-9a-f]{64}$/.test(n)))return fail();
 for(const list of [evidence.echoes,evidence.nativeEchoes]){
  if(list.length!==3||new Set(list).size!==3||list.some(n=>typeof n!=='string'||n.length>1024||!nonces.includes(n)))return fail();
 }
 const {browser,native}=evidence;const family=isIP(browser.address);
 if(browser.type!=='relay'||native.type!=='relay'||!family||browser.address!==native.address||browser.port!==native.port||!Number.isInteger(browser.port)||browser.port<1||browser.port>65535||!['udp','tcp'].includes(browser.relayProtocol??''))return fail();
 return {browserLocal:'relay',nativeRemote:'relay',family:family===4?'ipv4':'ipv6',relayProtocol:browser.relayProtocol as 'udp'|'tcp'};
}

function safeResult(value:unknown):ProbeResult|undefined {
 if(!record(value)||!keys(value,['outcome','echoes','path'])||value.outcome!=='verified'||value.echoes!==3||!record(value.path))return;
 const path=value.path;
 if(!keys(path,['browserLocal','nativeRemote','family','relayProtocol'])||path.browserLocal!=='relay'||path.nativeRemote!=='relay'||!['ipv4','ipv6'].includes(String(path.family))||!['udp','tcp'].includes(String(path.relayProtocol)))return;
 return {outcome:'verified',echoes:3,path:{browserLocal:'relay',nativeRemote:'relay',family:path.family as RelayPath['family'],relayProtocol:path.relayProtocol as RelayPath['relayProtocol']}};
}

// A subprocess contains native faults and suppresses native/Chrome diagnostics.
// Deadline includes startup, imports, browser launch, signaling and cleanup.
export async function supervise(worker:URL,payload:unknown,timeoutMs:number,abortSignal?:AbortSignal):Promise<ProbeResult> {
 const failed:ProbeResult={outcome:'failed',code:'PROBE_FAILED',echoes:0};
 if(abortSignal?.aborted)return failed;
 return new Promise(resolve=>{
  let child:ReturnType<typeof fork>;
  try{child=fork(worker,[],{execArgv:['--import','tsx'],detached:true,stdio:['ignore','ignore','ignore','ipc'],env:{PATH:process.env.PATH,HOME:process.env.HOME,LANG:'C'}});}catch{resolve(failed);return;}
  let timedOut=false,cancelled=false,result:ProbeResult|undefined,settled=false,hardStop:ReturnType<typeof setTimeout>|undefined,ownedBrowserPid:number|undefined;
  const signal=(kind:NodeJS.Signals)=>{if(child.pid)try{process.kill(-child.pid,kind);}catch{try{child.kill(kind);}catch{}}};
  const killBrowser=()=>{if(ownedBrowserPid)try{process.kill(-ownedBrowserPid,'SIGKILL');}catch{}};
  const finish=(code:number|null)=>{
   if(settled)return;settled=true;clearTimeout(deadline);clearTimeout(hardStop);
   abortSignal?.removeEventListener('abort',onAbort);signal('SIGKILL');killBrowser();
   resolve(timedOut?{outcome:'failed',code:'TIMEOUT',echoes:0}:!cancelled&&code===0&&result?result:failed);
  };
  const terminate=()=>{signal('SIGTERM');hardStop=setTimeout(()=>{signal('SIGKILL');finish(null);},500);};
  const onAbort=()=>{if(settled||timedOut||cancelled)return;cancelled=true;clearTimeout(deadline);terminate();};
  const deadline=setTimeout(()=>{
   timedOut=true;terminate();
  },timeoutMs);
  abortSignal?.addEventListener('abort',onAbort,{once:true});
  child.on('message',value=>{
   // This IPC is only between this supervisor and its trusted, isolated worker.
   // Playwright puts Chrome in a separate group; retain its PID for native faults.
   if(record(value)&&keys(value,['type','pid'])&&value.type==='owned-browser'&&Number.isSafeInteger(value.pid)&&Number(value.pid)>1&&value.pid!==process.pid&&value.pid!==child.pid&&!ownedBrowserPid){
    ownedBrowserPid=Number(value.pid);if(timedOut||cancelled)killBrowser();return;
   }
   if(!timedOut&&!cancelled){result=safeResult(value);if(!result)onAbort();}
  });
  child.once('error',()=>finish(null));child.once('exit',finish);
  child.send(payload as Serializable,error=>{if(error){signal('SIGKILL');finish(null);}});
 });
}
