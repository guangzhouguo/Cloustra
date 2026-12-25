import {discoverDesktopRuntime, parseRuntimeProcesses, type RuntimeDiscovery} from './codex-runtime-discovery.js';
import {CodexUnixTransport} from './codex-unix-transport.js';
import {registerNativeRoute} from './brain-inference/native-route-registry.js';
import {NativeDesktopTools} from './native-desktop-tools.js';
import { execFile } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import WebSocket from 'ws';
import type { CodexBridgeStatus } from '../shared/codex-sync.js';

import {CodexBridgeCore, object, SentRequestError, type CodexNotification, type CodexInferenceRouter} from './codex-bridge-core.js';
export {parseRuntimeProcesses};
export {CodexRpcError, SentRequestError, SharedThreadOrigins, explainResumeConflict, writePromptResponse, withQueueReadScope} from './codex-bridge-core.js';
export type {CodexBridgeStatus, CodexNotification, CodexServerRequest, CodexInferenceRouter, CodexRequestOptions, CodexQueueRead} from './codex-bridge-core.js';
export interface ManagedProcess { pid: number; startTime: string; executable: string }
export interface CodexBridgeConfig {
  version: 1 | 2 | 3 | 4 | 5;
  nativeEndpoint?: string;
  endpoint: string;
  codexHome: string;
  server: ManagedProcess;
  desktop: ManagedProcess;
  desktopHelper?: ManagedProcess;
  relay?: ManagedProcess;
}
export interface RuntimeEvidence {
  server: ManagedProcess | null;
  desktop: ManagedProcess | null;
  serverSockets: string;
  nativeSocketPath?: string;
  desktopSockets: string;
  desktopHelper?: ManagedProcess | null;
  helperParentPid?: number;
  relay?: ManagedProcess | null;
  relayParentPid?: number;
  serverParentPid?: number;
  relaySockets?: string;
}
interface BridgeDescriptor { config: CodexBridgeConfig; revision: string; paths: string[] }
interface BridgeCandidate { descriptor: BridgeDescriptor | null; error?: unknown }
function fileIdentity(stat: Stats) {
  const identity = [stat.dev, stat.ino, stat.mode, stat.uid, stat.gid];
  // Unrelated directory entries must not invalidate an established connection.
  return stat.isDirectory() ? identity : [...identity, stat.nlink, stat.size, stat.mtimeMs, stat.ctimeMs];
}
function candidateRevision(candidates: BridgeCandidate[]) {
  return JSON.stringify(candidates.map(item => item.descriptor?.revision ?? (item.error ? String(item.error) : null)));
}
const connectedStatus: CodexBridgeStatus = {state:'ready',canSend:true,reasonCode:'connected',reason:'已连接 Codex 桌面使用的同一个会话进程。'};
const execute = promisify(execFile);
function inconclusiveProbe(error:unknown):never|void {
  // Exit 1 means the inspected process/socket is absent. Failure to complete
  // the OS command (including event-loop-delayed timeouts) proves no mismatch.
  const value=error as {code?:unknown;killed?:boolean;signal?:unknown};
  if(value.killed||value.signal||value.code!==1)throw Object.assign(new Error('本机连接检查暂未完成，稍后自动重试；草稿已保留。'),{code:'RUNTIME_PROBE_UNAVAILABLE'});
}
const desktopExecutable = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
const codexExecutable = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
function normalizeStart(value: string): string { return value.trim().replace(/\s+/g, ' '); }
function validIdentity(value: unknown, executable: string): value is ManagedProcess {
  const item = object(value);
  return Number.isSafeInteger(item.pid) && Number(item.pid) > 1 && typeof item.startTime === 'string'
    && item.startTime.length > 5 && item.startTime.length < 100 && item.executable === executable;
}
function sameProcess(a: ManagedProcess | null, b: ManagedProcess): boolean {
  return a !== null && a.pid === b.pid && a.executable === b.executable && normalizeStart(a.startTime) === normalizeStart(b.startTime);
}
function socketRecords(raw: string): { name: string; state: string }[] {
  const result: { name: string; state: string }[] = [];
  let name: string | undefined;
  for (const line of raw.split('\n')) {
    if (line.startsWith('n')) name = line.slice(1);
    else if (name && line.startsWith('TST=')) { result.push({ name, state: line.slice(4) }); name = undefined; }
  }
  return result;
}
/** Verify live desktop ownership and endpoint evidence before the native diagnostics handshake. */
export function verifyRuntimeEvidence(config: CodexBridgeConfig, evidence: RuntimeEvidence): boolean {
  if (!sameProcess(evidence.server, config.server) || !sameProcess(evidence.desktop, config.desktop)) return false;
  if (config.version === 2 && (!config.relay || !sameProcess(evidence.relay ?? null, config.relay)
    || evidence.relayParentPid !== config.desktop.pid || evidence.serverParentPid !== config.relay.pid)) return false;
  if (config.desktopHelper && (config.version < 4 || !sameProcess(evidence.desktopHelper ?? null, config.desktopHelper)
    || evidence.helperParentPid !== config.desktop.pid)) return false;
  if ((config.version >= 3) && (!config.relay || !sameProcess(evidence.relay ?? null, config.relay)
    || evidence.serverParentPid !== (config.desktopHelper?.pid ?? config.desktop.pid) || evidence.relayParentPid !== config.server.pid)) return false;
  if(config.version===5){
    if(!config.nativeEndpoint?.startsWith('unix://'))return false;
    return evidence.serverSockets.split('\n').includes('n'+(evidence.nativeSocketPath??config.nativeEndpoint.slice(7)))
      && (evidence.relaySockets??'').split('\n').includes('n'+config.endpoint);
  }
  if(config.version===4&&(!config.nativeEndpoint||!socketRecords(evidence.relaySockets??'').some(s=>s.name===`127.0.0.1:${new URL(config.endpoint).port}`&&s.state==='LISTEN')))return false;
  const address = `127.0.0.1:${new URL(config.version===4?config.nativeEndpoint!:config.endpoint).port}`;
  const server = socketRecords(evidence.serverSockets);
  if (!server.some((socket) => socket.name === address && socket.state === 'LISTEN')) return false;
  return socketRecords(config.version !== 1 ? evidence.relaySockets ?? '' : evidence.desktopSockets).some((socket) => {
    if (socket.state !== 'ESTABLISHED') return false;
    const [local, remote, extra] = socket.name.split('->');
    return !extra && remote === address && /^127\.0\.0\.1:\d+$/.test(local)
      && server.some((peer) => peer.state === 'ESTABLISHED' && peer.name === `${address}->${local}`);
  });
}
async function runtimeProcesses(pids:number[],locale?:string) {
  try {
    const {stdout}=await execute('/bin/ps',['-p',pids.join(','),'-o','pid=,ppid=,lstart=,comm='],{timeout:2000,maxBuffer:16384,env:locale?{...process.env,LC_ALL:locale}:process.env});
    return parseRuntimeProcesses(stdout);
  } catch(error) { inconclusiveProbe(error);return new Map<number,ManagedProcess&{parentPid:number}>(); }
}
async function sockets(pids: number[], unix:boolean): Promise<Map<number,string>> {
  const byProcess=new Map<number,string>();
  try {
    const {stdout}=await execute('/usr/sbin/lsof', ['-nP','-a','-p',pids.join(','),unix?'-U':'-iTCP','-F',unix?'pn':'pnT'],{timeout:2000,maxBuffer:262144});
    for(const section of stdout.split(/(?=^p\d+$)/m)){
      const pid=Number(/^p(\d+)\n/.exec(section)?.[1]);
      if(pids.includes(pid))byProcess.set(pid,section);
    }
  }catch(error){inconclusiveProbe(error);/* A completed query with no sockets fails verification. */}
  return byProcess;
}
async function probeRuntime(config: CodexBridgeConfig): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  const relayPid=config.version!==1?config.relay?.pid:undefined;
  const helperPid=config.desktopHelper?.pid;
  const pids=[...new Set([config.server.pid,config.desktop.pid,...(relayPid?[relayPid]:[]),...(helperPid?[helperPid]:[])])];
  // New launchers record C-locale dates. For an already running GUI, compare
  // its original date text with OS evidence before opening either socket.
  const canonical=/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} /.test(normalizeStart(config.desktop.startTime));
  const [initial,evidence]=await Promise.all([runtimeProcesses(pids,canonical?'C':undefined),sockets([config.server.pid,relayPid??config.desktop.pid],config.version===5)]);
  let processes=initial;
  if(!canonical&&config.desktop.startTime.includes('月/')&&initial.has(config.desktop.pid)
    &&!sameProcess(initial.get(config.desktop.pid)!,config.desktop)){
    processes=await runtimeProcesses(pids,'zh_CN.UTF-8');
  }
  return verifyRuntimeEvidence(config,{
    server:processes.get(config.server.pid)??null,desktop:processes.get(config.desktop.pid)??null,
    nativeSocketPath:config.version===5?await realpath(config.nativeEndpoint!.slice(7)):undefined,
    serverSockets:evidence.get(config.server.pid)??'',desktopSockets:evidence.get(config.desktop.pid)??'',
    desktopHelper:helperPid?processes.get(helperPid)??null:undefined,helperParentPid:helperPid?processes.get(helperPid)?.parentPid:undefined,
    relay:relayPid?processes.get(relayPid)??null:undefined,relaySockets:relayPid?evidence.get(relayPid)??'':undefined,
    relayParentPid:relayPid?processes.get(relayPid)?.parentPid:undefined,serverParentPid:processes.get(config.server.pid)?.parentPid,
  });
}

