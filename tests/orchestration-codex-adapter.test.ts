import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OwnedCodexAdapter, type CodexProfileEvent, type OwnedCodexOptions, type OwnedProcessLaunch, type OwnedCodexDependencies } from '../src/server/orchestration/codex-adapter.js';
import { StdioRpcClient, fault, type RpcConnection, type RpcEvent } from '../src/server/orchestration/rpc-client.js';
import { createOwnedAdapterFactory } from '../src/server/orchestration/owned-runtime.js';
import { CODEX_USAGE_VERSION, type CodexUsageSource } from '../src/server/orchestration/codex-usage.js';
import type { CommandRecord, Lease, RunSnapshot, TurnRequest } from '../src/server/orchestration/types.js';

type Row = Record<string, unknown>;
const object = (value: unknown) => value as Row;
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers(); });

class FakeRpc implements RpcConnection {
  cursor = 0;
  closed = false;
  calls: { method: string; params: Row }[] = [];
  events: RpcEvent[] = [];
  listeners = new Set<(event: RpcEvent) => void>();
  handler: (method: string, params: Row) => unknown = () => ({});
  async request<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    if (this.closed) throw fault('RPC_CLOSED', 'closed', 'not-sent');
    this.calls.push({ method, params: object(params) });
    return await this.handler(method, object(params)) as T;
  }
  notify(method: string, params: unknown) { this.calls.push({ method, params: object(params) }); }
  onEvent(listener: (event: RpcEvent) => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(method: string, params: Row) {
    const event = { method, params, sequence: ++this.cursor }; this.events.push(event);
    for (const listener of this.listeners) listener(structuredClone(event));
  }
  async waitForEvent(predicate: (event: RpcEvent) => boolean, options: { after?: number } = {}) {
    const event = this.events.find((value) => value.sequence > (options.after ?? 0) && predicate(value));
    if (event) return structuredClone(event);
    throw fault('RPC_EVENT_TIMEOUT', 'no synthetic event', 'not-sent');
  }
  close() { this.closed = true; this.listeners.clear(); }
}

function effectiveConfig(overrides: Row) {
  const config: Row = { mcp_servers: { inherited: { enabled: true } }, plugins: { 'example@plugin': { enabled: true } } };
  for (const [key, value] of Object.entries(overrides)) {
    // Match the observed Codex CLI: quotes are literal key characters.
    const parts = key.split('.');
    let node = config;
    for (const part of parts.slice(0, -1)) {
      if (!node[part]) node[part] = {};
      node = object(node[part]);
    }
    node[parts.at(-1)!] = structuredClone(value);
  }
  return config;
}
function fixture(role: 'main' | 'worker' = 'worker', overrides: Partial<OwnedCodexOptions> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-owned-adapter-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const launches: OwnedProcessLaunch[] = [];
  const processes: { rpc: FakeRpc; stops: number }[] = [];
  const state = {
    starts: 0, dropTerminal: false,
    turns: [] as Row[], items: [] as Row[],
    hook: undefined as undefined | ((method: string, params: Row, rpc: FakeRpc) => { value: unknown } | undefined),
    configHook: undefined as undefined | ((config: Row, launchIndex: number) => void),
  };
  const opts: OwnedCodexOptions = {
    codexBin: '/synthetic/codex', workspace: directory, diagnosticsDir: directory, role,
    ownedThreadIds: ['owned-old'], turnTimeoutMs: 10, rpcTimeoutMs: 10,
    ...(role === 'main' ? { mcp: { command: '/synthetic/node', args: ['mcp.ts'], env: { SCOPE: 'synthetic' }, tools: ['delegate', 'review', 'complete'] } } : {}),
    ...overrides,
  };
  const processFactory: NonNullable<OwnedCodexDependencies['processFactory']> = async (launch) => {
    const index = launches.length; launches.push(launch);
    const rpc = new FakeRpc(); const entry = { rpc, stops: 0 }; processes.push(entry);
    const config = effectiveConfig(launch.overrides); state.configHook?.(config, index);
    rpc.handler = (method, params) => {
      const intercept = state.hook?.(method, params, rpc);
      if (intercept) return intercept.value;
      if (method === 'initialize') return { userAgent: 'synthetic-codex' };
      if (method === 'config/read') return { config };
      if (method === 'thread/start' || method === 'thread/resume') return {
        thread: { id: params.threadId ?? 'owned-new', ephemeral: false }, cwd: launch.workspace, sandbox: { type: 'readOnly' },
        ...(params.model ? { model: params.model, modelProvider: 'openai', reasoningEffort: object(params.config).model_reasoning_effort } : {}),
      };
      if (method === 'mcpServerStatus/list') {
        const server = object(config.mcp_servers).butler_orchestrator as Row | undefined;
        return { data: server?.enabled ? [{ name: 'butler_orchestrator', runtimeStatus: 'connected', tools: Object.fromEntries((server.enabled_tools as string[]).map(tool => [tool, {}])) }] : [], nextCursor: null };
      }
      if (method === 'turn/start') {
        const id = `turn-${++state.starts}`;
        state.turns.push({ id, status: 'completed' });
        state.items.push({ turnId: id, item: { type: 'userMessage', clientId: params.clientUserMessageId } },
          { turnId: id, item: { type: 'agentMessage', phase: 'final_answer', text: '{"ok":true}' } });
        rpc.emit('turn/started', { threadId: params.threadId, turn: { id, status: 'inProgress' } });
        if (!state.dropTerminal) rpc.emit('turn/completed', { threadId: params.threadId, turn: { id, status: 'completed' } });
        return { turn: { id, status: 'inProgress' } };
      }
      if (method === 'thread/items/list') return { data: state.items.filter((entry) => !params.turnId || entry.turnId === params.turnId), nextCursor: null };
      if (method === 'thread/turns/list') return { data: state.turns, nextCursor: null };
      if (method === 'turn/interrupt') return {};
      throw new Error(`Unexpected fake RPC: ${method}`);
    };
    let stopped = false;
    return { rpc, stop: async () => { if (!stopped) { stopped = true; entry.stops++; rpc.close(); } } };
  };
  const adapter = new OwnedCodexAdapter(opts, { processFactory });
  cleanups.push(() => adapter.close());
  const request: TurnRequest = { commandId: 'command-1', clientMessageId: 'message-1', threadId: 'owned-new', input: 'synthetic text', outputSchema: { type: 'object' } };
  return { adapter, opts, launches, processes, state, request, directory, processFactory, active: () => processes.at(-1)!.rpc };
}
async function ready(f: ReturnType<typeof fixture>) { await f.adapter.start(); return f.adapter.createThread(); }

it('captures only public observations after the exact ACK and steers that owned active turn',async()=>{
 const f=fixture(),observations:any[]=[];await ready(f);f.adapter.observeSession(v=>observations.push(v));
 f.state.hook=(method,params,rpc)=>{
  if(method==='turn/steer')return {value:{turnId:params.expectedTurnId}};
  if(method==='turn/start'){
   expect(params.summary).toBe('concise');
   rpc.emit('item/reasoning/summaryTextDelta',{threadId:'owned-new',turnId:'turn-1',itemId:'r',summaryIndex:0,delta:'检查测试范围'});
   rpc.emit('item/reasoning/textDelta',{threadId:'owned-new',turnId:'turn-1',itemId:'r',delta:'private reasoning'});
   rpc.emit('item/agentMessage/delta',{threadId:'owned-new',turnId:'foreign',itemId:'alien',delta:'foreign turn'});
  }
  return undefined;
 };
 await f.adapter.runTurn(f.request,async()=>{
  expect(observations).toEqual([]);
  await expect(f.adapter.steer('other','turn-1','hint','request')).rejects.toThrow();
  await expect(f.adapter.steer('owned-new','foreign','hint','request')).rejects.toThrow();
  await f.adapter.steer('owned-new','turn-1','先检查测试','request');
 });
 expect(observations).toMatchObject([{kind:'summary',text:'检查测试范围',turnId:'turn-1'}]);
 expect(JSON.stringify(observations)).not.toMatch(/private reasoning|foreign turn/);
 expect(f.active().calls.filter(c=>c.method==='turn/steer')).toEqual([{method:'turn/steer',params:{threadId:'owned-new',expectedTurnId:'turn-1',input:[{type:'text',text:'先检查测试'}],clientUserMessageId:'request'}}]);
 await expect(f.adapter.steer('owned-new','turn-1','late','request2')).rejects.toMatchObject({code:'CODEX_STEER_TURN_CHANGED'});
});

