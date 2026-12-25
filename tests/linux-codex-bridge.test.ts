import {CodexSharing} from '../src/server/codex-sharing.js';
import {bridgeContract} from './codex-bridge-contract.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rename, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { MacCodexDaemonBridge } from '../src/server/mac-codex-daemon-bridge.js';
import { LinuxCodexRpcBridge } from '../src/server/linux-codex-bridge.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(options: { mac?: boolean; login?: boolean; serverHome?: string; proxySupported?: boolean; serverOs?: string; accountError?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'butler-linux-rpc-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const socketPath = join(root, 'control.sock');
  const executable = join(root, 'codex');
  const commandsPath = join(root, 'commands.jsonl');
  await writeFile(executable, `#!${process.execPath}\nimport fs from 'node:fs';\nconst args = process.argv.slice(2);\nfs.appendFileSync(${JSON.stringify(commandsPath)},JSON.stringify(args)+'\\n');\nif(args.join(' ')==='app-server proxy --help') { console.log(${JSON.stringify(options.proxySupported === false ? 'Unknown command' : 'Proxy stdio bytes to the running app-server control socket\n--sock <SOCKET_PATH>')}); process.exit(0); }\nprocess.exit(44);\n`, { mode: 0o700 });
  const peers = new Set<WebSocket>();
  const received: Record<string, any>[] = [];
  let peer: WebSocket | undefined;
  let onRequest: ((message: Record<string, any>, socket: WebSocket) => boolean) | undefined;
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const paths:string[]=[];
  wss.on('connection', (socket,req) => {
    paths.push(req.url??'');
    peer = socket; peers.add(socket); socket.on('close', () => peers.delete(socket));
    socket.on('message', (data) => {
        const text = data.toString();
        const message = JSON.parse(text); received.push(message);
        if (onRequest?.(message, socket) || !message.method || message.id === undefined) return;
        if (message.method === 'account/read' && options.accountError) {
          socket.send(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Method unavailable' } })); return;
        }
        const result = message.method === 'initialize'
          ? { userAgent: 'codex/fixture', codexHome: options.serverHome ?? root, platformFamily: 'unix', platformOs: options.serverOs ?? (options.mac?'macos':'linux') }
          : message.method === 'account/read' ? { requiresOpenaiAuth: true, account: options.login === false ? null : { type: 'apiKey' } }
            : message.method === 'server/diagnostics' ? { process: { id: 42101 }, gauges: [] }
              : { thread: { id: message.params?.threadId }, data: [], nextCursor: null };
        socket.send(JSON.stringify({ id: message.id, result }));
    });
  });
  server.listen(socketPath); await once(server, 'listening'); await chmod(socketPath, 0o600);
  cleanups.push(async () => { for (const socket of peers) socket.terminate(); await new Promise<void>(resolve => wss.close(() => resolve())); await new Promise<void>(resolve => server.close(() => resolve())); });
  const notifications: { method: string; params?: unknown }[] = [];
  const Bridge=options.mac?MacCodexDaemonBridge:LinuxCodexRpcBridge;
  const bridge = new Bridge({ expectedCodexHome: root, ...(options.mac?{installation:()=>({executable,desktop:null})}:{executable}), socketPath, requestTimeoutMs: 500, onNotification: event => notifications.push(event) });
  cleanups.push(async () => bridge.close());
  return { root, executable, socketPath, bridge, paths, received, notifications, get peer() { return peer!; }, setHandler(handler: typeof onRequest) { onRequest = handler; }, commands: async () => (await readFile(commandsPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line)) };
}
const pause = () => new Promise(resolve => setTimeout(resolve, 25));