/** A second client of a verified shared server. This class never launches Codex. */
export class CodexRpcBridge extends CodexBridgeCore {
  configureInferenceRouter(router:CodexInferenceRouter){this.inferenceRouter=router;}
  runtimeIdentity(){
    if(!this.connectedConfig||this.socket?.readyState!==WebSocket.OPEN)return '';
    const config=JSON.parse(this.connectedConfig) as CodexBridgeConfig;
    return createHash('sha256').update(JSON.stringify({server:config.server,codexHome:config.codexHome})).digest('hex');
  }
  coordinatedRouting(){return !!this.connectedConfig&&this.socket?.readyState===WebSocket.OPEN&&(JSON.parse(this.connectedConfig) as CodexBridgeConfig).version>=4;}
  registerNativeRoute(threadId:string,baseUrl:string){return registerNativeRoute(this.dataDirs[0],threadId,baseUrl);}
  async restorePersonalRoute(threadId:string,baseUrl:string){if(!this.coordinatedRouting())return false;return object(await this.rpc('cloustra/inference/restore-personal',{threadId,baseUrl})).restored===true;}
  async nativeRouteProof(threadId:string,baseUrl:string){if(!this.coordinatedRouting())return false;return object(await this.rpc('cloustra/inference/proof',{threadId,baseUrl})).bound===true;}
  private readonly discover: () => Promise<RuntimeDiscovery>;
  private discovery: RuntimeDiscovery | null = null;
  private discoverAfter = 0;
  private readonly dataDirs: string[];
  private readonly expectedHome: string;
  private readonly installation?: () => {executable:string|null;desktop:string|null;desktopHelper?:string|null};
  private readonly probe: (config: CodexBridgeConfig) => Promise<boolean>;
  private connecting: Promise<void> | null = null;
  private connectedConfig = '';
  private verifiedRevision = '';
  private verifiedWatch: {paths: string[]; revision: string; config: CodexBridgeConfig} | null = null;
  private retry: { revision: string; until: number; attempts: number; status: CodexBridgeStatus } | null = null;