it.each(['main','worker'] as const)('pins public summaries to the owned %s process, thread and each turn',async role=>{
 const f=fixture(role,{controlledCode:true});
 await ready(f);await f.adapter.runTurn(f.request,()=>{});
 await f.adapter.runTurn({...f.request,commandId:'command-2',clientMessageId:'message-2'},()=>{});
 expect(f.active().calls.filter(c=>c.method==='turn/start').map(c=>c.params.summary)).toEqual(['concise','concise']);
 expect(f.launches.every(l=>l.overrides.model_reasoning_summary==='concise')).toBe(true);
 const thread=f.active().calls.find(c=>c.method==='thread/start')!.params;
 expect(thread.config).toMatchObject({model_reasoning_summary:'concise'});
 expect(thread.developerInstructions).toContain('[进度摘要]');
 await f.adapter.resumeThread('owned-old');
 expect(f.active().calls.find(c=>c.method==='thread/resume')!.params.config).toMatchObject({model_reasoning_summary:'concise'});
});
it('rejects an ineffective owned summary override before creating a thread',async()=>{
 const f=fixture();f.state.configHook=(config,index)=>{if(index===1)config.model_reasoning_summary='none';};
 await expect(f.adapter.start()).rejects.toMatchObject({code:'CODEX_OVERRIDE_NOT_EFFECTIVE'});
 expect(f.processes.flatMap(p=>p.rpc.calls).some(c=>c.method==='thread/start')).toBe(false);
});

describe('OwnedCodexAdapter controlled execution profile', () => {
  const profile = { model: 'gpt-6.1-sol', effort: 'low' as const };
  function profiled() {
    const events: CodexProfileEvent[] = [];
    const f = fixture('worker', { executionProfile: profile, onProfile: event => events.push(event) });
    const route = (turnId = 'turn-1', threadId = 'owned-new') => ({ threadId, turnId,
      fromModel: profile.model, toModel: 'rerouted-model', reason: 'highRiskCyberActivity' });
    return { ...f, events, route };
  }
  it('pins process, thread and turn parameters while recording only the native confirmation', async () => {
    const f = profiled(); await ready(f); await f.adapter.runTurn(f.request, () => {});
    for (const launch of f.launches) expect(launch.overrides).toMatchObject({ model: profile.model, model_reasoning_effort: 'low' });
    expect(f.active().calls.find(call => call.method === 'thread/start')?.params).toMatchObject({ model: profile.model, config: { model_reasoning_effort: 'low' }, sandbox: 'read-only' });
    expect(f.active().calls.find(call => call.method === 'turn/start')?.params).toMatchObject({ model: profile.model, effort: 'low', input: [{ type: 'text', text: f.request.input }] });
    expect(f.events).toMatchObject([
      { type: 'thread.profile', operation: 'start', threadId: 'owned-new', status: 'confirmed', model: profile.model, modelProvider: 'openai', reasoningEffort: 'low', reasonCode: null },
      { type: 'turn.bound', threadId: 'owned-new', turnId: 'turn-1', source: 'turn/start' },
    ]);
    expect(JSON.stringify(f.events)).not.toContain('developerInstructions');
  });
  it('leaves the normal inherited model behavior and existing low-effort request unchanged', async () => {
    const events: CodexProfileEvent[] = []; const f = fixture('worker', { onProfile: event => events.push(event) });
    await ready(f); await f.adapter.runTurn(f.request, () => {});
    expect(f.launches.every(launch => !('model' in launch.overrides) && !('model_reasoning_effort' in launch.overrides))).toBe(true);
    const thread = f.active().calls.find(call => call.method === 'thread/start')!.params;
    const turn = f.active().calls.find(call => call.method === 'turn/start')!.params;
    expect(thread).not.toHaveProperty('model'); expect(thread.config).toEqual({model_reasoning_summary:'concise'});
    expect(turn).not.toHaveProperty('model'); expect(turn.effort).toBe('low'); expect(events).toHaveLength(0);
  });
  it.each([
    { model: '', effort: 'low' }, { model: 'has space', effort: 'low' }, { model: 'line\nbreak', effort: 'low' },
    { model: 'x'.repeat(129), effort: 'low' }, { model: 'gpt-model', effort: 'high' },
    { model: 'gpt-model', effort: 'low', config: { unsafe: true } },
  ])('rejects unsafe or unsupported profile input before process creation: %j', value => {
    expect(() => fixture('worker', { executionProfile: value as typeof profile })).toThrow('CODEX_INVALID_EXECUTION_PROFILE');
  });
  it.each(['model', 'model_reasoning_effort'])('rejects ineffective process setting %s before any thread creation', async key => {
    const f = profiled(); f.state.configHook = (config, index) => { if (index === 1) config[key] = 'different'; };
    await expect(f.adapter.start()).rejects.toMatchObject({ code: 'CODEX_EXECUTION_PROFILE_CONFIG_MISMATCH' });
    expect(f.processes.flatMap(p => p.rpc.calls).some(call => call.method === 'thread/start')).toBe(false);
  });
  it.each([
    { model: 'different-model' }, { model: undefined }, { reasoningEffort: 'high' }, { reasoningEffort: null },
    { modelProvider: undefined }, { modelProvider: '' }, { modelProvider: 'unsafe provider/secret' },
  ])('rejects missing or mismatched thread confirmation without executing: %j', change => {
    return (async () => {
      const f = profiled(); await f.adapter.start();
      f.state.hook = method => method === 'thread/start' ? { value: {
        thread: { id: 'owned-new', ephemeral: false }, cwd: f.directory, sandbox: { type: 'readOnly' },
        model: profile.model, modelProvider: 'openai', reasoningEffort: 'low', ...change,
      } } : undefined;
      await expect(f.adapter.createThread()).rejects.toMatchObject({ code: 'CODEX_EXECUTION_PROFILE_UNCONFIRMED' });
      expect(f.active().calls.some(call => call.method === 'turn/start')).toBe(false);
      expect(f.events).toMatchObject([{ type: 'thread.profile', status: 'rejected', reasonCode: 'CODEX_EXECUTION_PROFILE_UNCONFIRMED' }]);
      expect(JSON.stringify(f.events)).not.toContain('unsafe provider/secret');
    })();
  });
  it('requires the same profile confirmation when resuming and reconciling an exact old turn', async () => {
    const f = profiled(); await f.adapter.start(); f.state.turns = [{ id: 'old-turn', status: 'interrupted' }];
    expect(await f.adapter.reconcile('owned-old', 'original-message', 'old-turn')).toMatchObject({ kind: 'terminal' });
    expect(f.active().calls.find(call => call.method === 'thread/resume')?.params).toMatchObject({ model: profile.model, config: { model_reasoning_effort: 'low' } });
    expect(f.active().calls.some(call => call.method === 'turn/start')).toBe(false);
    expect(f.events).toMatchObject([{ type: 'thread.profile', operation: 'resume', status: 'confirmed' }, { type: 'turn.bound', threadId: 'owned-old', turnId: 'old-turn', source: 'reconcile' }]);
  });
  it('retains a pre-ACK reroute as pending evidence, and exact later events as bound without changing the result', async () => {
    const f = profiled(); await ready(f);
    f.state.hook = (method, _params, rpc) => { if (method === 'turn/start') rpc.emit('model/rerouted', f.route()); return undefined; };
    const result = await f.adapter.runTurn(f.request, () => {});
    f.active().emit('model/rerouted', f.route()); f.active().emit('model/rerouted', f.route());
    f.active().emit('model/rerouted', f.route('wrong-turn')); f.active().emit('model/rerouted', f.route('turn-1', 'other-thread'));
    expect(result.status).toBe('completed');
    expect(f.events.filter(event => event.type === 'model.rerouted')).toMatchObject([
      { threadId: 'owned-new', turnId: 'turn-1', binding: 'pending', valid: true },
      { threadId: 'owned-new', turnId: 'turn-1', binding: 'bound', valid: true },
    ]);
  });
  it('keeps lost-ACK route evidence and adds only an exact reconciliation binding, never another turn/start', async () => {
    const f = profiled(); await ready(f);
    f.state.hook = (method, _params, rpc) => {
      if (method !== 'turn/start') return undefined;
      rpc.emit('model/rerouted', f.route('lost-turn'));
      throw fault('RPC_TIMEOUT', 'synthetic lost ACK', 'unknown');
    };
    await expect(f.adapter.runTurn(f.request, () => {})).rejects.toMatchObject({ delivery: 'unknown' });
    f.state.hook = undefined; f.state.turns = [{ id: 'lost-turn', status: 'interrupted' }];
    expect(await f.adapter.reconcile('owned-new', f.request.clientMessageId, 'lost-turn')).toMatchObject({ kind: 'terminal' });
    expect(f.events.filter(event => event.type === 'model.rerouted')).toMatchObject([{ turnId: 'lost-turn', binding: 'pending' }]);
    expect(f.events.filter(event => event.type === 'turn.bound')).toMatchObject([{ turnId: 'lost-turn', source: 'reconcile' }]);
    expect(f.active().calls.filter(call => call.method === 'turn/start')).toHaveLength(1);
  });
  it('records a bound malformed route as invalid with sanitized fields instead of hiding it', async () => {
    const f = profiled(); await ready(f); await f.adapter.runTurn(f.request, () => {});
    f.active().emit('model/rerouted', { ...f.route(), fromModel: 'unsafe text secret', reason: 'arbitrary private reason' });
    expect(f.events.at(-1)).toMatchObject({ type: 'model.rerouted', valid: false, fromModel: null, reason: 'unrecognized' });
    expect(JSON.stringify(f.events)).not.toContain('private reason');
  });
  it('bounds route observations and emits an explicit truncation indication', async () => {
    const f = profiled(); await ready(f); await f.adapter.runTurn(f.request, () => {});
    for (let i = 0; i < 100; i++) f.active().emit('model/rerouted', { ...f.route(), toModel: `route-${i}` });
    expect(f.events).toHaveLength(65); expect(f.events.filter(event => event.type === 'profile.truncated')).toHaveLength(1);
  });
  it('copies profile settings and isolates synchronous/async observers from protocol control', async () => {
    const mutable = { ...profile };
    const f = fixture('worker', { executionProfile: mutable, onProfile: event => { event.at = 0; throw new Error('observer failure'); } });
    mutable.model = 'mutated-model'; await ready(f);
    expect((await f.adapter.runTurn(f.request, () => {})).status).toBe('completed');
    expect(f.active().calls.find(call => call.method === 'turn/start')!.params.model).toBe(profile.model);
    const asyncF = fixture('worker', { executionProfile: profile, onProfile: async () => { throw new Error('async observer failure'); } });
    await ready(asyncF); expect((await asyncF.adapter.runTurn(asyncF.request, () => {})).status).toBe('completed');
  });
});