describe.each([true, false])('direct daemon without account preflight (mac=%s)', mac => {
  it('opens, reads, subscribes, writes and reconnects without any account request', async () => {
    const f = await fixture({mac, accountError:true});
    expect(await f.bridge.status()).toMatchObject({state:'ready', canSend:true});
    if (mac) await (f.bridge as MacCodexDaemonBridge).desktopLaunchArguments();
    await Promise.all([f.bridge.request('model/list', {}), f.bridge.request('permissionProfile/list', {})]);
    await f.bridge.subscribeThread('open');
    await f.bridge.withVerifiedQueueReads(read => read('thread/read', {threadId:'open'}));
    await f.bridge.request('thread/settings/update', {threadId:'open',effort:'high'});
    await f.bridge.request('thread/queue/add', {threadId:'open',input:[]});
    f.peer.terminate();
    await vi.waitFor(() => expect(f.notifications.some(e => e.method === 'butler/connectionClosed')).toBe(true));
    await f.bridge.request('thread/list', {});
    expect(f.received.filter(m => m.method === 'initialize')).toHaveLength(2);
    expect(f.received.filter(m => m.method === 'thread/queue/add')).toHaveLength(1);
    expect(f.received.some(m => m.method?.startsWith('account/'))).toBe(false);
    await chmod(f.socketPath, 0o666);
    await expect(f.bridge.request('model/list', {})).rejects.toMatchObject({delivery:'not-sent'});
  });

  it('forwards account changes and explicit reads without treating logout as a transport failure', async () => {
    const f = await fixture({mac, login:false});
    expect((await f.bridge.status()).canSend).toBe(true);
    f.peer.send(JSON.stringify({method:'account/updated', params:{authMode:null}}));
    await vi.waitFor(() => expect(f.notifications.some(e => e.method === 'account/updated')).toBe(true));
    await f.bridge.request('thread/read', {threadId:'open'});
    await expect(f.bridge.request('account/read', {refreshToken:false})).resolves.toMatchObject({
      requiresOpenaiAuth:true, account:null,
    });
    await f.bridge.request('thread/list', {});
    expect(f.received.filter(m => m.method === 'account/read').map(m => m.params)).toEqual([{refreshToken:false}]);
    expect(f.received.filter(m => m.method === 'initialize')).toHaveLength(1);
    expect(f.notifications.some(e => e.method === 'butler/connectionClosed')).toBe(false);
  });

  it('keeps history available if an explicit account query fails', async () => {
    const f = await fixture({mac, accountError:true});
    await expect(f.bridge.request('account/read', {refreshToken:false})).rejects.toThrow('Method unavailable');
    await expect(f.bridge.request('thread/read', {threadId:'day'})).resolves.toMatchObject({thread:{id:'day'}});
    expect(f.received.filter(m => m.method === 'initialize')).toHaveLength(1);
    expect(f.received.filter(m => m.method === 'account/read')).toHaveLength(1);
  });

  it('surfaces a native authentication refusal once and keeps the original transport', async () => {
    const f = await fixture({mac, login:false});
    f.setHandler((m, socket) => {
      if (m.method !== 'thread/queue/add') return false;
      socket.send(JSON.stringify({id:m.id,error:{code:-32000,message:'Native login required'}}));
      return true;
    });
    await expect(f.bridge.request('thread/queue/add', {threadId:'open',input:[]})).rejects.toThrow('Native login required');
    await f.bridge.request('thread/read', {threadId:'open'});
    expect(f.received.filter(m => m.method === 'thread/queue/add')).toHaveLength(1);
    expect(f.received.filter(m => m.method === 'initialize')).toHaveLength(1);
    expect(f.received.some(m => m.method === 'account/read')).toBe(false);
  });
});