  constructor(options: {
    dataDir: string;
    fallbackDataDirs?: string[];
    installation?: () => {executable:string|null;desktop:string|null;desktopHelper?:string|null};
    onNotification?: (notification: CodexNotification) => void;
    expectedCodexHome?: string;
    requestTimeoutMs?: number;
    /** Injectable OS evidence boundary; production uses process and TCP inspection. */
    probeRuntime?: (config: CodexBridgeConfig) => Promise<boolean>;
    /** OS discovery boundary. Never launches or replaces a native runtime. */
    discoverRuntime?: () => Promise<RuntimeDiscovery>;
  }) {
    super('darwin', options);
    this.installation = options.installation;
    this.dataDirs = [...new Set([options.dataDir,...(options.fallbackDataDirs??[])].map(directory=>resolve(directory)))];
    this.expectedHome = resolve(options.expectedCodexHome ?? join(homedir(), '.codex'));
    this.probe = options.probeRuntime ?? probeRuntime;
    this.discover = options.discoverRuntime ?? (() => this.installation
      ? discoverDesktopRuntime(this.installation(), this.expectedHome)
      : Promise.resolve({configs: [], desktopRunning: false}));
  }

  async connectIfNeeded(): Promise<void> {
    if (!this.stopped && this.socket?.readyState !== WebSocket.OPEN) await this.status();
  }