describe('OwnedCodexAdapter offline usage source ownership', () => {
  function measuredFixture() {
    const f = fixture();
    const usageReader = vi.fn(async (source: CodexUsageSource) => ({
      threadId: source.threadId, turnId: source.turnId, source: 'codex-rollout-response-v1' as const,
      sourceVersion: CODEX_USAGE_VERSION, status: 'observed' as const, reasonCode: null,
      responses: [{ responseId: 'response-1', usage: { inputTokens: 10, cachedInputTokens: 5, outputTokens: 2, reasoningOutputTokens: 1, totalTokens: 12 } }],
    }));
    const adapter = new OwnedCodexAdapter(f.opts, { processFactory: f.processFactory, usageReader });
    cleanups.push(() => adapter.close());
    const threadResponse = (id: string) => ({ thread: { id, sessionId: id, ephemeral: false, path: join(f.directory, 'captured.jsonl'), cliVersion: CODEX_USAGE_VERSION },
      cwd: f.directory, sandbox: { type: 'readOnly' } });
    f.state.hook = (method, params) => ['thread/start', 'thread/resume'].includes(method)
      ? { value: threadResponse(String(params.threadId ?? 'owned-new')) } : undefined;
    return { ...f, adapter, usageReader, threadResponse };
  }
  it('uses only its captured create response after close without any new RPC or process', async () => {
    const f = measuredFixture(); await ready(f);
    expect(await f.adapter.readUsage('owned-new', 'turn-1')).toMatchObject({ status: 'unavailable', reasonCode: 'CODEX_USAGE_NOT_CLOSED' });
    expect(f.usageReader).not.toHaveBeenCalled();
    await f.adapter.close(); const calls = f.processes.flatMap(process => process.rpc.calls).length;
    expect(await f.adapter.readUsage('owned-new', 'turn-1')).toMatchObject({ status: 'observed' });
    expect(f.usageReader).toHaveBeenCalledExactlyOnceWith({ codexBin: f.opts.codexBin, workspace: f.directory,
      threadId: 'owned-new', turnId: 'turn-1', rolloutPath: join(f.directory, 'captured.jsonl'), threadVersion: CODEX_USAGE_VERSION });
    expect(f.launches).toHaveLength(2); expect(f.processes.flatMap(process => process.rpc.calls)).toHaveLength(calls);
  });
  it('reacquires the exact saved thread path on resume, with no persisted registry or thread/start fallback', async () => {
    const f = measuredFixture(); await f.adapter.start(); await f.adapter.resumeThread('owned-old'); await f.adapter.close();
    await f.adapter.readUsage('owned-old', 'original-turn');
    expect(f.usageReader.mock.calls[0][0]).toMatchObject({ threadId: 'owned-old', turnId: 'original-turn', rolloutPath: join(f.directory, 'captured.jsonl') });
    expect(f.processes.flatMap(process => process.rpc.calls).filter(call => call.method === 'thread/start')).toHaveLength(0);
  });
  it('refuses unowned, never-resumed and invalid exact turn bindings without calling the reader', async () => {
    const f = measuredFixture(); await ready(f); await f.adapter.close();
    expect(await f.adapter.readUsage('daily-session', 'turn')).toMatchObject({ reasonCode: 'CODEX_USAGE_BINDING_INVALID', responses: [] });
    expect(await f.adapter.readUsage('owned-old', 'turn')).toMatchObject({ reasonCode: 'CODEX_USAGE_PATH_MISSING', responses: [] });
    expect(await f.adapter.readUsage('owned-new', '')).toMatchObject({ reasonCode: 'CODEX_USAGE_BINDING_INVALID', responses: [] });
    expect(f.usageReader).not.toHaveBeenCalled();
  });
  it('does not retain an unvalidated policy response as a usage source', async () => {
    const f = measuredFixture(); await f.adapter.start();
    f.state.hook = method => method === 'thread/resume' ? { value: { ...f.threadResponse('owned-old'), cwd: tmpdir() } } : undefined;
    await expect(f.adapter.resumeThread('owned-old')).rejects.toMatchObject({ code: 'CODEX_THREAD_BINDING_INVALID' });
    await f.adapter.close();
    expect(await f.adapter.readUsage('owned-old', 'turn')).toMatchObject({ reasonCode: 'CODEX_USAGE_PATH_MISSING' });
    expect(f.usageReader).not.toHaveBeenCalled();
  });
  it.each(['fork', 'session-tree', 'missing'])('does not acquire an unrelated or guessed native path (%s)', async kind => {
    const f = measuredFixture();
    f.state.hook = method => {
      if (method !== 'thread/start') return undefined;
      const response = f.threadResponse('owned-new');
      return { value: { ...response, thread: { ...response.thread,
        ...(kind === 'fork' ? { forkedFromId: 'source-thread' } : kind === 'session-tree' ? { sessionId: 'different-session' } : { path: undefined }) } } };
    };
    await ready(f); await f.adapter.close(); await f.adapter.readUsage('owned-new', 'turn');
    expect(f.usageReader.mock.calls[0][0].rolloutPath).toBeNull();
  });
  it('sanitizes collector failure without changing execution results', async () => {
    const f = measuredFixture(); await ready(f);
    const result = await f.adapter.runTurn(f.request, () => {}); await f.adapter.close();
    f.usageReader.mockRejectedValue(new Error('/private/path secret'));
    expect(await f.adapter.readUsage('owned-new', result.turnId)).toMatchObject({ status: 'unavailable', reasonCode: 'CODEX_USAGE_READ_FAILED', responses: [] });
    expect(result.status).toBe('completed'); expect(f.state.starts).toBe(1);
  });
  it('does not observe a file before failed owned cleanup has been resolved', async () => {
    const f = fixture(), usageReader = vi.fn();
    const adapter = new OwnedCodexAdapter(f.opts, { usageReader, processFactory: async launch => {
      const connection = await f.processFactory(launch);
      if (f.launches.length === 2) return { ...connection, stop: async () => { connection.rpc.close(); throw new Error('synthetic cleanup failure'); } };
      return connection;
    } });
    await adapter.start(); await adapter.createThread();
    await expect(adapter.close()).rejects.toMatchObject({ code: 'CODEX_PROCESS_CLEANUP_FAILED' });
    expect(await adapter.readUsage('owned-new', 'turn')).toMatchObject({ reasonCode: 'CODEX_USAGE_CLEANUP_INCOMPLETE', responses: [] });
    expect(usageReader).not.toHaveBeenCalled();
  });
});

