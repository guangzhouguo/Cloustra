import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createP4FaultGate, holdGenuineResult } from '../scripts/orchestration-p4-faults.js';
import { StdioRpcClient } from '../src/server/orchestration/rpc-client.js';
import type { AgentAdapter, TurnResult } from '../src/server/orchestration/types.js';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function wire(mode: Parameters<typeof createP4FaultGate>[0]['mode']) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-p4-fault-gate-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const input = new PassThrough(); const calls: { method: string; params?: unknown }[] = [];
  const response = { turn: { id: 'genuine-turn', status: 'inProgress', untouched: { nested: true } } };
  const output = new Writable({ write(bytes, _encoding, callback) {
    const message = JSON.parse(bytes.toString()); calls.push(message);
    input.write(JSON.stringify({ id: message.id, result: message.method === 'turn/start' ? response : { original: 'unmodified' } }) + '\n');
    callback();
  } });
  const rpc = new StdioRpcClient({ input, output, timeoutMs: 100 });
  const signalOwned = vi.fn();
  const gate = createP4FaultGate({ mode, evidencePath: join(directory, 'fault.json'), processFactory: async () => ({ rpc,
    stop: async () => { rpc.close(); input.destroy(); output.destroy(); }, ownedProcess: { pid: 123, auditPath: 'test-only', signalOwned } }) });
  const connection = await gate.processFactory({ codexBin: '/test-only', workspace: directory, diagnosticsDir: directory, overrides: {}, rpcTimeoutMs: 100 });
  cleanups.push(() => connection.stop());
  const send = (method: string, turnId = 'genuine-turn', status = 'inProgress') => input.write(JSON.stringify({ method, params: { threadId: 'genuine-thread', turn: { id: turnId, status } } }) + '\n');
  return { directory, gate, connection, calls, send, signalOwned, response };
}
const params = { threadId: 'genuine-thread', clientUserMessageId: 'client-exact', input: [{ type: 'text', text: 'synthetic' }] };

describe('explicit P4 fault injection preserves genuine protocol values', () => {
  it('withholds an actual ACK until the exact genuine terminal, then disconnects without resending', async () => {
    const f = await wire('lost_ack'); let returned = false;
    const result = f.connection.rpc.request('turn/start', params).finally(() => { returned = true; });
    const assertion = expect(result).rejects.toMatchObject({ code: 'RPC_CLOSED', delivery: 'unknown' });
    await Promise.resolve(); await Promise.resolve();
    f.send('turn/completed', 'unrelated-turn', 'completed');
    expect(returned).toBe(false); expect(f.gate.snapshot().reached).toBe(false);
    f.send('turn/completed', 'genuine-turn', 'completed');
    await assertion;
    expect(f.calls.filter(call => call.method === 'turn/start')).toHaveLength(1);
    expect(f.gate.snapshot()).toMatchObject({ reached: true, acknowledgementsObserved: 1, turnId: 'genuine-turn' });
  });
  it('drops only the bound terminal from both observers and retained-event waits', async () => {
    const f = await wire('drop_terminal'); const observed: string[] = [];
    f.connection.rpc.onEvent(event => observed.push(event.method));
    expect(await f.connection.rpc.request('turn/start', params)).toEqual(f.response);
    f.send('turn/started'); f.send('turn/completed', 'genuine-turn', 'completed');
    await expect(f.connection.rpc.waitForEvent(event => event.method === 'turn/completed', { timeoutMs: 5 })).rejects.toMatchObject({ code: 'RPC_EVENT_TIMEOUT' });
    expect(observed).toEqual(['turn/started']);
    expect(await f.connection.rpc.request('thread/turns/list', { threadId: 'genuine-thread' })).toEqual({ original: 'unmodified' });
    expect(f.gate.snapshot().reached).toBe(true);
  });
  it.each(['interrupt', 'kill_execution'] as const)('injects %s only after a real bound started event', async mode => {
    const f = await wire(mode);
    await f.connection.rpc.request('turn/start', params);
    f.send('turn/started', 'unrelated-turn');
    expect(f.gate.snapshot().reached).toBe(false);
    f.send('turn/started'); await Promise.resolve(); await Promise.resolve();
    expect(f.gate.snapshot().reached).toBe(true);
    if (mode === 'interrupt') expect(f.calls.filter(call => call.method === 'turn/interrupt')).toEqual([
      expect.objectContaining({ params: { threadId: 'genuine-thread', turnId: 'genuine-turn' } }),
    ]);
    else expect(f.signalOwned).toHaveBeenCalledExactlyOnceWith('SIGKILL');
  });
  it('holds a genuine validated result before returning it to the caller', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'butler-p4-result-gate-'));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const result: TurnResult = { threadId: 'thread', turnId: 'turn', status: 'completed', text: 'real fixture result' };
    const adapter: AgentAdapter = { start: async () => {}, createThread: async () => 'thread', resumeThread: async () => {}, reconcile: async () => ({ kind: 'not_found' }), interrupt: async () => {}, close: async () => {},
      runTurn: async (_request, accepted) => { await accepted('turn'); return result; } };
    const onHeld = vi.fn(); const onAccepted = vi.fn();
    const wrapped = holdGenuineResult(adapter, { evidencePath: join(directory, 'held.json'), onHeld });
    let returned = false;
    const pending = wrapped.runTurn({ commandId: 'command', threadId: 'thread', clientMessageId: 'client', input: 'synthetic' }, onAccepted).finally(() => { returned = true; });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'RPC_CLOSED' });
    for (let n = 0; n < 5; n++) await Promise.resolve();
    expect(onAccepted).toHaveBeenCalledExactlyOnceWith('turn'); expect(onHeld).toHaveBeenCalledExactlyOnceWith(result); expect(returned).toBe(false);
    expect(JSON.parse(readFileSync(join(directory, 'held.json'), 'utf8'))).toMatchObject({ type: 'genuine.result.held', status: 'completed', turnId: 'turn' });
    await wrapped.close(); await assertion;
  });
});