  protected async verifyConnection(): Promise<CodexBridgeStatus> {
    const watch = this.verifiedWatch;
    if (watch && this.socket?.readyState === WebSocket.OPEN) {
      const socket = this.socket;
      if (await this.metadataRevision(watch.paths) === watch.revision) {
        // v1's independently launched server can outlive its desktop. Relays
        // in v2+ close the backend when their owning desktop connection ends.
        let valid = watch.config.version !== 1;
        if (!valid) {
          try { valid = await this.probe(watch.config); }
          catch (error) {
            if (object(error).code === 'RUNTIME_PROBE_UNAVAILABLE') return {state:'unavailable',canSend:false,reasonCode:'runtime-probe-unavailable',reason:'本机连接检查暂未完成，稍后自动重试；草稿已保留。'} as CodexBridgeStatus;
          }
        }
        if (valid) {
          if (socket === this.socket && socket.readyState === WebSocket.OPEN) return {...connectedStatus};
        }
      }
      this.disconnect();
    }
    let candidates = await this.readCandidates();
    let revision = candidateRevision(candidates);
    if (this.verifiedRevision && this.verifiedRevision !== revision) this.disconnect();
    if (this.retry?.revision === revision && Date.now() < this.retry.until && Date.now() < this.discoverAfter) return {...this.retry.status};
    let status = await this.checkStatus(candidates, revision);
    if (!status.canSend && Date.now() >= this.discoverAfter) {
      this.discoverAfter = Date.now() + 5000;
      try {
        this.discovery = await this.discover();
        if (this.discovery.configs.length) {
          candidates = await this.readCandidates(); revision = candidateRevision(candidates);
          status = await this.checkStatus(candidates, revision);
        }
      } catch { /* A temporary OS inspection failure cannot prove a running app has no listener. */
        this.discovery = null;
      }
    }
    if (!status.canSend && this.discovery?.desktopRunning && !this.discovery.configs.length
      && status.reasonCode !== 'runtime-probe-unavailable') {
      status = {state: 'restart-required', canSend: false, reasonCode: 'desktop-without-shared-listener',
        action: 'quit-codex-and-relaunch-from-butler',
        reason: '已找到正在运行的 Codex，但本次启动未开放共享连接入口。云舱会自动寻找新入口；当前任务结束后，从云舱重新打开 Codex 即可接通。'};
    }
    if (status.canSend || candidates.every(candidate => !candidate.descriptor && !candidate.error)) this.retry = null;
    else {
      const attempts = this.retry?.revision === revision ? this.retry.attempts + 1 : 1;
      this.retry = {revision, attempts, status, until: Date.now() + Math.min(30000, 1000 * 2 ** Math.min(attempts - 1, 5))};
    }
    return status;
  }