describe('Linux existing shared daemon bridge', () => {
  it('reconnects the shared transport after an interrupted send without replaying the message',async()=>{
    const f=await fixture(),recovered=vi.fn();
    const control=new CodexSharing({status:()=>f.bridge.status(),ensure:()=>f.bridge.startMissingDaemon(),blocked:()=>false,recovered});
    const unsubscribe=f.bridge.onEvent(e=>{if(e.method==='butler/connectionClosed')control.lost();});
    cleanups.push(async()=>{control.close();unsubscribe();});
    await control.connect();
    f.setHandler((message,socket)=>{if(message.method!=='thread/queue/add')return false;socket.terminate();return true;});
    await expect(f.bridge.request('thread/queue/add',{threadId:'day',input:[]})).rejects.toMatchObject({delivery:'unknown'});
    await vi.waitFor(()=>expect(recovered).toHaveBeenCalledOnce(),{timeout:4000});
    expect(f.received.filter(m=>m.method==='initialize')).toHaveLength(2);
    expect(f.received.filter(m=>m.method==='thread/queue/add')).toHaveLength(1);
  });
  it('starts only a missing default user service and leaves a custom endpoint alone',async()=>{
    const f=await fixture();
    const normal=new LinuxCodexRpcBridge({expectedCodexHome:f.root,executable:f.executable,socketPath:join(f.root,'app-server-control/app-server-control.sock')});
    try {
      await f.bridge.startMissingDaemon();
      await expect(normal.startMissingDaemon()).rejects.toThrow();
      const commands=JSON.parse('['+(await readFile(join(f.root,'commands.jsonl'),'utf8')).trim().split('\n').join(',')+']');
      expect(commands).toEqual([['app-server','proxy','--help'],['app-server','daemon','start']]);
    } finally {normal.close();}
  });
  it('reports a conflicting desktop writer before queueing and can subscribe after release',async()=>{
    const f=await fixture();
    f.setHandler((m,ws)=>{
      if(m.method!=='thread/resume')return false;
      ws.send(JSON.stringify({id:m.id,error:{code:-32600,message:'thread original already has an active writer'}}));
      return true;
    });
    await expect(f.bridge.subscribeThread('original')).rejects.toMatchObject({
      delivery:'not-sent',message:expect.stringContaining('云舱 · 共享 Codex')
    });
    expect(f.received.some(m=>m.method==='thread/queue/add')).toBe(false);
    f.setHandler(undefined);
    await f.bridge.subscribeThread('original');
    expect(f.received.filter(m=>m.method==='thread/resume')).toHaveLength(2);
  });
  it('forwards scoped model and account controls through the existing daemon without enabling global writes',async()=>{
    const f=await fixture();
    const operations:[string,unknown][]=[['thread/name/set',{threadId:'original',name:'renamed'}],['thread/delete',{threadId:'original'}],['thread/fork',{threadId:'original',ephemeral:false,excludeTurns:true}],['model/list',{includeHidden:false}],['permissionProfile/list',{cwd:'/project',limit:100}],['thread/settings/update',{threadId:'original',effort:'high'}],['account/rateLimits/read',{excludeResetCreditDetails:false}],['account/rateLimitResetCredit/consume',{creditId:'fixture-card',idempotencyKey:'fixture-attempt'}]];
    for(const [method,params] of operations){await f.bridge.request(method,params);expect(f.received.find(message=>message.method===method)?.params).toEqual(params);}
    for(const method of ['account/logout','config/value/write'])await expect(f.bridge.request(method,{})).rejects.toMatchObject({delivery:'not-sent'});
  });
  it('keeps task-owned chats readable without acquiring their native writer for subscriptions or explicit resumes',async()=>{
    const f=await fixture(),id='isolated-main';
    f.setHandler((request,socket)=>{
      if(request.method!=='thread/read')return false;
      const response={id:request.id,result:{thread:{id,originator:'mac_butler_orchestration'}}};
      socket.send(JSON.stringify(response));return true;
    });
    await expect(f.bridge.subscribeThread(id)).rejects.toMatchObject({delivery:'not-sent'});
    await expect(f.bridge.request('thread/resume',{threadId:id,excludeTurns:true})).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.some(r=>r.method==='thread/resume')).toBe(false);
    expect(await f.bridge.request('thread/read',{threadId:id,includeTurns:false})).toMatchObject({thread:{id}});
  });
  it('uses only explicit originators from the live listing and cold-reads missing metadata',async()=>{
    const f=await fixture();
    f.setHandler((message,socket)=>{
      if(message.method==='thread/list'){
        socket.send(JSON.stringify({id:message.id,result:{data:[{id:'task',originator:'mac_butler_orchestration'},{id:'ordinary',originator:'codex_cli_rs'},{id:'partial'}]}}));return true;
      }
      if(message.method==='thread/read'){
        socket.send(JSON.stringify({id:message.id,result:{thread:{id:message.params.threadId,originator:'mac_butler_orchestration'}}}));return true;
      }
      return false;
    });
    await f.bridge.request('thread/list',{limit:3});
    await f.bridge.subscribeThread('ordinary');
    await expect(f.bridge.subscribeThread('task')).rejects.toMatchObject({delivery:'not-sent'});
    await expect(f.bridge.subscribeThread('partial')).rejects.toMatchObject({delivery:'not-sent'});
    expect(f.received.filter(m=>m.method==='thread/read').map(m=>m.params.threadId)).toEqual(['partial']);
    expect(f.received.filter(m=>m.method==='thread/resume').map(m=>m.params.threadId)).toEqual(['ordinary']);
  });
  it('attaches one WebSocket connection to an existing owner socket and preserves thread parameters', async () => {
    const f = await fixture();
    expect(await f.bridge.status()).toMatchObject({ state: 'ready', canSend: true });
    const params = { threadId: 'original-thread', includeTurns: false };
    expect(await f.bridge.request('thread/read', params)).toMatchObject({ thread: { id: 'original-thread' } });
    expect(f.received.find(message => message.method === 'thread/read')?.params).toEqual(params);
    expect(await f.commands()).toEqual([['app-server', 'proxy', '--help']]);
    expect(f.received.filter(message => message.method === 'initialize')).toHaveLength(1);
    expect(f.received.some(message => message.method === 'account/read')).toBe(false);
    await expect(f.bridge.request('turn/start', { threadId: 'different' })).rejects.toMatchObject({ delivery: 'not-sent' });
  });
  it('does not start a daemon or proxy when its socket is absent', async () => {
    const f = await fixture(); await rm(f.socketPath);
    expect(await f.bridge.status()).toMatchObject({ canSend: false });
    await expect(f.bridge.request('thread/queue/add', {})).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.received).toEqual([]);
    expect((await f.commands()).every(args => args.includes('--help'))).toBe(true);
  });
  it('reports missing Codex without trying to create sessions', async () => {
    const f = await fixture(); await rm(f.executable);
    expect(await f.bridge.status()).toMatchObject({ state: 'unavailable', canSend: false, reason: expect.stringContaining('Codex CLI') });
    expect(f.received).toEqual([]);
  });
  it('rejects CLI versions that lack a shared daemon proxy', async () => {
    const f = await fixture({ proxySupported: false });
    expect(await f.bridge.status()).toMatchObject({ canSend: false });
    expect(f.received).toEqual([]);
    expect(await f.commands()).toEqual([['app-server', 'proxy', '--help']]);
  });
  it.each(['socket', 'directory', 'symlink'])('rejects insecure %s before protocol traffic', async kind => {
    const f = await fixture();
    if (kind === 'socket') await chmod(f.socketPath, 0o666);
    if (kind === 'directory') await chmod(f.root, 0o777);
    if (kind === 'symlink') { const target = join(f.root, 'real.sock'); await rm(f.socketPath); await writeFile(target, ''); await symlink(target, f.socketPath); }
    expect(await f.bridge.status()).toMatchObject({ canSend: false }); expect(f.received).toEqual([]);
  });
  it.each(['secure', 'target socket', 'target directory'])('validates symlink target permissions: %s', async kind => {
    const f = await fixture();
    const dir = join(f.root, 'protected'); await mkdir(dir, { mode: 0o700 });
    const target = join(dir, 'daemon.sock');
    await rename(f.socketPath, target); await symlink(target, f.socketPath);
    if (kind === 'target socket') await chmod(target, 0o666);
    if (kind === 'target directory') await chmod(dir, 0o755);
    expect((await f.bridge.status()).canSend).toBe(kind === 'secure');
    if (kind !== 'secure') expect(f.received).toEqual([]);
  });
  it('rejects a rendezvous link changed during initialization before reading the account', async () => {
    const f = await fixture();
    const target = join(f.root, 'daemon.sock');
    await rename(f.socketPath, target); await symlink(target, f.socketPath);
    f.setHandler((message, socket) => {
      if (message.method !== 'initialize') return false;
      void (async () => {
        await rm(f.socketPath); await symlink(join(f.root, 'missing.sock'), f.socketPath);
        socket.send(JSON.stringify({ id: message.id, result: { codexHome: f.root, platformOs: 'linux' } }));
      })();
      return true;
    });
    expect((await f.bridge.status()).canSend).toBe(false);
    expect(f.received.map(message => message.method)).toEqual(['initialize']);
  });
  it.each(['invalid JSON', 'binary'])('disconnects on %s without retaining approval handles', async kind => {
    const f = await fixture(); await f.bridge.status();
    f.peer.send(kind === 'binary' ? Buffer.from('{}') : '{broken'); await pause();
    expect(f.notifications.some(event => event.method === 'butler/connectionClosed')).toBe(true);
    expect((await f.bridge.status()).canSend).toBe(true);
  });
  it.each([{ serverHome: '/other/user/.codex' }, { serverOs: 'macos' }])('refuses sending for incompatible daemon identity: %j', async options => {
    const f = await fixture(options);
    expect(await f.bridge.status()).toMatchObject({ canSend: false });
    await expect(f.bridge.request('thread/queue/add', { threadId: 'original' })).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.received.some(message => message.method === 'thread/queue/add')).toBe(false);
  });
  it('subscribes to the exact original thread and waits for explicit scoped approvals', async () => {
    const f = await fixture(); await f.bridge.subscribeThread('day'); await f.bridge.subscribeThread('day');
    expect(f.received.filter(message => message.method === 'thread/resume').map(message => message.params)).toEqual([{ threadId: 'day', excludeTurns: true }]);
    f.peer.send(JSON.stringify({ id: 91, method: 'item/commandExecution/requestApproval', params: { threadId: 'day', command: 'whoami' } }));
    await pause();
    const [prompt] = f.bridge.pendingServerRequests('day'); expect(prompt.method).toBe('item/commandExecution/requestApproval');
    expect(f.received.some(message => message.id === 91)).toBe(false);
    await expect(f.bridge.respondToServerRequest('other', prompt.id, { decision: 'accept' })).rejects.toMatchObject({ delivery: 'not-sent' });
    f.setHandler((message, socket) => { if (message.id !== 91) return false; socket.send(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId: 'day', requestId: 91 } })); return true; });
    expect(await f.bridge.respondToServerRequest('day', prompt.id, { decision: 'decline' })).toBe('pending');
    await vi.waitFor(() => expect(f.bridge.pendingServerRequests('day')).toEqual([]));
    expect(f.received.filter(message => message.id === 91)).toEqual([{ id: 91, result: { decision: 'decline' } }]);
    expect(f.received.some(m => m.method === 'account/read')).toBe(false);
  });
  it('keeps lost message acknowledgements uncertain and never retries a mutation', async () => {
    const f = await fixture(); await f.bridge.status();
    f.setHandler((message, socket) => { if (message.method !== 'thread/queue/add') return false; socket.terminate(); return true; });
    await expect(f.bridge.request('thread/queue/add', { threadId: 'day', clientUserMessageId: 'once' })).rejects.toMatchObject({ delivery: 'unknown' });
    expect(f.received.filter(message => message.method === 'thread/queue/add')).toHaveLength(1);
  });
  it('forwards a native queued edit once and retains uncertainty when its acknowledgement is lost',async()=>{
    const f=await fixture();await f.bridge.status();
    const params={threadId:'day',queuedSubmissionId:'queue-1',input:[{type:'text',text:'revised',text_elements:[]}]};
    f.setHandler((message,socket)=>{if(message.method!=='thread/queue/update')return false;socket.terminate();return true;});
    await expect(f.bridge.request('thread/queue/update',params)).rejects.toMatchObject({delivery:'unknown'});
    expect(f.received.filter(message=>message.method==='thread/queue/update').map(message=>message.params)).toEqual([params]);
  });
  it('invalidates prompt handles and thread subscriptions after a disconnect', async () => {
    const f = await fixture(); await f.bridge.subscribeThread('day');
    f.peer.send(JSON.stringify({ id: 'approval', method: 'item/fileChange/requestApproval', params: { threadId: 'day' } })); await pause();
    const old = f.bridge.pendingServerRequests('day')[0].id; f.peer.terminate(); await pause();
    expect(f.bridge.pendingServerRequests('day')).toEqual([]);
    await f.bridge.subscribeThread('day');
    expect(f.received.filter(message => message.method === 'thread/resume')).toHaveLength(2);
    await expect(f.bridge.respondToServerRequest('day', old, {})).rejects.toMatchObject({ delivery: 'not-sent' });
  });
  it('closes only its connection and refuses new connections after close', async () => {
    const f = await fixture(); await f.bridge.status(); f.bridge.close();
    expect(await f.bridge.status()).toMatchObject({ canSend: false });
    await expect(f.bridge.request('thread/read', {})).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(await f.commands()).toHaveLength(1);
  });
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