function consultationFactoryFixture() {
  const f = fixture();
  let threads = 0;
  f.state.hook = (method, params) => method === 'thread/start' || method === 'thread/resume' ? { value: {
    thread: { id: params.threadId ?? `peer-thread-${++threads}`, ephemeral: false }, cwd: params.cwd, sandbox: { type: 'readOnly' },
    ...(params.model ? { model: params.model, modelProvider: 'openai', reasoningEffort: object(params.config).model_reasoning_effort } : {}),
  } } : undefined;
  const command: CommandRecord = {
    id: 'consultation-command', runId: 'run', dedupeKey: 'consultation:one:1', role: 'worker', kind: 'consultation',
    consultationId: 'consultation-one', consultationAttempt: 1, workerProtocol: 'consultation-v1', taskId: null, attempt: null,
    input: 'Frozen consultation context', status: 'queued', clientMessageId: 'consultation-message', threadId: null, turnId: null,
    output: null, errorCode: null, epoch: null, createdAt: 1, taskRevision: null, dependencyBindings: [], submissionState: 'not_started',
  };
  const lease: Lease = { runId: 'run', owner: 'owner', epoch: 1, expiresAt: Date.now() + 30000 };
  const snapshot: RunSnapshot = {
    run: { id: 'run', objective: 'synthetic consultation', status: 'running', limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 12, maxParallelWorkers: 2 },
      mainThreadId: 'main-thread', mainTurns: 1, finalReport: null, ownContribution: null, blockedReason: null, createdAt: 1, updatedAt: 1 },
    tasks: [], commands: [command], artifacts: [], events: [],
  };
  const factory = createOwnedAdapterFactory({ codexBin: '/synthetic/codex', dataDir: f.directory, dbPath: join(f.directory, 'orchestration.sqlite'),
    dependenciesForCommand: () => ({ processFactory: f.processFactory }) });
  const open = (value: CommandRecord) => {
    const adapter = factory(value, lease, snapshot); cleanups.push(() => adapter.close()); return adapter;
  };
  return { ...f, command, lease, snapshot, factory, open };
}

describe('owned runtime execution profile audit', () => {
  const contract = { version: 1 as const, requiredMode: 'delegated' as const, model: 'gpt-6.1-sol', effort: 'low' as const,
    experimentId: 'synthetic-experiment', trialId: 'synthetic-trial', maxSubmissions: 20 };
  it('applies the immutable run profile to main, worker, peer, and exact recovery with private per-command audits', async () => {
    const f = consultationFactoryFixture(); f.snapshot.run.executionContract = contract;
    f.state.configHook = config => { config.privateCredential = 'never-copy-configuration'; };
    const worker: CommandRecord = { ...f.command, id: 'ordinary-worker', taskId: 'task-one', kind: undefined, workerProtocol: undefined,
      consultationId: undefined, consultationAttempt: undefined };
    const main: CommandRecord = { ...worker, id: 'main-command', role: 'main', taskId: null, attempt: null };
    const commands = [main, worker, f.command]; f.snapshot.commands = commands;
    let lastThread = '', lastTurn = '';
    for (const command of commands) {
      const adapter = f.open(command); await adapter.start(); lastThread = await adapter.createThread();
      const result = await adapter.runTurn({ commandId: command.id, clientMessageId: command.clientMessageId, threadId: lastThread, input: command.input }, () => {});
      lastTurn = result.turnId; await adapter.close();
      const path = join(f.launches.at(-1)!.diagnosticsDir, 'profile.json');
      const audit = JSON.parse(readFileSync(path, 'utf8'));
      expect(audit).toMatchObject({ schemaVersion: 1, runId: f.lease.runId, commandId: command.id, role: command.role,
        requested: { model: contract.model, effort: 'low' }, truncated: false, events: [
          { type: 'thread.profile', operation: 'start', threadId: lastThread, status: 'confirmed', model: contract.model, modelProvider: 'openai', reasoningEffort: 'low' },
          { type: 'turn.bound', threadId: lastThread, turnId: lastTurn, source: 'turn/start' },
        ] });
      expect(lstatSync(path).mode & 0o777).toBe(0o600); expect(JSON.stringify(audit)).not.toContain('never-copy-configuration');
      expect(JSON.stringify(audit)).not.toContain(command.input);
      expect(f.launches.at(-1)!.overrides).toMatchObject({ model: contract.model, model_reasoning_effort: 'low' });
      if (command.role === 'worker') expect(Object.keys(f.launches.at(-1)!.overrides).some(key => key.includes('butler_orchestrator'))).toBe(false);
    }
    const recovered = { ...f.command, status: 'unknown' as const, threadId: lastThread, turnId: lastTurn };
    f.snapshot.commands = [main, worker, recovered]; const starts = f.state.starts;
    const adapter = f.open(recovered); await adapter.start(); await adapter.reconcile(lastThread, recovered.clientMessageId, lastTurn); await adapter.close();
    expect(f.state.starts).toBe(starts);
    const audit = JSON.parse(readFileSync(join(f.launches.at(-1)!.diagnosticsDir, 'profile.json'), 'utf8'));
    expect(audit.events).toMatchObject([{ type: 'thread.profile', operation: 'resume', status: 'confirmed' },
      { type: 'turn.bound', source: 'reconcile', threadId: lastThread, turnId: lastTurn }]);
  });
  it('records truncation rather than silently dropping arbitrarily many route observations', async () => {
    const f = consultationFactoryFixture(); f.snapshot.run.executionContract = contract;
    const adapter = f.open(f.command); await adapter.start(); const threadId = await adapter.createThread();
    const result = await adapter.runTurn({ commandId: f.command.id, clientMessageId: f.command.clientMessageId, threadId, input: f.command.input }, () => {});
    for (let i = 0; i < 100; i++) f.active().emit('model/rerouted', { threadId, turnId: result.turnId, fromModel: contract.model, toModel: `other-${i}`, reason: 'highRiskCyberActivity' });
    const audit = JSON.parse(readFileSync(join(f.launches.at(-1)!.diagnosticsDir, 'profile.json'), 'utf8'));
    expect(audit.truncated).toBe(true); expect(audit.events).toHaveLength(64);
  });
  it('does not create a native profile audit for ordinary runs with no execution contract', async () => {
    const f = consultationFactoryFixture(); const adapter = f.open(f.command); await adapter.start(); await adapter.createThread();
    expect(() => readFileSync(join(f.launches.at(-1)!.diagnosticsDir, 'profile.json'))).toThrow();
    expect(f.launches.at(-1)!.overrides).not.toHaveProperty('model');
  });
});