  private async metadataRevision(paths: string[]): Promise<string> {
    const entries = await Promise.all(paths.map(async path => {
      try { return fileIdentity(await lstat(path)); }
      catch (error) { return (error as NodeJS.ErrnoException).code ?? 'unreadable'; }
    }));
    // The installation callback reads HostCapabilities' in-memory snapshot.
    return JSON.stringify([this.installation?.(), entries]);
  }

  private async readCandidates(): Promise<BridgeCandidate[]> {
    const saved = await Promise.all(this.dataDirs.map(async directory => {
      try { return {descriptor: await this.readConfig(directory)}; }
      catch (error) { return {descriptor: null, error}; }
    }));
    const discovered = await Promise.all((this.discovery?.configs ?? []).map(async config => {
      try { return {descriptor: await this.describeConfig(config)}; }
      catch (error) { return {descriptor: null, error}; }
    }));
    return [...saved, ...discovered];
  }

  private async checkStatus(candidates: BridgeCandidate[], revision: string): Promise<CodexBridgeStatus> {
    if (this.stopped) return { state: 'unavailable', canSend: false, reason: '会话连接已关闭。' };
    const paths = [...new Set([...this.dataDirs.flatMap(directory => [join(directory, 'codex-bridge.json'), join(directory, 'codex-connection.json')]), ...candidates.flatMap(candidate => candidate.descriptor?.paths ?? [])])];
    const metadata = await this.metadataRevision(paths);
    let failure:CodexBridgeStatus|null=null;
    let uncertain:CodexBridgeStatus|null=null;
    const uncertainConfigs=new Set<string>();
    // Candidates are explicit, same-user locations. Every candidate must pass
    // all existing file, process, home, handshake and socket identity checks.
    for(const candidate of candidates){
      let attemptedConnection=false;
      let config:CodexBridgeConfig|null=null;
      try{
        if (candidate.error) throw candidate.error;
        config=candidate.descriptor?.config ?? null;
        if(!config)continue;
        if(!await this.probe(config)){
          failure??={state:config.version!==1?'unavailable':'restart-required',canSend:false,reasonCode:'runtime-identity-stale',action:'quit-codex-and-relaunch-from-butler',reason:'原会话连接暂未就绪。'};
          continue;
        }
        attemptedConnection=true;
        await this.connect(config);
        const diagnostics=object(await this.rpc('server/diagnostics',{}));
        if(object(diagnostics.process).id!==config.server.pid)throw Error('共享会话进程身份与启动记录不一致。');
        if (candidateRevision(await this.readCandidates()) !== revision || await this.metadataRevision(paths) !== metadata || this.socket?.readyState !== WebSocket.OPEN) throw Error('共享会话启动记录或连接已变化，请重试。');
        this.verifiedRevision = revision;
        this.verifiedWatch = {paths, revision: metadata, config};
        return {...connectedStatus};
      }catch(error){
        if(object(error).code==='RUNTIME_PROBE_UNAVAILABLE'){
          // Pause new dispatch; do not destroy pending responses/subscriptions
          // on an already-verified candidate merely because inspection stalled.
          // A stale primary may coexist with a healthy legacy/fallback runtime.
          if(config)uncertainConfigs.add(JSON.stringify(config));
          uncertain={state:'unavailable',canSend:false,reasonCode:'runtime-probe-unavailable',reason:'本机连接检查暂未完成，稍后自动重试；草稿已保留。'};
          continue;
        }
        if(attemptedConnection)this.disconnect();
        failure??={state:'unavailable',canSend:false,reasonCode:'connection-validation-failed',action:'repair-codex-connection',reason:error instanceof Error?error.message.slice(0,300):'共享会话连接暂不可用。'};
      }
    }
    if(uncertain&&uncertainConfigs.has(this.connectedConfig))return uncertain;
    this.disconnect();
    // An obsolete fallback only disproves its own identity. A busy primary
    // can still validate on the next check, including before the first socket opens.
    if(uncertain&&(!failure||failure.reasonCode==='runtime-identity-stale'))return uncertain;
    if(failure)return failure;
    if(await this.automaticConnectionInstalled())return {state:'unavailable',canSend:false,reasonCode:'relay-not-started',action:'quit-codex-and-relaunch-from-butler',reason:'共享入口已安装，当前仅能读取历史，尚未发现本次 Codex 的 relay 记录。当前启动可能未经过共享入口；请完成任务并正常退出 Codex，再从云舱打开。'};
    return {state:'restart-required',canSend:false,reasonCode:'shared-connection-not-installed',action:'repair-codex-connection',reason:'未发现用户级共享连接。请在本机“功能状态”中安装/修复 Codex 连接，再完成任务并正常退出、重新打开 Codex。'};
  }

