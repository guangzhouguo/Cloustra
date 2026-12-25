import {CodexInteractions} from '../src/server/codex-interactions.js';
import {CodexControlSources} from '../src/server/codex-control-view.js';
import {CodexPendingCounts} from '../src/server/codex-pending-counts.js';
import {CodexActivityStatus} from '../src/server/codex-activity-status.js';
import {bridgeContract} from './codex-bridge-contract.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { WebSocketServer, type WebSocket } from 'ws';
import { CodexRpcBridge, SentRequestError, verifyRuntimeEvidence, parseRuntimeProcesses, type CodexBridgeConfig } from '../src/server/codex-bridge.js';
import { CodexDeliveryService, CodexDeliveryStore } from '../src/server/codex-delivery.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const home = '/Users/example/.codex';
const serverProcess = { pid: 41001, startTime: 'Fri Oct 9 20:00:00 2026', executable: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex' };
const desktopProcess = { pid: 41002, startTime: 'Fri Oct 9 20:00:01 2026', executable: '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT' };

it('reads process and parent identity from one OS snapshot including executable paths with spaces',()=>{
 const rows=parseRuntimeProcesses(' 41001 41002 Fri Oct  9 20:00:00 2026 '+serverProcess.executable+'\n 41002 1 Fri Oct  9 20:00:01 2026 /Applications/Example App.app/Contents/MacOS/App\n');
 expect(rows.get(41001)).toEqual({...serverProcess,parentPid:41002});
 expect(rows.get(41002)?.executable).toBe('/Applications/Example App.app/Contents/MacOS/App');
 expect(rows.has(99999)).toBe(false);
 expect(()=>parseRuntimeProcesses('truncated inspection')).toThrow();
});

it('reads legacy Chinese ps start times without treating the date slash as an executable',()=>{
 const start='五 11月/20 17:20:42 2026';
 const row=parseRuntimeProcesses(' 312  22 '+start+'   /Applications/ChatGPT.app/Contents/MacOS/ChatGPT').get(312);
 expect(row).toEqual({pid:312,parentPid:22,startTime:start,executable:'/Applications/ChatGPT.app/Contents/MacOS/ChatGPT'});
 expect(()=>parseRuntimeProcesses(' 312  22 missing-start /Applications/ChatGPT')).toThrow();
});

it('checks both private Unix listeners and the original desktop process chain',()=>{
 const relay={...serverProcess,pid:41003,executable:'/example/node'};
 const endpoint='/private/tmp/example/backend.sock';
 const native='/private/tmp/example/native.sock';
 const bound='/private/tmp/codex-daemon-501/'+'a'.repeat(64);
 const config:CodexBridgeConfig={version:5,endpoint,nativeEndpoint:'unix://'+native,codexHome:home,server:serverProcess,desktop:desktopProcess,relay};
 const evidence={server:serverProcess,desktop:desktopProcess,relay,serverParentPid:desktopProcess.pid,relayParentPid:serverProcess.pid,
   desktopSockets:'',serverSockets:'n'+bound+'\n',relaySockets:'n'+endpoint+'\n',nativeSocketPath:bound};
 expect(verifyRuntimeEvidence(config,evidence)).toBe(true);
 expect(verifyRuntimeEvidence(config,{...evidence,relayParentPid:desktopProcess.pid})).toBe(false);
 expect(verifyRuntimeEvidence(config,{...evidence,serverSockets:'n'+bound+'-other\n'})).toBe(false);
 expect(verifyRuntimeEvidence(config,{...evidence,relaySockets:'n'+native+'\n'})).toBe(false);
});

async function fixture(options: { version?: 1 | 2; diagnosticPid?: number; serverHome?: string; verified?: boolean; probe?: () => Promise<boolean> } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'butler-rpc-'));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wss, 'listening');
  cleanups.push(async () => { for (const peer of wss.clients) peer.terminate(); await new Promise<void>((resolve) => wss.close(() => resolve())); });
  const address = wss.address();
  if (typeof address === 'string' || !address) throw new Error('Missing listener');
  const config: CodexBridgeConfig = { version: options.version ?? 1, ...(options.version === 2 ? {relay: {pid: 41003, startTime: desktopProcess.startTime, executable: process.execPath}} : {}), endpoint: `ws://127.0.0.1:${address.port}`, codexHome: home, server: serverProcess, desktop: desktopProcess };
  await writeFile(join(dataDir, 'codex-bridge.json'), JSON.stringify(config), { mode: 0o600 });
  const received: Record<string, unknown>[] = [];
  let peer: WebSocket | undefined;
  let onRequest: ((message: Record<string, any>, socket: WebSocket) => boolean) | undefined;
  let origin: string | undefined;
  wss.on('connection', (socket, request) => {
    peer = socket; origin = request.headers.origin;
    socket.on('message', (bytes) => {
      const message = JSON.parse(bytes.toString()); received.push(message);
      if (onRequest?.(message, socket)) return;
      if (!message.method || message.id === undefined) return;
      const result = message.method === 'initialize'
        ? { userAgent: 'codex/0.162.0-alpha.2', codexHome: options.serverHome ?? home, platformFamily: 'unix', platformOs: 'macos' }
        : message.method === 'server/diagnostics' ? { process: { id: options.diagnosticPid ?? 41001, residentMemoryBytes: null, physicalFootprintBytes: null }, gauges: [] }
          : { thread: { id: (message.params as any)?.threadId, status: { type: 'idle' } } };
      socket.send(JSON.stringify({ id: message.id, result }));
    });
  });
  const notifications: { method: string; params?: unknown }[] = [];
  let verified = options.verified ?? true;
  const bridge = new CodexRpcBridge({ dataDir, expectedCodexHome: home, requestTimeoutMs: 500, probeRuntime: options.probe ?? (async () => verified), onNotification: (event) => notifications.push(event) });
  cleanups.push(async () => bridge.close());
  return { dataDir, config, bridge, received, notifications, get peer() { return peer!; }, get origin() { return origin; }, async setVerified(value: boolean) { verified = value; if (!value && peer) { peer.terminate(); await vi.waitFor(() => expect(bridge.runtimeIdentity()).toBe('')); } }, setHandler(handler: typeof onRequest) { onRequest = handler; } };
}