describe('owned consultation factory boundaries', () => {
  it('isolates consultation attempts from task workspaces, creates fresh threads and keeps every execution tool-free', async () => {
    const f = consultationFactoryFixture();
    const task: CommandRecord = { ...f.command, id: 'task-command', kind: undefined, workerProtocol: undefined,
      consultationId: undefined, consultationAttempt: undefined, taskId: 'task-one', attempt: 1, taskRevision: 1 };
    const commands = [task, f.command, { ...f.command, id: 'consultation-retry', consultationAttempt: 2 as const }];
    const threads: string[] = [];
    for (const command of commands) { const adapter = f.open(command); await adapter.start(); threads.push(await adapter.createThread()); }
    expect(new Set(threads).size).toBe(3);
    const execution = f.launches.filter((_launch, index) => index % 2 === 1);
    expect(new Set(execution.map(launch => launch.workspace)).size).toBe(3);
    expect(execution[1].workspace).toContain('/consultations/');
    expect(execution[1].workspace).toMatch(/\/1$/); expect(execution[2].workspace).toMatch(/\/2$/);
    for (const launch of execution) {
      expect(Object.keys(launch.overrides).filter(key => key.startsWith('mcp_servers.'))).toEqual(['mcp_servers.inherited.enabled']);
      expect(launch.overrides).toMatchObject({ 'features.shell_tool': false, 'features.apps': false, 'agents.enabled': false, web_search: 'disabled' });
    }
    const starts = f.processes.flatMap(process => process.rpc.calls).filter(call => call.method === 'thread/start');
    expect(starts).toHaveLength(3);
    for (const start of starts) expect(start.params).toMatchObject({ sandbox: 'read-only', ephemeral: false, developerInstructions: expect.stringContaining('Do not use any tools') });
    expect(f.processes.flatMap(process => process.rpc.calls).filter(call => call.method === 'thread/resume')).toHaveLength(0);
  });
  it('only restores its persisted consultation thread and sends no new turn while reconciling', async () => {
    const f = consultationFactoryFixture();
    const command = { ...f.command, status: 'unknown' as const, threadId: 'owned-consultation-thread', turnId: 'original-turn' };
    f.snapshot.commands = [command];
    f.state.turns = [{ id: 'original-turn', status: 'completed' }];
    const text = JSON.stringify({ consultationId: command.consultationId, decision: 'unable', text: 'Missing evidence', evidence: 'No supported fact in frozen context' });
    f.state.items = [{ turnId: 'original-turn', item: { type: 'userMessage', clientId: command.clientMessageId } },
      { turnId: 'original-turn', item: { type: 'agentMessage', phase: 'final_answer', text } }];
    const adapter = f.open(command); await adapter.start(); await adapter.resumeThread(command.threadId);
    await expect(adapter.reconcile(command.threadId, command.clientMessageId, null)).resolves.toMatchObject({ kind: 'terminal', result: { status: 'completed', text } });
    await expect(adapter.resumeThread('target-worker-thread')).rejects.toMatchObject({ code: 'CODEX_UNOWNED_THREAD' });
    const methods = f.processes.flatMap(process => process.rpc.calls).map(call => call.method);
    expect(methods.filter(method => method === 'thread/resume')).toHaveLength(1);
    expect(methods).not.toContain('turn/start'); expect(methods).not.toContain('thread/start');
  });
  it.each([
    { role: 'main' }, { workerProtocol: 'clarification-v1' }, { consultationId: '' }, { consultationAttempt: 3 },
    { kind: undefined },
  ])('rejects an invalid consultation binding before creating a process: %j', change => {
    const f = consultationFactoryFixture();
    expect(() => f.open({ ...f.command, ...change } as CommandRecord)).toThrow('INVALID_CONSULTATION_COMMAND');
    expect(f.launches).toHaveLength(0);
  });
  it('rejects a consultation borrowing another command thread before opening a process', () => {
    const f = consultationFactoryFixture();
    const command = { ...f.command, threadId: 'target-worker-thread' };
    f.snapshot.commands = [command, { ...command, id: 'target-worker-command' }];
    expect(() => f.open(command)).toThrow('CONSULTATION_THREAD_REUSED'); expect(f.launches).toHaveLength(0);
  });
  it('forwards a consultation schema without exposing orchestration tools', async () => {
    const f = consultationFactoryFixture(), adapter = f.open(f.command); await adapter.start();
    const threadId = await adapter.createThread();
    const schema = { type: 'object', additionalProperties: false, required: ['consultationId', 'decision', 'text', 'evidence'],
      properties: { consultationId: { type: 'string' }, decision: { enum: ['answer', 'unable'] }, text: { type: 'string' }, evidence: { type: 'string' } } };
    await adapter.runTurn({ commandId: f.command.id, clientMessageId: f.command.clientMessageId, threadId, input: f.command.input, outputSchema: schema }, () => {});
    const start = f.active().calls.find(call => call.method === 'turn/start')!;
    expect(start.params.outputSchema).toEqual(schema);
    expect(Object.keys(f.launches.at(-1)!.overrides).filter(key => key.includes('butler_orchestrator'))).toEqual([]);
  });
});