  /** Return only the desktop-owned mode, never the rest of the native config. */
  private readonly desktop = new NativeDesktopTools(this, (method,params)=>this.rpc(method,params), ()=>this.assertInferenceAllowed());
  nativeDesktopMode = this.desktop.nativeDesktopMode.bind(this.desktop);
  nativeAppCapabilities = this.desktop.nativeAppCapabilities.bind(this.desktop);
  nativeAppTool = this.desktop.nativeAppTool.bind(this.desktop);

  private async automaticConnectionInstalled(): Promise<boolean> {
    for(const directory of this.dataDirs){
      let file;
      try{
        file=await open(join(directory,'codex-connection.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        const stat=await file.stat();
        if(!stat.isFile()||stat.nlink!==1||stat.size>4096||(stat.mode&0o077)!==0||stat.uid!==process.getuid?.())continue;
        const value=JSON.parse(await file.readFile('utf8'));
        if(value.version===1&&value.mode==='desktop-relay')return true;
      }catch{}finally{await file?.close();}
    }
    return false;
  }

  private async readConfig(directory:string): Promise<BridgeDescriptor | null> {
    let file;
    try { file = await open(join(directory, 'codex-bridge.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('无法安全读取共享会话启动记录。'); }
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384 || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) throw new Error('共享会话启动记录的权限或大小不正确。');
      return await this.describeConfig(JSON.parse(await file.readFile('utf8')), fileIdentity(stat));
    } finally { await file.close(); }
  }

  private async describeConfig(value: unknown, sourceIdentity: unknown = 'discovered'): Promise<BridgeDescriptor> {
      const config = object(value);
      const installation = this.installation?.();
      const socketIdentity: unknown[] = [];
      const paths: string[] = [];
      const expectedKernel = installation ? installation.executable : codexExecutable;
      const expectedDesktop = installation ? installation.desktop : desktopExecutable;
      if(config.version===5){
        if(typeof config.endpoint!=='string'||typeof config.nativeEndpoint!=='string')throw Error('共享会话地址不正确。');
        const dir=dirname(config.endpoint);
        if(!new RegExp('^/private/tmp/cloustra-codex-'+process.getuid?.()+'-[0-9a-f-]{36}$').test(dir)
          ||config.endpoint!==join(dir,'backend.sock')||config.nativeEndpoint!=='unix://'+join(dir,'native.sock'))throw Error('本机管道路径无效。');
        const alias=join(dir,'native.sock');
        // Native Codex may publish its short listener under its private daemon directory.
        const bound=await realpath(alias);
        socketIdentity.push(bound, fileIdentity(await lstat(alias)));
        paths.push(dir, config.endpoint, alias, bound);
        if(bound!==alias){
          const daemonDir='/private/tmp/codex-daemon-'+process.getuid?.();
          if(dirname(bound)!==daemonDir||!/^[0-9a-f]{64}$/.test(bound.slice(daemonDir.length+1)))throw Error('原生管道路径无效。');
          const daemon=await lstat(daemonDir);
          socketIdentity.push(fileIdentity(daemon));
          paths.push(daemonDir);
          if(!daemon.isDirectory()||(daemon.mode&0o077)!==0||daemon.uid!==process.getuid?.())throw Error('原生管道目录身份不匹配。');
        }
        const [parent,backend,native]=await Promise.all([lstat(dir),lstat(config.endpoint),lstat(bound)]);
        socketIdentity.push(...[parent,backend,native].map(fileIdentity));
        if(!parent.isDirectory()||(parent.mode&0o077)!==0||parent.uid!==process.getuid?.()
          ||![backend,native].every(entry=>entry.isSocket()&&entry.uid===parent.uid))throw Error('本机管道身份不匹配。');
      }else{
        const endpoint=new URL(String(config.endpoint));
        if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||Number(endpoint.port)<1024||endpoint.username||endpoint.password
          ||endpoint.search||endpoint.hash||!['','/','/rpc'].includes(endpoint.pathname))throw Error('共享会话地址不正确。');
      }
      if ((config.version !== 1 && config.version !== 2 && config.version !== 3 && config.version !== 4 && config.version !== 5)
        || typeof config.codexHome !== 'string' || resolve(config.codexHome) !== this.expectedHome
        || !expectedKernel || !expectedDesktop || !validIdentity(config.server, expectedKernel) || !validIdentity(config.desktop, expectedDesktop)
        || config.server.pid === config.desktop.pid
        || (config.version !== 1 && (!validIdentity(config.relay, String(object(config.relay).executable))
          || !/^\/.*\/node$/.test(String(object(config.relay).executable))
          || [config.server.pid, config.desktop.pid].includes(Number(object(config.relay).pid))))) throw new Error('共享会话启动记录未通过本机身份校验。');
      if(config.desktopHelper!==undefined){
        if((config.version!==4&&config.version!==5)||!installation?.desktopHelper||!validIdentity(config.desktopHelper,installation.desktopHelper)
          ||[config.server.pid,config.desktop.pid,object(config.relay).pid].includes(config.desktopHelper.pid))throw Error('桌面辅助进程与已安装应用不符。');
      }
      if(config.version===4){
        let native:URL;try{native=new URL(String(config.nativeEndpoint));}catch{throw Error('原生连接地址无效。');}
        if(native.protocol!=='ws:'||native.hostname!=='127.0.0.1'||!native.port||Number(native.port)<1024||native.username||native.password||native.search||native.hash||native.pathname!=='/'||native.href===new URL(String(config.endpoint)).href)throw Error('原生连接地址无效。');
      }
      return {config: config as unknown as CodexBridgeConfig, revision: JSON.stringify([config, sourceIdentity, installation, socketIdentity]), paths};
  }

  protected resetTransport() {
    this.connectedConfig = '';
    this.verifiedRevision = '';
    this.verifiedWatch = null;
  }

  private async connect(config: CodexBridgeConfig): Promise<void> {
    if (this.stopped) throw new SentRequestError('会话连接已关闭。', 'not-sent');
    const fingerprint = JSON.stringify(config);
    if (this.connecting) { await this.connecting; return this.connect(config); }
    if (this.socket?.readyState === WebSocket.OPEN && this.connectedConfig === fingerprint) return;
    this.disconnect();
    const connection = (async () => {
      const socket = config.version === 5 ? new CodexUnixTransport(config.endpoint) : new WebSocket(config.endpoint, this.websocketOptions);
      await this.initializeTransport(socket, initialized => {
        if (typeof initialized.codexHome !== 'string' || resolve(initialized.codexHome) !== this.expectedHome) {
          throw new Error('共享会话使用了另一个 Codex 数据目录。');
        }
      });
      this.connectedConfig = fingerprint;
    })();
    this.connecting = connection;
    try { await connection; } finally { if (this.connecting === connection) this.connecting = null; }
  }
}