describe('Codex shared runtime bridge', () => {
  it('discovers a live desktop relay when the saved address belongs to a vanished runtime', async () => {
    const f = await fixture({version: 2});
    await writeFile(join(f.dataDir, 'codex-bridge.json'), JSON.stringify({ ...f.config, version: 5,
      endpoint: '/private/tmp/cloustra-codex-' + process.getuid?.() + '-00000000-0000-0000-0000-000000000000/backend.sock',
      nativeEndpoint: 'unix:///private/tmp/cloustra-codex-' + process.getuid?.() + '-00000000-0000-0000-0000-000000000000/native.sock' }), {mode: 0o600});
    let searches = 0;
    const bridge = new CodexRpcBridge({dataDir: f.dataDir, expectedCodexHome: home, probeRuntime: async () => true,
      discoverRuntime: async () => { searches++; return {configs: [f.config], desktopRunning: true}; }});
    cleanups.push(async () => bridge.close());
    for (let n = 0; n < 10; n++) {
      expect(await bridge.request('thread/read', {threadId: 'original-chat'})).toMatchObject({thread: {id: 'original-chat'}});
    }
    expect(searches).toBe(1);
    expect(f.received.filter(m => m.method === 'initialize')).toHaveLength(1);
    expect(f.received.filter(m => m.method === 'server/diagnostics')).toHaveLength(1);
    expect(f.received.some(m => m.method === 'thread/start' || m.method === 'thread/queue/add')).toBe(false);
  });

  it('keeps searching after a running desktop has no shared listener and connects when one appears', async () => {
    const f = await fixture({version: 2});
    await rm(join(f.dataDir, 'codex-bridge.json'));
    let now = Date.now(), available = false;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const bridge = new CodexRpcBridge({dataDir: f.dataDir, expectedCodexHome: home, probeRuntime: async () => true,
      discoverRuntime: async () => ({configs: available ? [f.config] : [], desktopRunning: true})});
    cleanups.push(async () => bridge.close());
    expect(await bridge.status()).toMatchObject({canSend: false, reasonCode: 'desktop-without-shared-listener'});
    expect(f.received).toEqual([]);
    available = true; now += 5001;
    await bridge.connectIfNeeded();
    expect(await bridge.request('thread/read', {threadId: 'existing-chat'})).toMatchObject({thread: {id: 'existing-chat'}});
  });

  it('does not accept a discovered relay from another Codex home', async () => {
    const f = await fixture({version: 2, serverHome: '/Users/someone-else/.codex'});
    await rm(join(f.dataDir, 'codex-bridge.json'));
    const bridge = new CodexRpcBridge({dataDir: f.dataDir, expectedCodexHome: home, probeRuntime: async () => true,
      discoverRuntime: async () => ({configs: [f.config], desktopRunning: true})});
    cleanups.push(async () => bridge.close());
    await expect(bridge.request('thread/queue/add', {})).rejects.toMatchObject({delivery: 'not-sent'});
    expect(f.received.some(m => m.method === 'initialize')).toBe(true);
    expect(f.received.some(m => m.method === 'thread/queue/add')).toBe(false);
  });

  it('reconnects a discovered relay after loss without replaying an uncertain submission', async () => {
    const f = await fixture({version: 2});
    await rm(join(f.dataDir, 'codex-bridge.json'));
    const bridge = new CodexRpcBridge({dataDir: f.dataDir, expectedCodexHome: home, probeRuntime: async () => true,
      discoverRuntime: async () => ({configs: [f.config], desktopRunning: true})});
    cleanups.push(async () => bridge.close());
    f.setHandler((message, socket) => {
      if (message.method !== 'thread/queue/add') return false;
      socket.terminate(); return true;
    });
    await expect(bridge.request('thread/queue/add', {threadId: 'existing-chat'})).rejects.toMatchObject({delivery: 'unknown'});
    await bridge.connectIfNeeded();
    expect(await bridge.status()).toMatchObject({canSend: true});
    expect(f.received.filter(m => m.method === 'thread/queue/add')).toHaveLength(1);
  });

  it.each([false,true])('reuses a verified live connection for sequential requests without repeating OS or diagnostics probes (listed=%s)', async listed => {
    let probes = 0;
    const f = await fixture({version: 2, probe: async () => { probes++; return true; }});
    if(listed){
      f.setHandler((message,socket)=>{
        if(message.method!=='thread/list')return false;
        const data=Array.from({length:25},(_,index)=>({id:'session-'+index,originator:'codex_cli_rs',status:{type:'active'}}));
        socket.send(JSON.stringify({id:message.id,result:{data,nextCursor:null}}));return true;
      });
      await f.bridge.request('thread/list',{limit:25});
    }
    for (let index = 0; index < 25; index++) {
      await f.bridge.subscribeThread('session-' + index);
      const current=await f.bridge.request('thread/read', {threadId: 'session-' + index});
      expect(current).toMatchObject({thread:{status:{type:'idle'}}});
    }
    expect(probes).toBe(1);
    expect(f.received.filter(message => message.method === 'server/diagnostics')).toHaveLength(1);
    expect(f.received.filter(message => message.method === 'thread/read')).toHaveLength(listed?25:50);
    expect(f.received.filter(message => message.method === 'thread/resume')).toHaveLength(25);
  });

  it('forgets a previously read thread origin when the verified connection changes',async()=>{
    const f=await fixture({version:2}),id='original';
    let originator='codex_cli_rs';
    f.setHandler((message,socket)=>{
      if(message.method!=='thread/read')return false;
      socket.send(JSON.stringify({id:message.id,result:{thread:{id,originator}}}));return true;
    });
    await f.bridge.request('thread/read',{threadId:id});
    await f.bridge.request('thread/resume',{threadId:id});
    expect(f.received.filter(m=>m.method==='thread/read')).toHaveLength(1);
    const path=join(f.dataDir,'codex-bridge.json');
    await writeFile(path+'.new',JSON.stringify(f.config),{mode:0o600});await rename(path+'.new',path);
    originator='mac_butler_orchestration';
    await expect(f.bridge.request('thread/resume',{threadId:id})).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.filter(m=>m.method==='thread/read')).toHaveLength(2);
    expect(f.received.filter(m=>m.method==='thread/resume')).toHaveLength(1);
  });

  it('revalidates an atomically replaced descriptor even when its content is identical', async () => {
    let probes = 0;
    const f = await fixture({version: 2, probe: async () => { probes++; return true; }});
    await f.bridge.status();
    const path = join(f.dataDir, 'codex-bridge.json');
    await writeFile(path + '.new', JSON.stringify(f.config), {mode: 0o600});
    await rename(path + '.new', path);
    expect((await f.bridge.status()).canSend).toBe(true);
    expect(probes).toBe(2);
    expect(f.received.filter(message => message.method === 'initialize')).toHaveLength(2);
  });

  it.each(['remove', 'permissions'])('invalidates a live connection after descriptor %s', async change => {
    const f = await fixture();
    await f.bridge.status();
    const path = join(f.dataDir, 'codex-bridge.json');
    if (change === 'remove') await rm(path); else await chmod(path, 0o644);
    await expect(f.bridge.request('thread/queue/add', {})).rejects.toMatchObject({delivery: 'not-sent'});
    expect(f.bridge.runtimeIdentity()).toBe('');
    expect(f.received.some(message => message.method === 'thread/queue/add')).toBe(false);
  });

  it('shares reconnect failure backoff and retries only a fresh call without replaying an uncertain write', async () => {
    let probes = 0, verified = true;
    const f = await fixture({version: 2, probe: async () => { probes++; return verified; }});
    await f.bridge.status();
    f.setHandler((message, socket) => { if (message.method !== 'thread/queue/add') return false; socket.terminate(); return true; });
    await expect(f.bridge.request('thread/queue/add', {threadId: 'one'})).rejects.toMatchObject({delivery: 'unknown'});
    verified = false;
    expect((await f.bridge.status()).canSend).toBe(false);
    for (let index = 0; index < 10; index++) expect((await f.bridge.status()).canSend).toBe(false);
    expect(probes).toBe(2);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 1100);
    verified = true;
    expect((await f.bridge.status()).canSend).toBe(true);
    expect(probes).toBe(3);
    expect(f.received.filter(message => message.method === 'thread/queue/add')).toHaveLength(1);
  });

  it('does not move a request delayed by routing onto a newly connected socket', async () => {
    const f = await fixture({version: 2});
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered = false;
    f.bridge.configureInferenceRouter(async (_method, params, _options, send) => { entered = true; await gate; return send(params); });
    const pending = f.bridge.request('thread/queue/add', {threadId: 'old'});
    await vi.waitFor(() => expect(entered).toBe(true));
    f.peer.terminate();
    await vi.waitFor(() => expect(f.bridge.runtimeIdentity()).toBe(''));
    expect((await f.bridge.status()).canSend).toBe(true);
    release();
    await expect(pending).rejects.toMatchObject({delivery: 'not-sent'});
    expect(f.received.some(message => message.method === 'thread/queue/add')).toBe(false);
  });

  it('still rechecks legacy v1 desktop ownership when its independent server remains live', async () => {
    let valid = true;
    const f = await fixture({probe: async () => valid});
    expect((await f.bridge.status()).canSend).toBe(true);
    valid = false;
    await expect(f.bridge.request('thread/queue/add', {})).rejects.toMatchObject({delivery: 'not-sent'});
    expect(f.received.some(message => message.method === 'thread/queue/add')).toBe(false);
  });

  it('rechecks a changed installation snapshot without trusting an unchanged descriptor', async () => {
    const f = await fixture({version: 2});
    let installed = true;
    const bridge = new CodexRpcBridge({dataDir: f.dataDir, expectedCodexHome: home, probeRuntime: async () => true,
      installation: () => ({executable: installed ? serverProcess.executable : null, desktop: installed ? desktopProcess.executable : null})});
    cleanups.push(async () => bridge.close());
    expect((await bridge.status()).canSend).toBe(true);
    installed = false;
    await expect(bridge.request('thread/queue/add', {})).rejects.toMatchObject({delivery: 'not-sent'});
    expect(bridge.runtimeIdentity()).toBe('');
  });

  it('does not delay recovery when a failed descriptor is replaced during backoff', async () => {
    let valid = false, probes = 0;
    const f = await fixture({version: 2, probe: async () => { probes++; return valid; }});
    expect((await f.bridge.status()).canSend).toBe(false);
    valid = true;
    const path = join(f.dataDir, 'codex-bridge.json');
    await writeFile(path + '.new', JSON.stringify(f.config), {mode: 0o600});
    await rename(path + '.new', path);
    expect((await f.bridge.status()).canSend).toBe(true);
    expect(probes).toBe(2);
  });

  it('connects on a later host heartbeat when the desktop starts second, without sending a turn',async()=>{
    const f=await fixture(),path=join(f.dataDir,'codex-bridge.json');
    await rm(path);
    await f.bridge.connectIfNeeded();
    expect(f.received).toHaveLength(0);
    await writeFile(path,JSON.stringify(f.config),{mode:0o600});
    await f.bridge.connectIfNeeded();
    expect(f.bridge.runtimeIdentity()).toBeTruthy();
    const requests=f.received.length;
    await f.bridge.connectIfNeeded();
    expect(f.received).toHaveLength(requests);
    expect(f.received.some(m=>m.method==='turn/start')).toBe(false);
  });
  it('retries an inconclusive primary at startup even when a legacy record is conclusively stale',async()=>{
    const f=await fixture(),legacy=await mkdtemp(join(tmpdir(),'butler-stale-legacy-'));
    cleanups.push(()=>rm(legacy,{recursive:true,force:true}));
    await writeFile(join(legacy,'codex-bridge.json'),JSON.stringify({...f.config,server:{...f.config.server,pid:42001}}),{mode:0o600});
    let busy=true;
    const bridge=new CodexRpcBridge({dataDir:f.dataDir,fallbackDataDirs:[legacy],expectedCodexHome:home,probeRuntime:async config=>{
      if(config.server.pid===42001)return false;
      if(busy)throw Object.assign(Error('OS inspection timed out'),{code:'RUNTIME_PROBE_UNAVAILABLE'});
      return true;
    }});
    cleanups.push(async()=>bridge.close());
    const result=await bridge.status();
    expect(result).toMatchObject({canSend:false,reasonCode:'runtime-probe-unavailable'});
    expect(result.action).toBeUndefined();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1100);
    busy=false;expect((await bridge.status()).canSend).toBe(true);
  });
  it('continues to the verified fallback when an obsolete primary record cannot be inspected',async()=>{
    const f=await fixture(),primary=await mkdtemp(join(tmpdir(),'butler-primary-'));
    cleanups.push(()=>rm(primary,{recursive:true,force:true}));
    await writeFile(join(primary,'codex-bridge.json'),JSON.stringify({...f.config,server:{...f.config.server,pid:42001}}),{mode:0o600});
    let busy=false;
    const bridge=new CodexRpcBridge({dataDir:primary,fallbackDataDirs:[f.dataDir],expectedCodexHome:home,requestTimeoutMs:500,probeRuntime:async config=>{
      if(config.server.pid===42001){if(busy)throw Object.assign(Error('timeout'),{code:'RUNTIME_PROBE_UNAVAILABLE'});return false;}return true;
    }});cleanups.push(async()=>bridge.close());
    expect((await bridge.status()).canSend).toBe(true);
    let reply:(()=>void)|undefined;
    f.setHandler((message,socket)=>{if(message.method!=='thread/read')return false;reply=()=>socket.send(JSON.stringify({id:message.id,result:{thread:{id:'original'}}}));return true;});
    const read=bridge.request('thread/read',{threadId:'original'}).catch(error=>error);
    while(!reply)await new Promise(r=>setTimeout(r,1));
    busy=true;expect((await bridge.status()).canSend).toBe(true);
    reply();expect(await read).toEqual({thread:{id:'original'}});
    expect(f.received.filter(m=>m.method==='initialize')).toHaveLength(1);
  });
  it.each([1, 2] as const)('preserves the in-flight read while applying version %i ownership checks',async(version)=>{
    let busy=false, probes=0;
    const f=await fixture({version,probe:async()=>{probes++;if(busy)throw Object.assign(Error('OS inspection timed out'),{code:'RUNTIME_PROBE_UNAVAILABLE'});return true;}});
    let reply:(()=>void)|undefined;
    f.setHandler((message,socket)=>{if(message.method!=='thread/read')return false;reply=()=>socket.send(JSON.stringify({id:message.id,result:{thread:{id:'original'}}}));return true;});
    const read=f.bridge.request('thread/read',{threadId:'original'}).catch(error=>error);
    while(!reply)await new Promise(r=>setTimeout(r,1));
    busy=true;
    const status=await f.bridge.status();
    expect(status).toMatchObject({canSend:version !== 1});
    expect(probes).toBe(version === 1 ? 2 : 1);
    reply();expect(await read).toEqual({thread:{id:'original'}});
    busy=false;expect(await f.bridge.status()).toMatchObject({canSend:true});
    expect(f.received.filter(m=>m.method==='initialize')).toHaveLength(1);
    expect(f.received.some(m=>m.method==='thread/queue/add')).toBe(false);
  });
  it('does not acquire cold writers on a host restart and still follows active approvals',async()=>{
    const f=await fixture();
    const interactions=new CodexInteractions({bridge:f.bridge});
    const sources=new CodexControlSources();
    const counts=new CodexPendingCounts({list:(id,_source,priority)=>sources.readLive(id,interactions,priority)});
    f.setHandler((message,socket)=>{
      const id=message.params?.threadId;
      if(message.method==='thread/read'){
        expect(message.params.includeTurns).toBe(false);
        socket.send(JSON.stringify({id:message.id,result:{thread:{id:id==='wrong'?'other':id,
          status:{type:id==='cold'?'notLoaded':id==='idle'?'idle':'active'}}}}));
        return true;
      }
      if(message.method==='thread/resume'&&id==='running'){
        socket.send(JSON.stringify({id:47,method:'item/commandExecution/requestApproval',params:{threadId:id,turnId:'turn',command:'date'}}));
      }
      return false;
    });
    const resumed=()=>f.received.filter(m=>m.method==='thread/resume').map(m=>(m.params as {threadId:string}).threadId);
    await counts.refresh(['cold','idle','wrong','running']);
    expect(resumed()).toEqual(['running']);
    expect(counts.get('running')).toBe(1);
    expect(counts.get('idle')).toBe(0);
    expect(counts.get('wrong')).toBeUndefined();
    // An immediate user action must not inherit a passive live cache entry.
    await sources.readLive('cold',interactions);
    expect(resumed()).toEqual(['running','cold']);
    expect(f.received.some(m=>m.method==='turn/start'||m.id===47)).toBe(false);
    interactions.close();
  });

  it('does not lock an unloaded thread just to watch history, and retries when it becomes active',async()=>{
    const f=await fixture();
    const activity=new CodexActivityStatus({bridge:f.bridge});
    let active=false;
    f.setHandler((message,socket)=>{
      if(message.method!=='thread/read')return false;
      socket.send(JSON.stringify({id:message.id,result:{thread:{id:'original',status:{type:active?'active':'notLoaded'}}}}));
      return true;
    });
    const resumed=()=>f.received.filter(m=>m.method==='thread/resume').length;
    activity.watch('original');
    await vi.waitFor(()=>expect(f.received.some(m=>m.method==='thread/read')).toBe(true));
    expect(resumed()).toBe(0);
    active=true;
    await vi.waitFor(()=>{activity.watch('original');expect(resumed()).toBe(1);});
    activity.close();
  });

  it('does not retry an external writer in the background or cache a conflict after release',async()=>{
    const f=await fixture();
    const interactions=new CodexInteractions({bridge:f.bridge});
    const sources=new CodexControlSources();
    let held=true;
    f.setHandler((message,socket)=>{
      if(message.method!=='thread/resume'||!held)return false;
      socket.send(JSON.stringify({id:message.id,error:{code:-32600,message:'thread original already has an active writer'}}));
      return true;
    });
    await expect(sources.readLive('original',interactions)).rejects.toThrow('另一个 Codex 进程占用');
    await sources.readLive('original',interactions,'background');
    expect(f.received.filter(m=>m.method==='thread/resume')).toHaveLength(1);
    held=false;
    await expect(sources.readLive('original',interactions)).resolves.toMatchObject({threadId:'original'});
    expect(f.received.filter(m=>m.method==='thread/resume')).toHaveLength(2);
    expect(f.received.some(m=>m.method==='turn/start'||m.method==='thread/queue/add')).toBe(false);
    interactions.close();
  });

  it('checks native identity once for a new subscription and still routes the resume',async()=>{
    let probes=0;
    const f=await fixture({probe:async()=>{probes++;return true;}});
    const routed:string[]=[];
    f.bridge.configureInferenceRouter(async(method,params,_options,send)=>{routed.push(method);return send(params);});
    await f.bridge.subscribeThread('original');
    expect(probes).toBe(1);expect(routed).toEqual(['thread/resume']);
    expect(f.received.filter(m=>m.method==='server/diagnostics')).toHaveLength(1);
  });
  it('uses the source adapter for native creation and subscription in the same verified process', async()=>{
    const f=await fixture();const routed:string[]=[];
    f.bridge.configureInferenceRouter(async(method,params,_options,send)=>{routed.push(method);return send({...params as object,...method==='thread/start'?{config:{openai_base_url:'http://127.0.0.1:1234/v1'}}:{}});});
    await f.bridge.request('thread/start',{}, {inferenceSource:'owner-brain'});await f.bridge.subscribeThread('original');
    expect(routed).toEqual(['thread/start','thread/resume']);
    expect(f.received.find(x=>x.method==='thread/start')?.params).toEqual({config:{openai_base_url:'http://127.0.0.1:1234/v1'}});
    expect(f.bridge.runtimeIdentity()).toMatch(/^[a-f0-9]{64}$/);
  });
  it('sends a permission recovery only over the selected managed transport',async()=>{
    const f=await fixture(),params={threadId:'original',excludeTurns:true,permissions:':read-only',approvalPolicy:'on-request',approvalsReviewer:'user'};
    const options={requireManagedRoute:true as const};
    await expect(f.bridge.request('thread/resume',params,options)).rejects.toMatchObject({delivery:'not-sent'});
    f.bridge.configureInferenceRouter(async(_method,value,_options,send)=>send(value));
    await expect(f.bridge.request('thread/resume',params,options)).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.some(r=>r.method==='thread/resume')).toBe(false);
    const base='http://127.0.0.1:1234/'+ 'a'.repeat(43)+'/v1';
    vi.spyOn(f.bridge,'coordinatedRouting').mockReturnValue(true);
    f.bridge.configureInferenceRouter(async(_method,value,_options,send)=>send(value,base));
    await f.bridge.request('thread/resume',params,options);
    expect(f.received.find(r=>r.method==='cloustra/inference/request')?.params).toEqual({method:'thread/resume',params,baseUrl:base});
    expect(f.received.some(r=>r.method==='thread/resume')).toBe(false);
  });
  it('marks source admission failures as not sent before dispatching a native mutation', async () => {
    const f = await fixture();
    f.bridge.configureInferenceGuard(async () => { throw new Error('推理来源校验暂不可用'); });
    await expect(f.bridge.request('thread/queue/add', {threadId:'original'}))
      .rejects.toMatchObject({delivery:'not-sent',message:'推理来源校验暂不可用'});
    expect(f.received.some(message=>message.method==='thread/queue/add')).toBe(false);
  });

  it('records a pre-dispatch admission rejection as a failed delivery with its explanation', async () => {
    const f = await fixture();
    f.bridge.configureInferenceGuard(async () => { throw new Error('推理来源校验暂不可用'); });
    const store = new CodexDeliveryStore(join(f.dataDir,'delivery.sqlite'));
    cleanups.push(async()=>store.close());
    const service = new CodexDeliveryService({store,bridge:f.bridge,adapter:{
      read:async id=>({session:{id,archived:false}}),readTurn:async()=>({status:'unknown'}),
    }});
    const result = await service.send('original',{requestId:'11111111-1111-4111-8111-111111111111',text:'answer'});
    expect(result).toMatchObject({status:'failed',queueId:null,turnId:null});
    expect(result.error).toContain('推理来源校验暂不可用');
    expect(f.received.some(message=>message.method==='thread/queue/add')).toBe(false);
  });

  it.each([false,true])('keeps task-owned chats readable without acquiring their writer (routed %s)',async routed=>{
    const f=await fixture(),id='isolated-main';
    if(routed)f.bridge.configureInferenceRouter(async(method,params,_options,send)=>send(params,method==='thread/resume'?'http://127.0.0.1:1234/v1':undefined));
    f.setHandler((request,socket)=>{
      if(request.method!=='thread/read')return false;
      const response={id:request.id,result:{thread:{id,originator:'mac_butler_orchestration'}}};
      socket.send(JSON.stringify(response));return true;
    });
    await expect(f.bridge.subscribeThread(id)).rejects.toMatchObject({delivery:'not-sent'});
    await expect(f.bridge.request('thread/resume',{threadId:id,excludeTurns:true})).rejects.toMatchObject({delivery:'not-sent',message:expect.stringContaining('多 Agent')});
    expect(f.received.some(r=>r.method==='thread/resume'||r.method==='cloustra/inference/request')).toBe(false);
    expect(await f.bridge.request('thread/read',{threadId:id,includeTurns:false})).toMatchObject({thread:{id}});
  });
  it('shares concurrent health probes so late failures cannot tear down a recovered connection', async () => {
    let probes = 0;
    const f = await fixture({ probe: async () => { probes++; await new Promise(r => setTimeout(r, 20)); return true; } });
    const statuses = await Promise.all(Array.from({length: 12}, () => f.bridge.status()));
    expect(statuses.every(s => s.canSend)).toBe(true);
    expect(probes).toBe(1);
    expect(f.received.filter(m => m.method === 'server/diagnostics')).toHaveLength(1);
  });

  it('accepts a new verified desktop-owned relay after restart and renews thread subscriptions', async () => {
    const f = await fixture();
    await f.bridge.subscribeThread('original');
    const next = { ...f.config, version: 2, desktop: {...desktopProcess, pid: 42002},
      relay: {pid: 42003, startTime: desktopProcess.startTime, executable: process.execPath} };
    await writeFile(join(f.dataDir, 'codex-bridge.json'), JSON.stringify(next), {mode: 0o600});
    expect(await f.bridge.status()).toMatchObject({canSend: true});
    await f.bridge.subscribeThread('original');
    expect(f.received.filter(m => m.method === 'initialize')).toHaveLength(2);
    expect(f.received.filter(m => m.method === 'thread/resume')).toHaveLength(2);
    expect(f.received.some(m => m.method === 'thread/queue/add')).toBe(false);
  });
  it('exposes the narrow native settings and usage methods without exposing login or global configuration writes',async()=>{
    const f=await fixture();
    const operations:[string,unknown][]=[['thread/name/set',{threadId:'original',name:'renamed'}],['thread/delete',{threadId:'original'}],['thread/fork',{threadId:'original',ephemeral:false,excludeTurns:true}],['model/list',{includeHidden:false}],['permissionProfile/list',{cwd:'/project',limit:100}],['thread/settings/update',{threadId:'original',model:'native-model',effort:'high'}],['account/read',{refreshToken:false}],['account/rateLimits/read',{excludeResetCreditDetails:false}],['account/rateLimitResetCredit/consume',{creditId:'fixture-card',idempotencyKey:'fixture-attempt'}]];
    for(const [method,params] of operations){await f.bridge.request(method,params);expect(f.received.find(message=>message.method===method)?.params).toEqual(params);}
    for(const method of ['account/logout','account/login/start','config/value/write'])await expect(f.bridge.request(method,{})).rejects.toMatchObject({delivery:'not-sent'});
  });
  it('reads only the native desktop mode and never exposes the full config',async()=>{
    const f=await fixture();
    f.setHandler((message,socket)=>{
      if(message.method!=='config/read')return false;
      socket.send(JSON.stringify({id:message.id,result:{config:{desktop:{conversationDetailMode:'STEPS_COMMANDS'},secret:'fixture-secret'}}}));return true;
    });
    expect(await f.bridge.nativeDesktopMode()).toBe('codex');
    expect(f.received.find(x=>x.method==='config/read')?.params).toEqual({includeLayers:false});
    await expect(f.bridge.request('config/read',{})).rejects.toMatchObject({delivery:'not-sent'});
    f.setHandler((message,socket)=>{if(message.method!=='config/read')return false;socket.send(JSON.stringify({id:message.id,result:{config:{desktop:{conversationDetailMode:'future'}}}}));return true;});
    expect(await f.bridge.nativeDesktopMode()).toBeNull();
  });
  it('checks active turns without image history so a large chat cannot break another chat sharing the connection', async () => {
    const f = await fixture();
    const store = new CodexDeliveryStore(join(f.dataDir, 'deliveries.sqlite'));
    cleanups.push(async () => store.close());
    const service = new CodexDeliveryService({ store, bridge: f.bridge,
      adapter: { read: async id => ({ session: { id, archived: false } }), readTurn: async () => ({ status: 'unknown' }) } });
    let hydratedPages = 0;
    f.setHandler((message, socket) => {
      const threadId = message.params?.threadId;
      if (message.method === 'thread/read') {
        socket.send(JSON.stringify({ id: message.id, result: { thread: { id: threadId, status: { type: 'active' }, canAcceptDirectInput: true } } }));
      } else if (message.method === 'thread/turns/list') {
        // Native summary pages retain user images. Real affected history was
        // 21.6 MB; even this smaller page exceeds the bridge's 8 MiB ceiling.
        const metadataOnly = message.params?.itemsView === 'notLoaded';
        if (!metadataOnly) hydratedPages++;
        socket.send(JSON.stringify({ id: message.id, result: { data: [{ id: `active-${threadId}`, status: 'inProgress',
          items: metadataOnly ? [] : [{ type: 'userMessage', content: [{ type: 'image', url: `data:image/png;base64,${'A'.repeat(9 * 1024 * 1024)}` }] }] }], nextCursor: null } }));
      } else if (message.method === 'thread/queue/list') {
        socket.send(JSON.stringify({ id: message.id, result: { data: [], nextCursor: null } }));
      } else return false;
      return true;
    });
    const results = await Promise.all([service.queue('large-image-chat'), service.queue('other-chat')]);
    expect(results).toMatchObject([{ activeTurnId: 'active-large-image-chat', canSteer: true, items: [] },
      { activeTurnId: 'active-other-chat', canSteer: true, items: [] }]);
    expect(hydratedPages).toBe(0);
    expect(f.received.filter(message => message.method === 'server/diagnostics')).toHaveLength(1);
    expect(await f.bridge.status()).toMatchObject({ canSend: true });
    expect(f.received.filter(message => message.method === 'initialize')).toHaveLength(1);
  });

  it('binds a queue read group to one live socket and never grants it write access',async()=>{
    const f=await fixture();
    await expect(f.bridge.withVerifiedQueueReads(async read=>{
      await read('thread/read',{threadId:'example'});
      await expect(read('turn/steer' as never,{})).rejects.toMatchObject({delivery:'not-sent'});
      f.bridge.close();
      await expect(read('thread/queue/list',{threadId:'example'})).rejects.toMatchObject({delivery:'not-sent'});
    })).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.some(message=>message.method==='turn/steer'||message.method==='thread/queue/list')).toBe(false);
  });

  it('does not start or connect a runtime when activation metadata is absent', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'butler-rpc-absent-'));
    cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
    const bridge = new CodexRpcBridge({ dataDir });
    expect(await bridge.status()).toMatchObject({ state: 'restart-required', canSend: false });
    await expect(bridge.request('thread/queue/add', {})).rejects.toMatchObject({ delivery: 'not-sent' });
    bridge.close();
  });

  it('does not report installed automatic connection as connected',async()=>{
    const f=await fixture();await rm(join(f.dataDir,'codex-bridge.json'));
    await writeFile(join(f.dataDir,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay'}),{mode:0o600});
    expect(await f.bridge.status()).toMatchObject({state:'unavailable',canSend:false,reason:expect.stringContaining('当前仅能读取历史')});
    expect(f.received).toEqual([]);
  });

  it('rejects public endpoint metadata before making any protocol request', async () => {
    const f = await fixture();
    await writeFile(join(f.dataDir, 'codex-bridge.json'), JSON.stringify({ ...f.config, endpoint: 'ws://example.com:4320' }));
    expect(await f.bridge.status()).toMatchObject({ state: 'unavailable', canSend: false });
    expect(f.received).toEqual([]);
  });

  it.each([{ diagnosticPid: 9999 }, { serverHome: '/Users/other/.codex' }])('fails closed when protocol identity differs from managed metadata: %j', async (options) => {
    const f = await fixture(options);
    expect(await f.bridge.status()).toMatchObject({ canSend: false });
    await expect(f.bridge.request('thread/queue/add', { threadId: 'day' })).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.received.some((message) => message.method === 'thread/queue/add')).toBe(false);
  });

  it('requires a live desktop connection on every request, preserves exact parameters, and omits browser Origin', async () => {
    const f = await fixture();
    expect(await f.bridge.status()).toMatchObject({ state: 'ready', canSend: true });
    const params = { threadId: 'day-exact-id', includeTurns: false };
    expect(await f.bridge.request('thread/read', params)).toMatchObject({ thread: { id: 'day-exact-id' } });
    expect(f.received.find((message) => message.method === 'thread/read')?.params).toEqual(params);
    expect(f.origin).toBeUndefined();
    await f.setVerified(false);
    await expect(f.bridge.request('thread/queue/add', { threadId: 'other' })).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.received.some((message) => message.method === 'thread/queue/add')).toBe(false);
  });

  it('forwards a native queued edit once and retains uncertainty when its acknowledgement is lost',async()=>{
    const f=await fixture();await f.bridge.status();
    const params={threadId:'day',queuedSubmissionId:'queue-1',input:[{type:'text',text:'revised',text_elements:[]}]};
    f.setHandler((message,socket)=>{if(message.method!=='thread/queue/update')return false;socket.terminate();return true;});
    await expect(f.bridge.request('thread/queue/update',params)).rejects.toMatchObject({delivery:'unknown'});
    expect(f.received.filter(message=>message.method==='thread/queue/update').map(message=>message.params)).toEqual([params]);
  });

  it('forwards notifications but leaves shared server requests unanswered for the desktop', async () => {
    const f = await fixture();
    await f.bridge.status();
    f.peer.send(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'day', turnId: 'turn-1', itemId: 'a', delta: '你好' } }));
    f.peer.send(JSON.stringify({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: 'day', turnId: 'turn-1' } }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(f.notifications.some((event) => event.method === 'item/agentMessage/delta')).toBe(true);
    expect(f.received.find((message) => message.id === 'approval-1')).toBeUndefined();
    expect(f.notifications).toContainEqual({ method: 'butler/serverRequestPending', params: { method: 'item/commandExecution/requestApproval', threadId: 'day', turnId: 'turn-1' } });
  });

  it('marks a sent request uncertain when its acknowledgement is lost, without retrying', async () => {
    const f = await fixture();
    await f.bridge.status();
    f.setHandler((message, socket) => { if (message.method !== 'thread/queue/add') return false; socket.terminate(); return true; });
    const pending = f.bridge.request('thread/queue/add', { threadId: 'day', clientUserMessageId: 'one-id' });
    await expect(pending).rejects.toBeInstanceOf(SentRequestError);
    await expect(pending).rejects.toMatchObject({ delivery: 'unknown' });
    expect(f.received.filter((message) => message.method === 'thread/queue/add')).toHaveLength(1);
  });

  it('retains full scoped prompts and sends only the explicit response, resolved by the server', async () => {
    const f = await fixture();
    await f.bridge.subscribeThread('day');
    await f.bridge.subscribeThread('day');
    expect(f.received.filter((message) => message.method === 'thread/resume')).toHaveLength(1);
    const params = { threadId: 'day', turnId: 'turn-1', questions: [{ id: 'q', question: 'Choose', options: [{ label: 'A', description: 'first' }] }], isBlocking: true };
    f.peer.send(JSON.stringify({ id: 42, method: 'item/tool/requestUserInput', params }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [prompt] = f.bridge.pendingServerRequests('day');
    expect(prompt.params).toEqual(params);
    expect(prompt.id).not.toBe('42');
    expect(f.bridge.pendingServerRequests('other')).toEqual([]);
    await expect(f.bridge.respondToServerRequest('other', prompt.id, {})).rejects.toMatchObject({ delivery: 'not-sent' });
    f.setHandler(message => message.id === 42);
    const result = { answers: { q: { answers: ['A'] } } };
    const start = performance.now();
    expect(await f.bridge.respondToServerRequest('day', prompt.id, result)).toBe('pending');
    expect(performance.now() - start).toBeLessThan(500);
    await vi.waitFor(() => expect(f.received.filter(message => message.id === 42)).toEqual([{ id: 42, result }]));
    expect(f.bridge.pendingServerRequests('day')[0]?.responding).toBe(true);
    f.peer.send(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 'day', requestId: 42 } }));
    await vi.waitFor(() => expect(f.bridge.pendingServerRequests('day')).toEqual([]));
    await expect(f.bridge.respondToServerRequest('day', prompt.id, result)).rejects.toMatchObject({ delivery: 'not-sent' });
  });

  it('keeps a sent choice locked until resolution and does not treat turn completion as a choice', async () => {
    const f = await fixture();
    await f.bridge.status();
    f.peer.send(JSON.stringify({ id: 'prompt', method: 'item/commandExecution/requestApproval', params: { threadId: 'day', turnId: 'turn-1' } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const [prompt] = f.bridge.pendingServerRequests('day');
    const sent = f.bridge.respondToServerRequest('day', prompt.id, { decision: 'decline' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    f.peer.send(JSON.stringify({ method: 'turn/completed', params: { threadId: 'day', turn: { id: 'turn-1' } } }));
    expect(await sent).toBe('pending');
    expect(f.bridge.pendingServerRequests('day')).toMatchObject([{ id: prompt.id, responding: true }]);
    await expect(f.bridge.respondToServerRequest('day', prompt.id, { decision: 'accept' })).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.received.filter((message) => message.id === 'prompt')).toHaveLength(1);
  });

  it('invalidates old prompt handles on reconnect and resubscribes to the exact thread', async () => {
    const f = await fixture();
    await f.bridge.subscribeThread('day');
    const params = { threadId: 'day', turnId: 'turn-1' };
    f.peer.send(JSON.stringify({ id: 'approval', method: 'item/fileChange/requestApproval', params }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const old = f.bridge.pendingServerRequests('day')[0].id;
    f.peer.terminate();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.bridge.pendingServerRequests('day')).toEqual([]);
    await f.bridge.subscribeThread('day');
    expect(f.received.filter((message) => message.method === 'thread/resume')).toHaveLength(2);
    f.peer.send(JSON.stringify({ id: 'approval', method: 'item/fileChange/requestApproval', params }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.bridge.pendingServerRequests('day')[0].id).not.toBe(old);
    await expect(f.bridge.respondToServerRequest('day', old, {})).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.received.some((message) => message.id === 'approval')).toBe(false);
  });
});

it('retains legacy conversation-scoped approvals and guards stale automatic dispatch',async()=>{
  const f=await fixture();await f.bridge.status();
  f.peer.send(JSON.stringify({id:'legacy',method:'execCommandApproval',params:{conversationId:'day',callId:'call',command:['pwd']}}));
  await new Promise(resolve=>setTimeout(resolve,20));const [request]=f.bridge.pendingServerRequests('day');
  expect(request).toMatchObject({method:'execCommandApproval',params:{conversationId:'day',threadId:'day'}});
  expect(f.bridge.pendingServerRequests('other')).toEqual([]);
  await expect(f.bridge.respondToServerRequest('day',request.id,{decision:'approved'},()=>false)).rejects.toMatchObject({delivery:'not-sent'});
  expect(f.received.some(m=>m.id==='legacy')).toBe(false);
});

describe('OS runtime evidence', () => {
  it('verifies direct desktop ownership with a child sidecar and rejects a relay ancestor', () => {
    const relay = {pid: 41003, startTime: desktopProcess.startTime, executable: process.execPath};
    const config: CodexBridgeConfig = {version: 3, endpoint: 'ws://127.0.0.1:4320', codexHome: home,
      server: serverProcess, desktop: desktopProcess, relay};
    const evidence = {server: serverProcess, desktop: desktopProcess, relay,
      serverParentPid: desktopProcess.pid, relayParentPid: serverProcess.pid,
      serverSockets: 'n127.0.0.1:4320\nTST=LISTEN\nn127.0.0.1:4320->127.0.0.1:54321\nTST=ESTABLISHED\n',
      desktopSockets: '', relaySockets: 'n127.0.0.1:54321->127.0.0.1:4320\nTST=ESTABLISHED\n'};
    expect(verifyRuntimeEvidence(config,evidence)).toBe(true);
    expect(verifyRuntimeEvidence(config,{...evidence,serverParentPid:relay.pid,relayParentPid:desktopProcess.pid})).toBe(false);
    expect(verifyRuntimeEvidence(config,{...evidence,serverParentPid:1})).toBe(false);
    expect(verifyRuntimeEvidence(config,{...evidence,relayParentPid:1})).toBe(false);
    expect(verifyRuntimeEvidence(config,{...evidence,relay:{...relay,startTime:'reused PID'}})).toBe(false);
    expect(verifyRuntimeEvidence(config,{...evidence,relaySockets:''})).toBe(false);
  });
  it('verifies the new native desktop → relay → server chain and rejects orphaned/reused processes', () => {
    const relay = {pid: 41003, startTime: desktopProcess.startTime, executable: process.execPath};
    const config: CodexBridgeConfig = {version: 2, endpoint: 'ws://127.0.0.1:4320', codexHome: home,
      server: serverProcess, desktop: desktopProcess, relay};
    const evidence = {server: serverProcess, desktop: desktopProcess, relay,
      serverParentPid: relay.pid, relayParentPid: desktopProcess.pid,
      serverSockets: 'n127.0.0.1:4320\nTST=LISTEN\nn127.0.0.1:4320->127.0.0.1:54321\nTST=ESTABLISHED\n',
      desktopSockets: '', relaySockets: 'n127.0.0.1:54321->127.0.0.1:4320\nTST=ESTABLISHED\n'};
    expect(verifyRuntimeEvidence(config, evidence)).toBe(true);
    expect(verifyRuntimeEvidence(config, {...evidence, relayParentPid: 1})).toBe(false);
    expect(verifyRuntimeEvidence(config, {...evidence, serverParentPid: 1})).toBe(false);
    expect(verifyRuntimeEvidence(config, {...evidence, relay: {...relay, startTime: 'reused PID'}})).toBe(false);
    expect(verifyRuntimeEvidence(config, {...evidence, relaySockets: ''})).toBe(false);
  });
  it('requires a matched desktop/server TCP tuple and exact process start identities', () => {
    const config: CodexBridgeConfig = { version: 1, endpoint: 'ws://127.0.0.1:4320', codexHome: home, server: serverProcess, desktop: desktopProcess };
    const evidence = {
      server: serverProcess, desktop: desktopProcess,
      serverSockets: 'p41001\nn127.0.0.1:4320\nTST=LISTEN\nn127.0.0.1:4320->127.0.0.1:54321\nTST=ESTABLISHED\n',
      desktopSockets: 'p41002\nn127.0.0.1:54321->127.0.0.1:4320\nTST=ESTABLISHED\n',
    };
    expect(verifyRuntimeEvidence(config, evidence)).toBe(true);
    expect(verifyRuntimeEvidence(config, { ...evidence, desktop: { ...desktopProcess, startTime: 'reused PID' } })).toBe(false);
    expect(verifyRuntimeEvidence(config, { ...evidence, serverSockets: evidence.serverSockets.replace('54321', '54322') })).toBe(false);
    expect(verifyRuntimeEvidence(config, { ...evidence, desktopSockets: '' })).toBe(false);
  });
});

it('exposes only validated native chat tools after native process identity verification',async()=>{
 const f=await fixture();
 await expect(f.bridge.nativeAppTool('context','send_message_to_thread',{threadId:'chat',prompt:'hello',model:'override'})).rejects.toThrow();
 await expect(f.bridge.request('mcpServer/tool/call',{server:'other',tool:'danger'})).rejects.toThrow();
 await f.bridge.nativeAppTool('context','send_message_to_thread',{threadId:'chat',prompt:'hello'});
 expect(f.received.find(m=>m.method==='mcpServer/tool/call')?.params).toEqual({threadId:'context',server:'codex_app',tool:'send_message_to_thread',arguments:{threadId:'chat',prompt:'hello'}});
 await f.setVerified(false);await expect(f.bridge.nativeAppTool('context','list_threads',{limit:50})).rejects.toThrow();
 expect(f.received.filter(m=>m.method==='mcpServer/tool/call')).toHaveLength(1);
});

it('discovers only native app capabilities through the verified, thread-scoped public catalog',async()=>{
 const f=await fixture();
 f.setHandler((message,socket)=>{
  if(message.method!=='mcpServerStatus/list')return false;
  expect(message.params).toEqual({threadId:'context',serverName:'codex_app',detail:'full',limit:50});
  const schema=(fields:Record<string,string>)=>({type:'object',properties:Object.fromEntries(Object.entries(fields).map(([key,type])=>[key,{type}]))});
  socket.send(JSON.stringify({id:message.id,result:{data:[{name:'codex_app',runtimeStatus:'connected',toolsError:null,tools:{list_threads:{inputSchema:schema({limit:'integer'})},read_thread:{inputSchema:schema({threadId:'string',cursor:'string',turnLimit:'integer',includeOutputs:'boolean',maxOutputCharsPerItem:'integer'})}}}],nextCursor:null}}));return true;
 });
 expect(await f.bridge.nativeAppCapabilities('context')).toMatchObject({canRead:true,canSend:false,canCreateWork:false});
 await expect(f.bridge.request('mcpServerStatus/list',{})).rejects.toMatchObject({delivery:'not-sent'});
 await f.setVerified(false);await expect(f.bridge.nativeAppCapabilities('context')).rejects.toThrow();
 expect(f.received.filter(m=>m.method==='mcpServerStatus/list')).toHaveLength(1);
 expect(f.received.some(m=>m.method==='mcpServer/tool/call')).toBe(false);
});

it('rejects an incomplete or cycling native catalog without claiming operations are available',async()=>{
 const f=await fixture();
 f.setHandler((message,socket)=>{
  if(message.method!=='mcpServerStatus/list')return false;
  socket.send(JSON.stringify({id:message.id,result:{data:[],nextCursor:'repeat'}}));return true;
 });
 await expect(f.bridge.nativeAppCapabilities('context')).rejects.toMatchObject({delivery:'not-sent'});
 expect(f.received.filter(m=>m.method==='mcpServerStatus/list')).toHaveLength(2);
});

it('accepts only the newly discovered installation and still checks its process identity',async()=>{
 const f=await fixture();
 const changed={...f.config,server:{...f.config.server,executable:'/Users/example/Applications/Codex.app/Contents/Resources/codex'},desktop:{...f.config.desktop,executable:'/Users/example/Applications/Codex.app/Contents/MacOS/Codex'}};
 await writeFile(join(f.dataDir,'codex-bridge.json'),JSON.stringify(changed),{mode:0o600});
 const bridge=new CodexRpcBridge({dataDir:f.dataDir,expectedCodexHome:home,probeRuntime:async()=>true,installation:()=>({executable:changed.server.executable,desktop:changed.desktop.executable})});
 cleanups.push(async()=>bridge.close());
 expect((await f.bridge.status()).canSend).toBe(false);
 expect((await bridge.status()).canSend).toBe(true);
 await writeFile(join(f.dataDir,'codex-bridge.json'),JSON.stringify({...changed,server:{...changed.server,executable:'/another/codex'}}),{mode:0o600});
 expect((await bridge.status()).canSend).toBe(false);
});

it('falls back from stale shared records to a verified live legacy connection during migration',async()=>{
 const f=await fixture(),shared=await mkdtemp(join(tmpdir(),'butler-shared-bridge-'));cleanups.push(()=>rm(shared,{recursive:true,force:true}));
 await writeFile(join(shared,'codex-bridge.json'),JSON.stringify({...f.config,server:{...serverProcess,pid:99999}}),{mode:0o600});
 const checked:number[]=[];
 const bridge=new CodexRpcBridge({dataDir:shared,fallbackDataDirs:[f.dataDir],expectedCodexHome:home,probeRuntime:async config=>{checked.push(config.server.pid);return config.server.pid===serverProcess.pid;},requestTimeoutMs:500});cleanups.push(async()=>bridge.close());
 expect(await bridge.status()).toMatchObject({state:'ready',canSend:true});expect(checked).toEqual([99999,serverProcess.pid]);
 expect(f.received.every(message=>['initialize','initialized','server/diagnostics'].includes(String(message.method)))).toBe(true);
});
it('never bypasses Codex home validation in a fallback directory',async()=>{
 const f=await fixture(),shared=await mkdtemp(join(tmpdir(),'butler-shared-bridge-'));cleanups.push(()=>rm(shared,{recursive:true,force:true}));
 await writeFile(join(f.dataDir,'codex-bridge.json'),JSON.stringify({...f.config,codexHome:'/another/user/.codex'}),{mode:0o600});
 let probes=0;const bridge=new CodexRpcBridge({dataDir:shared,fallbackDataDirs:[f.dataDir],expectedCodexHome:home,probeRuntime:async()=>{probes++;return true;}});cleanups.push(async()=>bridge.close());
 expect(await bridge.status()).toMatchObject({canSend:false,reasonCode:'connection-validation-failed'});expect(probes).toBe(0);expect(f.received).toEqual([]);
});
it('distinguishes an uninstalled bridge from an installed entry without a live relay',async()=>{
 const f=await fixture();await rm(join(f.dataDir,'codex-bridge.json'));
 expect(await f.bridge.status()).toMatchObject({canSend:false,reasonCode:'shared-connection-not-installed',action:'repair-codex-connection'});
 await writeFile(join(f.dataDir,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay'}),{mode:0o600});
 expect(await f.bridge.status()).toMatchObject({canSend:false,reasonCode:'relay-not-started',action:'quit-codex-and-relaunch-from-butler'});expect(f.received).toEqual([]);
});

it('verifies both native and Cloustra listeners for the coordinated v4 transport',()=>{
 const relay={pid:41003,startTime:'Fri Oct 9 20:00:02 2026',executable:'/private/runtime/node'};
 const config={version:4,endpoint:'ws://127.0.0.1:41100',nativeEndpoint:'ws://127.0.0.1:41101',codexHome:home,server:serverProcess,desktop:desktopProcess,relay} as any;
 const evidence={server:serverProcess,desktop:desktopProcess,relay,serverParentPid:desktopProcess.pid,relayParentPid:serverProcess.pid,
 serverSockets:'n127.0.0.1:41101\nTST=LISTEN\nn127.0.0.1:41101->127.0.0.1:41102\nTST=ESTABLISHED\n',desktopSockets:'',
 relaySockets:'n127.0.0.1:41100\nTST=LISTEN\nn127.0.0.1:41102->127.0.0.1:41101\nTST=ESTABLISHED\n'};
 expect(verifyRuntimeEvidence(config,evidence)).toBe(true);
 expect(verifyRuntimeEvidence(config,{...evidence,relaySockets:evidence.relaySockets.replace('n127.0.0.1:41100\nTST=LISTEN\n','')})).toBe(false);
 expect(verifyRuntimeEvidence(config,{...evidence,relayParentPid:99999})).toBe(false);
 const helper={pid:41004,startTime:desktopProcess.startTime,executable:'/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/158.0.8127.37/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)'};
 const viaHelper={...config,desktopHelper:helper};
 const chain={...evidence,desktopHelper:helper,helperParentPid:desktopProcess.pid,serverParentPid:helper.pid};
 expect(verifyRuntimeEvidence(viaHelper,chain)).toBe(true);
 expect(verifyRuntimeEvidence(viaHelper,{...chain,helperParentPid:1})).toBe(false);
 expect(verifyRuntimeEvidence(viaHelper,{...chain,desktopHelper:{...helper,startTime:'reused PID'}})).toBe(false);
 expect(verifyRuntimeEvidence(viaHelper,{...chain,serverParentPid:desktopProcess.pid})).toBe(false);
 expect(verifyRuntimeEvidence(viaHelper,{...chain,relaySockets:''})).toBe(false);
});

it('requires the installed helper identity before opening a helper-launched desktop connection',async()=>{
 const f=await fixture();
 const executable='/Applications/ChatGPT.app/Contents/Frameworks/Codex Framework.framework/Versions/158.0.8127.37/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)';
 const helper={pid:41004,startTime:desktopProcess.startTime,executable};
 const relay={pid:41003,startTime:desktopProcess.startTime,executable:'/private/runtime/node'};
 const config={...f.config,version:4,nativeEndpoint:'ws://127.0.0.1:31111',desktopHelper:helper,relay};
 const bridge=new CodexRpcBridge({dataDir:f.dataDir,expectedCodexHome:home,installation:()=>({executable:serverProcess.executable,desktop:desktopProcess.executable,desktopHelper:executable}),probeRuntime:async()=>true});
 cleanups.push(async()=>bridge.close());
 const path=join(f.dataDir,'codex-bridge.json');
 await writeFile(path,JSON.stringify({...config,desktopHelper:{...helper,executable:'/tmp/Codex (Aperitif)'}}));
 expect((await bridge.status()).canSend).toBe(false);
 expect(f.received).toHaveLength(0);
 await writeFile(path,JSON.stringify(config));
 expect((await bridge.status()).canSend).toBe(true);
});

it('renews a native thread on the same bridge after Codex unloads it',async()=>{
 const f=await fixture();
 await f.bridge.subscribeThread('original');
 f.peer.send(JSON.stringify({method:'thread/closed',params:{threadId:'original'}}));
 await vi.waitFor(()=>expect(f.notifications.some(e=>e.method==='thread/closed')).toBe(true));
 await f.bridge.subscribeThread('original');
 expect(f.received.filter(m=>m.method==='thread/resume')).toHaveLength(2);
});

bridgeContract(fixture);

it('only accepts the empty resume-interrupted-task form of turn/start on the desktop bridge',async()=>{
 const f=await fixture();
 const control={threadId:'original',input:[],turnTrigger:'resume_interrupted_task'};
 for(const params of [{threadId:'original',input:[]},{...control,input:[{type:'text',text:'Continue'}]},
  {...control,turnTrigger:'other'},{...control,model:'other'},{...control,additionalContext:{}}]){
  await expect(f.bridge.request('turn/start',params)).rejects.toMatchObject({delivery:'not-sent'});
 }
 await f.bridge.request('turn/start',control);
 expect(f.received.filter(m=>m.method==='turn/start').map(m=>m.params)).toEqual([control]);
});