describe('OwnedCodexAdapter process and capability ownership', () => {
  it('discovers inherited names without running a turn, restarts and validates only local overrides', async () => {
    const f = fixture('main'); await ready(f);
    expect(f.launches).toHaveLength(2);
    expect(f.processes[0].stops).toBe(1);
    expect(f.processes[0].rpc.calls.map((call) => call.method)).toEqual(['initialize', 'initialized', 'config/read']);
    expect(f.launches[1].overrides).toMatchObject({
      'mcp_servers.inherited.enabled': false, 'plugins.example@plugin.enabled': false,
      'mcp_servers.butler_orchestrator.omit_tools_from': ['deferred', 'code_mode'],
      'mcp_servers.butler_orchestrator.default_tools_approval_mode': 'auto',
      'mcp_servers.butler_orchestrator.enabled_tools': ['delegate', 'review', 'complete'],
      'features.shell_tool': false, 'features.hooks': false, 'features.apps': false, 'agents.enabled': false, notify: [],
    });
    const create = f.active().calls.find((call) => call.method === 'thread/start')!;
    expect(create.params).toMatchObject({ ephemeral: false, sandbox: 'read-only', cwd: f.directory });
    expect(create.params.developerInstructions).toContain('mcp__butler_orchestrator__delegate');
    expect(f.active().calls.some((call) => call.method.startsWith('config/') && call.method !== 'config/read')).toBe(false);
  });
  it('stops a process acquired after close raced with process creation', async () => {
    const f = fixture(); const rpc = new FakeRpc();
    let release!: (value: { rpc: FakeRpc; stop: () => Promise<void> }) => void;
    const stop = vi.fn(async () => { rpc.close(); });
    const adapter = new OwnedCodexAdapter(f.opts, { processFactory: () => new Promise((resolve) => { release = resolve; }) });
    cleanups.push(() => adapter.close());
    const pending = adapter.start();
    await adapter.close(); release({ rpc, stop });
    await expect(pending).rejects.toMatchObject({ code: 'CODEX_CLOSED' });
    expect(stop).toHaveBeenCalledOnce(); expect(rpc.calls).toHaveLength(0);
  });
  it('refuses a same-name inherited MCP transport rather than merging env or tool approvals', async () => {
    const f = fixture('main');
    f.state.configHook = (config, index) => { if (!index) object(config.mcp_servers).butler_orchestrator = { command: '/unowned/service', env: { TOKEN: 'never-echo' } }; };
    await expect(f.adapter.start()).rejects.toMatchObject({ code: 'CODEX_RESERVED_MCP_NAME_INHERITED' });
    expect(f.launches).toHaveLength(1); expect(f.processes[0].stops).toBe(1);
  });
  it('worker has no MCP; repeated start and close are idempotent', async () => {
    const f = fixture(); await Promise.all([f.adapter.start(), f.adapter.start()]); await f.adapter.createThread();
    expect(Object.keys(f.launches[1].overrides).filter((key) => key.startsWith('mcp_servers.'))).toEqual(['mcp_servers.inherited.enabled']);
    await Promise.all([f.adapter.close(), f.adapter.close()]);
    expect(f.processes.map((process) => process.stops)).toEqual([1, 1]);
    await expect(f.adapter.start()).rejects.toMatchObject({ code: 'CODEX_CLOSED' });
  });
  it.each(['unsafe.name@source', '"quoted@source"', 'path/name@source'])('rejects unsupported plugin segment %s without addressing another key', async (name) => {
    const f = fixture();
    f.state.configHook = (config, index) => { if (!index) object(config.plugins)[name] = { enabled: true }; };
    await expect(f.adapter.start()).rejects.toMatchObject({ code: 'CODEX_UNSUPPORTED_PLUGIN_NAME', delivery: 'not-sent' });
    expect(f.launches).toHaveLength(1); expect(f.processes[0].stops).toBe(1);
  });
  it('models quoted CLI segments as different literal plugin names', () => {
    const config = effectiveConfig({ 'plugins."example@plugin".enabled': false });
    expect(object(object(config.plugins)['example@plugin']).enabled).toBe(true);
    expect(object(object(config.plugins)['"example@plugin"']).enabled).toBe(false);
  });
  it('refuses worker MCP injection before opening a process', () => {
    expect(() => fixture('worker', { mcp: { command: '/node', args: [], tools: ['delegate'] } })).toThrow('CODEX_INVALID_MCP_CONFIGURATION');
  });
  it.each(['features.hooks', 'notify', 'mcp_servers.inherited.enabled'])('fails closed if %s override is ineffective', async (key) => {
    const f = fixture(); f.state.configHook = (config, index) => {
      if (!index) return;
      if (key === 'features.hooks') object(config.features).hooks = true;
      if (key === 'notify') config.notify = ['forbidden'];
      if (key === 'mcp_servers.inherited.enabled') object(object(config.mcp_servers).inherited).enabled = true;
    };
    await expect(f.adapter.start()).rejects.toMatchObject({ delivery: 'not-sent' });
    expect(f.processes.every((process) => process.stops === 1)).toBe(true);
    expect(f.state.starts).toBe(0);
  });
  it('fails closed on unexpected active tools even if configuration looked correct', async () => {
    const f = fixture('main'); await f.adapter.start();
    f.state.hook = (method) => method === 'mcpServerStatus/list' ? { value: { data: [{ name: 'butler_orchestrator', runtimeStatus: 'connected', tools: { delegate: {}, review: {}, complete: {}, shell: {} } }], nextCursor: null } } : undefined;
    await expect(f.adapter.createThread()).rejects.toMatchObject({ code: 'CODEX_UNEXPECTED_MCP_TOOLS' });
  });
  it('rejects unowned resume, interrupt and reconcile without sending requests', async () => {
    const f = fixture(); await f.adapter.start(); const before = f.active().calls.length;
    await expect(f.adapter.resumeThread('daily-session')).rejects.toMatchObject({ code: 'CODEX_UNOWNED_THREAD' });
    await expect(f.adapter.interrupt('daily-session', 'turn')).rejects.toMatchObject({ code: 'CODEX_UNOWNED_THREAD' });
    await expect(f.adapter.reconcile('daily-session', 'message', null)).rejects.toMatchObject({ code: 'CODEX_UNOWNED_THREAD' });
    expect(f.active().calls).toHaveLength(before);
  });
  it('resumes only explicit owned IDs with the same readonly policy and no new thread fallback', async () => {
    const f = fixture(); await f.adapter.start(); await f.adapter.resumeThread('owned-old');
    const call = f.active().calls.find((value) => value.method === 'thread/resume')!;
    expect(call.params).toMatchObject({ threadId: 'owned-old', excludeTurns: true, sandbox: 'read-only' });
    expect(f.active().calls.some((value) => value.method === 'thread/start')).toBe(false);
  });
});