bridgeContract(fixture);

describe('macOS shared app-server over a private Unix socket',()=>{
  bridgeContract(()=>fixture({mac:true}));
  it('uses /rpc for both clients, without launching a second app-server or proxy',async()=>{
    const f=await fixture({mac:true});
    const mac=f.bridge as MacCodexDaemonBridge;
    expect((await mac.status()).canSend).toBe(true);
    const args=await mac.desktopLaunchArguments();
    expect(args).toContain('CODEX_HOME='+f.root);
    expect(args).toContain('CODEX_APP_SERVER_USE_LOCAL_DAEMON=1');
    expect(args).toContain('CODEX_CLI_PATH=');
    const url=args.find(v=>v.startsWith('CODEX_APP_SERVER_WS_URL='))!.slice('CODEX_APP_SERVER_WS_URL='.length);
    const desktop=new WebSocket(url);
    try {
      await once(desktop,'open');
      expect(f.paths).toEqual(['/rpc','/rpc']);
      await mac.startMissingDaemon();
      expect(await f.commands()).toEqual([['app-server','proxy','--help']]);
      await expect(mac.nativeAppCapabilities('day')).resolves.toMatchObject({canRead:false});
      expect(f.received.some(m=>m.method==='mcpServerStatus/list'&&m.params.serverName==='codex_app')).toBe(true);
    } finally {desktop.terminate();}
  });
  it('rejects mismatched platforms, a wrong home and unsafe sockets',async()=>{
    for(const opts of [{serverOs:'linux'},{serverHome:'/other/home'}]){
      const f=await fixture({mac:true,...opts});
      expect((await f.bridge.status()).canSend).toBe(false);
      await expect((f.bridge as MacCodexDaemonBridge).desktopLaunchArguments()).rejects.toThrow();
    }
    const f=await fixture({mac:true});
    await chmod(f.socketPath,0o666);
    expect((await f.bridge.status()).canSend).toBe(false);
    expect(f.paths).toHaveLength(0);
  });
});
