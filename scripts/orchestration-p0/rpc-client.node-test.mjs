import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough, Writable } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { StdioRpcClient } from './rpc-client.mjs';

function harness(t, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames = [];
  let pending = '';
  output.on('data', chunk => {
    pending += chunk.toString();
    let boundary;
    while ((boundary = pending.indexOf('\n')) >= 0) {
      frames.push(JSON.parse(pending.slice(0, boundary)));
      pending = pending.slice(boundary + 1);
    }
  });
  const client = new StdioRpcClient({ input, output, timeoutMs: 500, ...options });
  t.after(() => { client.close(); input.destroy(); output.destroy(); });
  const receive = value => input.write(`${JSON.stringify(value)}\n`);
  return { client, input, output, frames, receive };
}

test('correlates out-of-order responses and omits the jsonrpc field', async t => {
  const { client, frames, receive } = harness(t);
  const first = client.request('first', { value: 1 });
  const second = client.request('second', { value: 2 });
  assert.equal(frames.length, 2);
  assert.equal(Object.hasOwn(frames[0], 'jsonrpc'), false);
  receive({ id: frames[1].id, result: 'second-result' });
  receive({ id: frames[0].id, result: 'first-result' });
  assert.deepEqual(await Promise.all([first, second]), ['first-result', 'second-result']);
});

test('finds an event that arrived before the RPC response and respects cursors', async t => {
  const { client, frames, receive } = harness(t);
  receive({ method: 'old', params: { turnId: 'old' } });
  const before = client.cursor;
  const request = client.request('turn/start');
  receive({ method: 'turn/completed', params: { turnId: 'turn-1' } });
  receive({ id: frames[0].id, result: { turnId: 'turn-1' } });
  await request;
  const event = await client.waitForEvent(value => value.method === 'turn/completed', { after: before });
  assert.deepEqual(event, { method: 'turn/completed', params: { turnId: 'turn-1' }, sequence: 2 });
  assert.equal(client.cursor, 2);
});

test('resolves parallel waiters independently and isolates observer mutations', async t => {
  const { client, receive } = harness(t);
  const seen = [];
  const unsubscribe = client.onEvent(event => { event.params.changed = true; seen.push(event); throw Error('private observer error'); });
  const first = client.waitForEvent(event => event.params.id === 1);
  const second = client.waitForEvent(event => event.params.id === 2);
  const same = client.waitForEvent(event => event.params.id === 1);
  receive({ method: 'done', params: { id: 1 } });
  assert.equal((await first).params.changed, undefined);
  assert.equal((await same).sequence, 1);
  unsubscribe();
  receive({ method: 'done', params: { id: 2 } });
  assert.equal((await second).sequence, 2);
  assert.equal(seen.length, 1);
  assert.equal((await client.waitForEvent(event => event.params.id === 1)).params.changed, undefined);
});

test('rejects all pending requests and event waits immediately on EOF without resending', async t => {
  const { client, input, frames } = harness(t);
  const request = assert.rejects(client.request('mutate'), { code: 'RPC_CLOSED', delivery: 'unknown' });
  const waiter = assert.rejects(client.waitForEvent(() => false), { code: 'RPC_CLOSED' });
  input.end();
  await Promise.all([request, waiter]);
  await assert.rejects(client.request('again'), { code: 'RPC_CLOSED', delivery: 'not-sent' });
  assert.equal(frames.length, 1);
});

test('request timeout is unknown, never retries, and safely ignores a late response', async t => {
  const { client, frames, receive } = harness(t);
  await assert.rejects(client.request('mutate', {}, { timeoutMs: 15 }), error => {
    assert.equal(error.code, 'RPC_TIMEOUT');
    assert.equal(error.delivery, 'unknown');
    return true;
  });
  receive({ id: frames[0].id, result: 'late' });
  const next = client.request('read');
  receive({ id: frames[1].id, result: 'ok' });
  assert.equal(await next, 'ok');
  assert.deepEqual(frames.map(frame => frame.method), ['mutate', 'read']);
});

test('event wait timeout and throwing predicates do not break other waits', async t => {
  const { client, receive } = harness(t);
  await assert.rejects(client.waitForEvent(() => false, { timeoutMs: 15 }), { code: 'RPC_EVENT_TIMEOUT' });
  const failing = assert.rejects(client.waitForEvent(() => { throw Error('sensitive predicate'); }), error => {
    assert.equal(error.code, 'RPC_PREDICATE_ERROR');
    assert.doesNotMatch(error.message, /sensitive/);
    return true;
  });
  const good = client.waitForEvent(event => event.method === 'done');
  receive({ method: 'done' });
  await failing;
  assert.equal((await good).sequence, 1);
});

test('denies server requests by default and never emits them as events', async t => {
  const { client, receive, frames } = harness(t);
  const events = [];
  client.onEvent(event => events.push(event));
  receive({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { command: 'private command' } });
  assert.deepEqual(frames, [{ id: 'approval-1', error: { code: -32601, message: 'Server requests are not enabled.' } }]);
  assert.equal(client.cursor, 0);
  assert.deepEqual(events, []);
});