describe('OwnedCodexAdapter turn delivery and reconciliation', () => {
  it('persists ACK before terminal lookup and handles a terminal event arriving before ACK', async () => {
    const f = fixture(); await ready(f);
    const accepted = vi.fn((id: string) => {
      expect(id).toBe('turn-1');
      expect(f.active().calls.some((call) => call.method === 'thread/items/list')).toBe(false);
    });
    await expect(f.adapter.runTurn(f.request, accepted)).resolves.toEqual({ threadId: 'owned-new', turnId: 'turn-1', status: 'completed', text: '{"ok":true}' });
    expect(accepted).toHaveBeenCalledOnce();
    expect(f.active().calls.find((call) => call.method === 'turn/start')?.params).toMatchObject({ clientUserMessageId: 'message-1', outputSchema: { type: 'object' }, threadId: 'owned-new' });
  });
  it('uses exact history if the terminal notification is missing', async () => {
    const f = fixture(); await ready(f); f.state.dropTerminal = true;
    await expect(f.adapter.runTurn(f.request, () => {})).resolves.toMatchObject({ status: 'completed', turnId: 'turn-1' });
    expect(f.state.starts).toBe(1);
  });
  it('never resends after turn/start timeout and strips raw error details', async () => {
    const f = fixture(); await ready(f);
    f.state.hook = (method) => { if (method === 'turn/start') throw Object.assign(new Error('secret token and private input'), { code: 'RPC_TIMEOUT', delivery: 'unknown' }); };
    const accepted = vi.fn();
    const error = await f.adapter.runTurn(f.request, accepted).catch((value: unknown) => value);
    expect(error).toMatchObject({ code: 'RPC_TIMEOUT', delivery: 'unknown', message: 'RPC_TIMEOUT' });
    expect(accepted).not.toHaveBeenCalled();
    expect(f.active().calls.filter((call) => call.method === 'turn/start')).toHaveLength(1);
  });
  it('transport loss after ACK stays unknown when history cannot be read', async () => {
    const f = fixture(); await ready(f);
    f.state.hook = (method, _params, rpc) => {
      if (method !== 'turn/start') return undefined;
      rpc.close(); return { value: { turn: { id: 'accepted-before-disconnect' } } };
    };
    const accepted = vi.fn();
    await expect(f.adapter.runTurn(f.request, accepted)).rejects.toMatchObject({ code: 'RPC_CLOSED', delivery: 'unknown' });
    expect(accepted).toHaveBeenCalledWith('accepted-before-disconnect');
    expect(f.active().calls.filter((call) => call.method === 'turn/start')).toHaveLength(1);
  });
  it('a failed ACK persistence callback remains unknown and does not start another turn', async () => {
    const f = fixture(); await ready(f);
    await expect(f.adapter.runTurn(f.request, () => { throw new Error('private database detail'); })).rejects.toMatchObject({ code: 'CODEX_OPERATION_FAILED', delivery: 'unknown' });
    expect(f.state.starts).toBe(1);
  });
  it.each(['interrupted','failed','completed','inProgress'])('reads only known unsuccessful %s turns without a writer',async status=>{
    const f=fixture();await f.adapter.start();
    f.state.hook=method=>method==='thread/read'?{value:{thread:{id:'owned-old',originator:'mac_butler_orchestration'}}}:undefined;
    f.state.turns=[{id:'exact',status}];f.state.items=[];
    const result=await f.adapter.readFailedTurn('owned-old','exact');
    if(status==='failed'||status==='interrupted')expect(result).toEqual({threadId:'owned-old',turnId:'exact',status,text:null});
    else expect(result).toBeNull();
    expect(f.active().calls.some(c=>c.method==='thread/resume'||c.method==='turn/start')).toBe(false);
  });
  it('matches a unique userMessage.clientId across pages instead of guessing the latest turn', async () => {
    const f = fixture(); await f.adapter.start();
    f.state.turns = [{ id: 'old-exact', status: 'completed' }, { id: 'new-unrelated', status: 'inProgress' }];
    f.state.items = [{ turnId: 'old-exact', item: { type: 'userMessage', clientId: 'message-exact' } }, { turnId: 'old-exact', item: { type: 'agentMessage', phase: 'final_answer', text: 'old exact answer' } }];
    f.state.hook = (method, params) => method === 'thread/items/list' && !params.turnId ? { value: params.cursor
      ? { data: f.state.items, nextCursor: null }
      : { data: [{ turnId: 'new-unrelated', item: { type: 'userMessage', clientId: 'different' } }], nextCursor: 'second' } } : undefined;
    await expect(f.adapter.reconcile('owned-old', 'message-exact', null)).resolves.toMatchObject({ kind: 'terminal', result: { turnId: 'old-exact', text: 'old exact answer' } });
    expect(f.state.starts).toBe(0);
  });
  it.each([0, 2])('preserves unknown when client ID has %i exact matches', async (count) => {
    const f = fixture(); await f.adapter.start();
    f.state.turns = [{ id: 'latest', status: 'completed' }];
    f.state.items = Array.from({ length: count }, (_, n) => ({ turnId: `candidate-${n}`, item: { type: 'userMessage', clientId: 'message-exact' } }));
    await expect(f.adapter.reconcile('owned-old', 'message-exact', null)).resolves.toEqual({ kind: count ? 'ambiguous' : 'not_found' });
    expect(f.state.starts).toBe(0);
  });
  it.each(['inProgress', 'interrupted', 'failed'])('recognizes exact %s history without resubmission', async (status) => {
    const f = fixture(); await f.adapter.start(); f.state.turns = [{ id: 'exact', status }];
    await expect(f.adapter.reconcile('owned-old', 'message', 'exact')).resolves.toMatchObject(status === 'inProgress'
      ? { kind: 'running', turnId: 'exact' } : { kind: 'terminal', result: { status, text: null } });
    expect(f.state.starts).toBe(0);
  });
  it('does not match the latest turn when an explicit turn ID is absent', async () => {
    const f = fixture(); await f.adapter.start(); f.state.turns = [{ id: 'newest', status: 'completed' }];
    await expect(f.adapter.reconcile('owned-old', 'message', 'missing')).resolves.toEqual({ kind: 'not_found' });
  });
  it('keeps a nonterminal turn unknown after missing events', async () => {
    const f = fixture(); await ready(f); f.state.dropTerminal = true;
    f.state.hook = (method) => method === 'thread/turns/list' ? { value: { data: [{ id: 'turn-1', status: 'inProgress' }], nextCursor: null } } : undefined;
    await expect(f.adapter.runTurn(f.request, () => {})).rejects.toMatchObject({ code: 'RPC_EVENT_TIMEOUT', delivery: 'unknown' });
    expect(f.state.starts).toBe(1);
  });
  it('rejects items from another turn and duplicate final answers', async () => {
    const f = fixture(); await ready(f);
    f.state.hook = (method) => method === 'thread/items/list' ? { value: { data: [{ turnId: 'other', item: { type: 'agentMessage', phase: 'final_answer', text: 'wrong' } }], nextCursor: null } } : undefined;
    await expect(f.adapter.runTurn(f.request, () => {})).rejects.toMatchObject({ code: 'CODEX_ITEM_TURN_MISMATCH', delivery: 'unknown' });
    f.state.hook = (method, params) => method === 'thread/items/list' ? { value: { data: [1, 2].map(() => ({ turnId: params.turnId, item: { type: 'agentMessage', phase: 'final_answer', text: 'duplicate' } })), nextCursor: null } } : undefined;
    await expect(f.adapter.runTurn({ ...f.request, clientMessageId: 'another' }, () => {})).rejects.toMatchObject({ code: 'CODEX_FINAL_ANSWER_AMBIGUOUS' });
  });
  it('bounds history pagination and rejects repeated cursors', async () => {
    const f = fixture(); await f.adapter.start();
    f.state.hook = (method) => method === 'thread/items/list' ? { value: { data: [], nextCursor: 'repeat' } } : undefined;
    await expect(f.adapter.reconcile('owned-old', 'message', null)).rejects.toMatchObject({ code: 'CODEX_HISTORY_CURSOR_INVALID', delivery: 'unknown' });
    expect(f.active().calls.filter((call) => call.method === 'thread/items/list')).toHaveLength(2);
  });
  it('enforces the total page bound even with fresh cursors', async () => {
    const f = fixture(); await f.adapter.start(); let page = 0;
    f.state.hook = (method) => method === 'thread/items/list' ? { value: { data: [], nextCursor: `page-${++page}` } } : undefined;
    await expect(f.adapter.reconcile('owned-old', 'message', null)).rejects.toMatchObject({ code: 'CODEX_HISTORY_LIMIT' });
    expect(page).toBe(20);
  });
  it('refuses a second concurrent turn while acceptance is being persisted', async () => {
    const f = fixture(); await ready(f); let release!: () => void; let ack!: () => void;
    const accepted = new Promise<void>((resolve) => { ack = resolve; });
    const running = f.adapter.runTurn(f.request, async () => { ack(); await new Promise<void>((resolve) => { release = resolve; }); });
    await accepted;
    await expect(f.adapter.runTurn(f.request, () => {})).rejects.toMatchObject({ code: 'CODEX_TURN_ALREADY_ACTIVE' });
    release(); await running; expect(f.state.starts).toBe(1);
  });
  it('only sends an interrupt for the explicit owned thread and turn', async () => {
    const f = fixture(); await ready(f); await f.adapter.interrupt('owned-new', 'target-turn');
    expect(f.active().calls.at(-1)).toEqual({ method: 'turn/interrupt', params: { threadId: 'owned-new', turnId: 'target-turn' } });
  });
});

describe('OwnedCodexAdapter bounded lifecycle observer', () => {
  it('releases only the acknowledged turn events, retaining receipt timestamps before ACK', async () => {
    const observed: unknown[] = []; let acknowledged = false;
    const f = fixture('worker', { onLifecycle: (event) => { expect(acknowledged).toBe(true); observed.push(event); } });
    await ready(f);
    f.active().emit('turn/started', { threadId: 'owned-new', turn: { id: 'outside-request', status: 'inProgress' } });
    const before = performance.now();
    await f.adapter.runTurn(f.request, () => { acknowledged = true; });
    expect(observed).toHaveLength(2);
    expect(observed).toMatchObject([{ type: 'turn.started', threadId: 'owned-new', turnId: 'turn-1', status: 'inProgress' }, { type: 'turn.completed', turnId: 'turn-1', status: 'completed' }]);
    for (const value of observed) {
      const event = object(value);
      expect(Object.keys(event).sort()).toEqual(['at', 'monotonicMs', 'status', 'threadId', 'turnId', 'type']);
      expect(event.at).toEqual(expect.any(Number)); expect(event.monotonicMs).toBeGreaterThanOrEqual(before);
    }
  });
  it('filters foreign threads and non-ACK turn IDs, and deduplicates repeated lifecycle notifications', async () => {
    const observed: unknown[] = [];
    const f = fixture('worker', { onLifecycle: (event) => { observed.push(event); } }); await ready(f);
    f.state.hook = (method, params, rpc) => {
      if (method !== 'turn/start') return undefined;
      rpc.emit('turn/started', { threadId: 'daily-thread', turn: { id: 'turn-1', status: 'inProgress' } });
      rpc.emit('turn/started', { threadId: params.threadId, turn: { id: 'wrong-turn', status: 'inProgress' } });
      rpc.emit('turn/started', { threadId: params.threadId, turn: { id: 'turn-1', status: 'inProgress' } });
      rpc.emit('turn/started', { threadId: params.threadId, turn: { id: 'turn-1', status: 'inProgress' } });
      return undefined;
    };
    await f.adapter.runTurn(f.request, () => {});
    expect(observed).toHaveLength(2);
    expect(observed.every((value) => object(value).turnId === 'turn-1' && object(value).threadId === 'owned-new')).toBe(true);
  });
  it('observer throws or mutation do not affect the final result', async () => {
    const f = fixture('worker', { onLifecycle: (event) => { event.turnId = 'mutated'; throw new Error('observer-only'); } });
    await ready(f);
    await expect(f.adapter.runTurn(f.request, () => {})).resolves.toMatchObject({ status: 'completed', turnId: 'turn-1' });
  });
  it('does not manufacture completion telemetry from history reconciliation', async () => {
    const observed: unknown[] = [];
    const f = fixture('worker', { onLifecycle: (event) => { observed.push(event); } }); await ready(f); f.state.dropTerminal = true;
    await f.adapter.runTurn(f.request, () => {});
    expect(observed).toHaveLength(1); expect(observed[0]).toMatchObject({ type: 'turn.started' });
  });
});

