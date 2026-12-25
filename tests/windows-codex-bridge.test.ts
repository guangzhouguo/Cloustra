import {bridgeContract} from './codex-bridge-contract.js';
import {afterEach, expect, it, vi} from 'vitest';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import WebSocket, {WebSocketServer} from 'ws';
import {powershell} from '../src/shared/private-files.mjs';
import {WindowsCodexRpcBridge} from '../src/server/windows-codex-bridge.js';

const execute = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {...actual, spawn:vi.fn(actual.spawn), execFile:Object.assign(() => {}, {
    [Symbol.for('nodejs.util.promisify.custom')]:execute,
  })};
});
const cleanups:(() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.clearAllMocks();
});

// Protocol fixture: Windows ACL metadata and CLI discovery are synthetic. The
// WebSocket actually traverses a spawned byte proxy. Real DACL/AF_UNIX coverage
// remains in windows-runtime.test.ts and requires a Windows host.
async function fixture(options:{serverOs?:string; login?:boolean; serverHome?:string} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'windows-codex-rpc-')));
  cleanups.push(() => rm(root, {recursive:true, force:true}));
  const socketPath = join(root, 'control.sock');
  await writeFile(socketPath, 'private-socket-identity');
  execute.mockImplementation(async (command, _args, config) => ({
    stdout:command === powershell ? await readFile(config.env.BUTLER_ACL_TARGET, 'utf8') : 'Codex proxy --sock <SOCKET_PATH>',
    stderr:'',
  }));
  const peers = new Set<WebSocket>();
  const received:Record<string, any>[] = [];
  let peer:WebSocket | undefined;
  let handler:((message:Record<string, any>, socket:WebSocket) => boolean) | undefined;
  const server = createServer(), wss = new WebSocketServer({server});
  wss.on('connection', socket => {
    peer = socket; peers.add(socket); socket.on('close', () => peers.delete(socket));
    socket.on('message', data => {
      const message = JSON.parse(data.toString()); received.push(message);
      if (handler?.(message, socket) || !message.method || message.id === undefined) return;
      const result = message.method === 'initialize'
        ? {codexHome:options.serverHome ?? root, platformOs:options.serverOs ?? 'windows'}
        : message.method === 'account/read'
          ? {requiresOpenaiAuth:true, account:options.login === false ? null : {type:'apiKey'}}
          : {thread:{id:message.params?.threadId}, data:[], nextCursor:null};
      socket.send(JSON.stringify({id:message.id, result}));
    });
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  cleanups.push(async () => {
    for (const peer of peers) peer.terminate();
    await new Promise<void>(resolve => wss.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const port = (server.address() as import('node:net').AddressInfo).port;
  const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  vi.mocked(spawn).mockImplementation((_command, _args, options) => actual.spawn(process.execPath, ['-e',
    `const net=require('node:net');const socket=net.connect(${port},'127.0.0.1');process.stdin.pipe(socket);socket.pipe(process.stdout);socket.on('error',()=>process.exit(1));socket.on('close',()=>process.exit());`,
  ], options));
  const notifications:{method:string; params?:unknown}[] = [];
  const bridge = new WindowsCodexRpcBridge({expectedCodexHome:root, executable:process.execPath, socketPath,
    requestTimeoutMs:1000, onNotification:event => notifications.push(event)});
  cleanups.push(async () => bridge.close());
  return {root, socketPath, bridge, received, notifications, get peer() {return peer!;},
    setHandler(value:typeof handler) {handler = value;}};
}
const pause = () => new Promise(resolve => setTimeout(resolve, 40));

it('groups queue reads on one verified Windows connection and closes the scope when the socket changes', async () => {
  const f=await fixture();
  await expect(f.bridge.withVerifiedQueueReads(async read=>{
    await read('thread/read',{threadId:'example'});
    await read('thread/turns/list',{threadId:'example'});
    await expect(read('turn/steer' as never,{})).rejects.toMatchObject({delivery:'not-sent'});
    f.bridge.close();
    await expect(read('thread/queue/list',{threadId:'example'})).rejects.toMatchObject({delivery:'not-sent'});
  })).rejects.toMatchObject({delivery:'not-sent'});
  const methods=f.received.map(message=>message.method);
  expect(methods).not.toContain('account/read');
  expect(methods).not.toContain('turn/steer');
  expect(methods).not.toContain('thread/queue/list');
});

it('guards Windows realtime startup while allowing the owning voice call to stop', async () => {
  const f = await fixture(), guard = vi.fn(async () => {});
  f.bridge.configureInferenceGuard(guard);
  const params = {threadId:'original-thread', realtimeSessionId:'voice-fixture', transport:{type:'webrtc',sdp:'v=0'}};
  await f.bridge.request('thread/realtime/start', params);
  expect(f.received.find(item => item.method === 'thread/realtime/start')?.params).toEqual(params);
  expect(guard).toHaveBeenCalledTimes(1);
  guard.mockRejectedValue(new Error('inference unavailable'));
  await expect(f.bridge.request('thread/realtime/start', params)).rejects.toThrow('inference unavailable');
  await f.bridge.request('thread/realtime/stop', {threadId:params.threadId});
  expect(f.received.filter(item => item.method === 'thread/realtime/start')).toHaveLength(1);
  expect(f.received.filter(item => item.method === 'thread/realtime/stop')).toHaveLength(1);
  expect(guard).toHaveBeenCalledTimes(2);
});

it('connects Windows through the existing native proxy and preserves original thread parameters', async () => {
  const f = await fixture();
  expect((await f.bridge.status()).canSend).toBe(true);
  const params = {threadId:'original-thread', includeTurns:false};
  await f.bridge.request('thread/read', params);
  expect(f.received.find(item => item.method === 'thread/read')?.params).toEqual(params);
  expect(spawn).toHaveBeenCalledWith(process.execPath, ['app-server','proxy','--sock',f.socketPath], expect.objectContaining({windowsHide:true}));
  expect(f.received.filter(item => item.method === 'initialize')).toHaveLength(1);
  expect(f.received.some(item => item.method === 'account/read')).toBe(false);
  await expect(f.bridge.request('turn/start', params)).rejects.toMatchObject({delivery:'not-sent'});
});

it.each(['directory','socket'])('refuses invalid Windows %s access before spawning the proxy', async kind => {
  const f = await fixture();
  execute.mockImplementation(async (command, _args, config) => {
    if (command !== powershell) return {stdout:'Codex proxy --sock <SOCKET_PATH>'};
    if (config.env[kind === 'directory' ? 'BUTLER_ACL_PARENT' : 'BUTLER_ACL_TARGET'] === (kind === 'directory' ? f.root : f.socketPath)) throw Error('ACL denied');
    return {stdout:'private'};
  });
  expect((await f.bridge.status()).canSend).toBe(false);
  expect(spawn).not.toHaveBeenCalled(); expect(f.received).toEqual([]);
});

it('refuses a socket identity changed during initialization before reading the account', async () => {
  const f = await fixture();
  f.setHandler((message, socket) => {
    if (message.method !== 'initialize') return false;
    void writeFile(f.socketPath, 'replaced-identity').then(() => socket.send(JSON.stringify({id:message.id,
      result:{codexHome:f.root, platformOs:'windows'}})));
    return true;
  });
  expect((await f.bridge.status()).canSend).toBe(false);
  expect(f.received.map(item => item.method)).toEqual(['initialize']);
});

it('connects without a login probe and only reads the account on request', async () => {
  const f = await fixture({login:false});
  await f.bridge.request('thread/read', {threadId:'day'});
  expect(f.received.some(item => item.method === 'account/read')).toBe(false);
  await expect(f.bridge.request('account/read', {refreshToken:false})).resolves.toMatchObject({account:null});
  expect(f.received.filter(item => item.method === 'account/read')).toHaveLength(1);
});

it.each([{serverOs:'linux'}, {serverHome:'/another/codex-home'}])('refuses an incompatible Windows daemon: %j', async options => {
  const f = await fixture(options);
  await expect(f.bridge.request('thread/queue/add', {threadId:'original'})).rejects.toMatchObject({delivery:'not-sent'});
  expect(f.received.some(item => item.method === 'thread/queue/add')).toBe(false);
});

it('keeps scoped approvals pending until the exact original thread explicitly answers', async () => {
  const f = await fixture(); await f.bridge.subscribeThread('day'); await f.bridge.subscribeThread('day');
  expect(f.received.filter(item => item.method === 'thread/resume')).toHaveLength(1);
  f.peer.send(JSON.stringify({id:91, method:'item/commandExecution/requestApproval', params:{threadId:'day', command:'whoami'}}));
  await pause();
  const [prompt] = f.bridge.pendingServerRequests('day');
  expect(f.received.some(item => item.id === 91)).toBe(false);
  await expect(f.bridge.respondToServerRequest('other', prompt.id, {decision:'accept'})).rejects.toMatchObject({delivery:'not-sent'});
  f.setHandler((message, socket) => {
    if (message.id !== 91) return false;
    socket.send(JSON.stringify({method:'serverRequest/resolved', params:{threadId:'day', requestId:91}})); return true;
  });
  expect(await f.bridge.respondToServerRequest('day', prompt.id, {decision:'decline'})).toBe('pending');
  await vi.waitFor(() => expect(f.bridge.pendingServerRequests('day')).toEqual([]));
  expect(f.received.filter(item => item.id === 91)).toEqual([{id:91, result:{decision:'decline'}}]);
});

it('never retries a mutation whose acknowledgement was lost', async () => {
  const f = await fixture(); await f.bridge.status();
  f.setHandler((message, socket) => {if (message.method !== 'thread/queue/add') return false; socket.terminate(); return true;});
  await expect(f.bridge.request('thread/queue/add', {threadId:'day', clientUserMessageId:'once'})).rejects.toMatchObject({delivery:'unknown'});
  expect(f.received.filter(item => item.method === 'thread/queue/add')).toHaveLength(1);
});

it('closes only its proxy and never launches a new daemon or server', async () => {
  const f = await fixture(); await f.bridge.status();
  f.bridge.close(); await pause();
  expect((await f.bridge.status()).canSend).toBe(false);
  expect(vi.mocked(spawn).mock.calls.map(call => call[1])).toEqual([['app-server','proxy','--sock',f.socketPath]]);
  expect(await readFile(f.socketPath, 'utf8')).toBe('private-socket-identity');
});

bridgeContract(fixture);