test('supports an explicit handler and sanitizes handler and remote errors', async t => {
  const { client, receive, frames } = harness(t, {
    onRequest: async method => {
      if (method === 'safe') return { content: 'allowed' };
      throw Error('sk-private-secret');
    },
  });
  receive({ id: 7, method: 'safe', params: {} });
  receive({ id: 8, method: 'unsafe', params: {} });
  await tick();
  assert.deepEqual(frames.find(frame => frame.id === 7), { id: 7, result: { content: 'allowed' } });
  assert.equal(frames.find(frame => frame.id === 8).error.code, -32603);
  assert.doesNotMatch(JSON.stringify(frames), /private-secret/);
  const request = client.request('check');
  receive({ id: frames.at(-1).id, error: { code: -32001, message: 'private native output', data: 'sk-private-secret' } });
  await assert.rejects(request, error => {
    assert.equal(error.code, 'RPC_REMOTE_ERROR');
    assert.equal(error.rpcCode, -32001);
    assert.doesNotMatch(error.message, /private/);
    assert.equal(error.cause, undefined);
    return true;
  });
});

test('sanitizes stream errors and rejects pending work', async t => {
  const { client, input } = harness(t);
  const pending = assert.rejects(client.request('read'), error => {
    assert.equal(error.code, 'RPC_TRANSPORT_ERROR');
    assert.doesNotMatch(error.message, /sk-private/);
    assert.equal(error.cause, undefined);
    return true;
  });
  input.destroy(Error('sk-private transport output'));
  await pending;
});

test('rejects oversized unfinished input before a newline and does not leak its contents', async t => {
  const { client, input, frames } = harness(t);
  const pending = assert.rejects(client.request('read'), { code: 'RPC_LIMIT' });
  input.write('x'.repeat(1024 * 1024));
  input.write('private-overflow');
  await pending;
  assert.equal(frames.length, 1);
  await assert.rejects(client.request('after-close'), { code: 'RPC_CLOSED' });
});

test('handles fragmented UTF-8 and many valid frames in one large chunk', async t => {
  const { client, input } = harness(t);
  const encoded = Buffer.from(`${JSON.stringify({ method: 'done', params: { text: '中文' } })}\n`);
  const split = encoded.indexOf(Buffer.from('中')) + 1;
  input.write(encoded.subarray(0, split));
  input.write(encoded.subarray(split));
  assert.equal((await client.waitForEvent(event => event.method === 'done')).params.text, '中文');
  const lines = Array.from({ length: 300 }, (_, index) => JSON.stringify({ method: 'bulk', params: { index, text: 'x'.repeat(4096) } })).join('\n') + '\n';
  assert.ok(Buffer.byteLength(lines) > 1024 * 1024);
  input.write(lines);
  assert.equal(client.cursor, 301);
  assert.equal((await client.waitForEvent(event => event.params?.index === 299)).sequence, 301);
  await assert.rejects(client.waitForEvent(event => event.method === 'done', { timeoutMs: 15 }), { code: 'RPC_EVENT_TIMEOUT' });
});

test('bounds retained event bytes as well as event count', async t => {
  const { client, receive } = harness(t);
  for (let index = 0; index < 5; index++) receive({ method: 'large', params: { index, text: 'x'.repeat(600000) } });
  assert.equal((await client.waitForEvent(event => event.params.index === 4)).sequence, 5);
  await assert.rejects(client.waitForEvent(event => event.params.index === 0, { timeoutMs: 15 }), { code: 'RPC_EVENT_TIMEOUT' });
});

test('malformed input rejects pending work without echoing raw stdout', async t => {
  const { client, input } = harness(t);
  const pending = assert.rejects(client.request('read'), error => {
    assert.equal(error.code, 'RPC_PROTOCOL_ERROR');
    assert.doesNotMatch(error.message, /private-native-output/);
    return true;
  });
  input.write('private-native-output\n');
  await pending;
});

test('bounds unflushed output and rejects an unsent request', async t => {
  const input = new PassThrough();
  const output = new Writable({ write(_chunk, _encoding, _callback) {} });
  const client = new StdioRpcClient({ input, output });
  t.after(() => { client.close(); input.destroy(); output.destroy(); });
  client.notify('one', { text: 'x'.repeat(700000) });
  client.notify('two', { text: 'x'.repeat(700000) });
  await assert.rejects(client.request('three', { text: 'x'.repeat(700000) }), { code: 'RPC_LIMIT', delivery: 'not-sent' });
});

test('absorbs the stream error emitted after a failed write callback', async t => {
  const input = new PassThrough();
  const output = new Writable({ write(_chunk, _encoding, callback) { callback(Error('private EPIPE')); } });
  const client = new StdioRpcClient({ input, output });
  t.after(() => { client.close(); input.destroy(); output.destroy(); });
  await assert.rejects(client.request('write'), error => {
    assert.equal(error.code, 'RPC_TRANSPORT_ERROR');
    assert.equal(error.delivery, 'unknown');
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  await tick();
  assert.equal(output.closed, true);
});

test('close is idempotent, rejects waiters, and does not close caller-owned streams', async t => {
  const { client, input, output } = harness(t);
  const pending = assert.rejects(client.waitForEvent(() => false), { code: 'RPC_CLOSED' });
  client.close();
  client.close();
  await pending;
  assert.equal(input.destroyed, false);
  assert.equal(output.destroyed, false);
});