describe('OwnedCodexAdapter action restrictions', () => {
  it.each(['commandExecution', 'fileChange', 'webSearch', 'collabAgentToolCall', 'unknownFutureTool'])('stops only the owned process on unexpected %s events', async (type) => {
    const f = fixture(); await ready(f);
    f.state.hook = (method, params, rpc) => {
      if (method !== 'turn/start') return undefined;
      rpc.emit('item/started', { threadId: params.threadId, turnId: 'turn-1', item: { type } });
      return { value: { turn: { id: 'turn-1' } } };
    };
    await expect(f.adapter.runTurn(f.request, () => {})).rejects.toMatchObject({ code: 'CODEX_UNEXPECTED_ACTION_ITEM', delivery: 'unknown' });
    expect(f.processes.at(-1)?.stops).toBe(1);
  });
  it('worker rejects MCP calls even if their server name is familiar', async () => {
    const f = fixture(); await ready(f);
    f.state.hook = (method, params) => method === 'thread/items/list' ? { value: { data: [{ turnId: params.turnId, item: { type: 'mcpToolCall', server: 'butler_orchestrator', tool: 'delegate' } }], nextCursor: null } } : undefined;
    await expect(f.adapter.runTurn(f.request, () => {})).rejects.toMatchObject({ code: 'CODEX_UNEXPECTED_ACTION_ITEM' });
  });
  it('main accepts only its exact MCP server and allowlisted tool names', async () => {
    const f = fixture('main'); await ready(f);
    await f.adapter.runTurn(f.request, () => {});
    f.state.items.push({ turnId: 'turn-1', item: { type: 'mcpToolCall', server: 'butler_orchestrator', tool: 'delegate' } });
    await expect(f.adapter.reconcile('owned-new', 'message-1', 'turn-1')).resolves.toMatchObject({ kind: 'terminal' });
    f.state.items.push({ turnId: 'turn-1', item: { type: 'mcpToolCall', server: 'other', tool: 'delegate' } });
    await expect(f.adapter.reconcile('owned-new', 'message-1', 'turn-1')).rejects.toMatchObject({ code: 'CODEX_UNEXPECTED_ACTION_ITEM' });
  });
});

function wire() {
  const input = new PassThrough(); const frames: Row[] = [];
  const output = new Writable({ write(chunk, _encoding, callback) { frames.push(JSON.parse(chunk.toString()) as Row); callback(); } });
  const rpc = new StdioRpcClient({ input, output, timeoutMs: 15 });
  cleanups.push(() => { rpc.close(); input.destroy(); output.destroy(); });
  const send = (message: Row) => input.write(`${JSON.stringify(message)}\n`);
  return { input, output, frames, rpc, send };
}
describe('typed stdio RPC boundary', () => {
  it('correlates out-of-order responses and ignores late unknown responses', async () => {
    const f = wire(); const a = f.rpc.request('a'); const b = f.rpc.request('b');
    f.send({ id: f.frames[1].id, result: 2 }); f.send({ id: 'late', result: 'ignored' }); f.send({ id: f.frames[0].id, result: 1 });
    expect(await Promise.all([a, b])).toEqual([1, 2]);
  });
  it('retains pre-ACK events and does not allow observers to mutate stored evidence', async () => {
    const f = wire(); f.rpc.onEvent((event) => { object(event.params).value = 'changed'; });
    f.send({ method: 'turn/completed', params: { value: 'original' } });
    await expect(f.rpc.waitForEvent((event) => event.method === 'turn/completed')).resolves.toMatchObject({ params: { value: 'original' } });
  });
  it('rejects server approval requests rather than approving them', () => {
    const f = wire(); f.send({ id: 'approval', method: 'item/commandExecution/requestApproval', params: { secret: 'do-not-echo' } });
    expect(f.frames).toEqual([{ id: 'approval', error: { code: -32601, message: 'Server requests are not enabled.' } }]);
  });
  it('request timeout has unknown delivery, leaves no retry and ignores a late response', async () => {
    const f = wire(); const pending = f.rpc.request('turn/start');
    await expect(pending).rejects.toMatchObject({ code: 'RPC_TIMEOUT', delivery: 'unknown' });
    expect(f.frames).toHaveLength(1); f.send({ id: f.frames[0].id, result: 'late' });
  });
  it('EOF rejects inflight requests as unknown and future requests as not-sent', async () => {
    const f = wire(); const pending = f.rpc.request('turn/start'); f.input.end();
    await expect(pending).rejects.toMatchObject({ code: 'RPC_CLOSED', delivery: 'unknown' });
    await expect(f.rpc.request('turn/start')).rejects.toMatchObject({ code: 'RPC_CLOSED', delivery: 'not-sent' });
    expect(f.frames).toHaveLength(1);
  });
  it('remote errors expose only the numeric code and no server text or data', async () => {
    const f = wire(); const pending = f.rpc.request('turn/start');
    f.send({ id: f.frames[0].id, error: { code: -32000, message: 'private token', data: 'private configuration' } });
    const error = await pending.catch((value: unknown) => value);
    expect(error).toMatchObject({ code: 'RPC_REMOTE_ERROR', rpcCode: -32000 });
    expect(JSON.stringify(error)).not.toContain('private'); expect((error as Error).message).not.toContain('private');
  });
  it.each([
    ['thread/resume','native-A','native-A',-32600,'CODEX_THREAD_WRITER_BUSY'],
    ['thread/resume','native-A','native-B',-32600,'RPC_REMOTE_ERROR'],
    ['thread/resume','native-A','native-A',-32000,'RPC_REMOTE_ERROR'],
    ['turn/start','native-A','native-A',-32600,'RPC_REMOTE_ERROR'],
  ] as const)('classifies only the exact native writer rejection (%s, %s, %s, %s)',async(method,id,reported,code,expected)=>{
    const f=wire(),pending=f.rpc.request(method,{threadId:id});
    f.send({id:f.frames[0].id,error:{code,message:'thread '+reported+' already has an active writer'}});
    const error=await pending.catch(e=>e);
    expect(error).toMatchObject({code:expected,rpcCode:code});expect(JSON.stringify(error)).not.toContain(reported);
  });
  it.each(['invalid json\n', '{"id":"bad","result":1,"error":{}}\n'])('fails malformed protocol frames closed', async (text) => {
    const f = wire(); const pending = f.rpc.request('request'); f.input.write(text);
    await expect(pending).rejects.toMatchObject({ code: 'RPC_PROTOCOL_ERROR' });
  });
  it('rejects oversized output before sending', async () => {
    const f = wire(); await expect(f.rpc.request('turn/start', { text: 'x'.repeat(1024 * 1024) })).rejects.toMatchObject({ code: 'RPC_LIMIT', delivery: 'not-sent' });
    expect(f.frames).toHaveLength(0);
  });
  it('decodes UTF-8 split across input chunks without corrupting a result', async () => {
    const f = wire(); const pending = f.rpc.request('request');
    const frame = Buffer.from(`${JSON.stringify({ id: f.frames[0].id, result: '中文' })}\n`);
    for (const byte of frame) f.input.write(Buffer.from([byte]));
    await expect(pending).resolves.toBe('中文');
  });
});


it('retries failed owned teardown and permits exact usage only after cleanup succeeds',async()=>{
 const f=fixture();let stops=0;
 const usageReader=vi.fn().mockResolvedValue({status:'observed'});
 const adapter=new OwnedCodexAdapter(f.opts,{usageReader,processFactory:async launch=>{
  const c=await f.processFactory(launch);
  if(f.launches.length===2)return {...c,stop:async()=>{if(++stops===1)throw Error('temporary stop failure');await c.stop();}};
  return c;
 }});
 await adapter.start();await adapter.createThread();
 await expect(adapter.close()).rejects.toMatchObject({code:'CODEX_PROCESS_CLEANUP_FAILED'});
 expect(await adapter.readUsage('owned-new','turn')).toMatchObject({reasonCode:'CODEX_USAGE_CLEANUP_INCOMPLETE'});
 await adapter.close();await adapter.close();expect(stops).toBe(2);
 await adapter.readUsage('owned-new','turn');expect(usageReader).toHaveBeenCalledTimes(1);
});
