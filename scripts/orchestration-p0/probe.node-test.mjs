import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertOwnedThread, childEnvironment, isAllowedItem, itemsForTurn,
  resultObject, summarizeEvent, validateMcpInventory,
} from './probe.mjs';

const owned = new Set(['thread-owned']);
const probeServer = () => ({
  name: 'p0_probe', runtimeStatus: 'connected',
  tools: { echo_nonce: {}, wait_probe: {} },
});
const inventory = (...servers) => ({ data: servers, nextCursor: null });
const finalMessage = (value, phase = 'final_answer') => ({
  type: 'agentMessage', phase, text: JSON.stringify(value),
});
const expected = { phase: 'mcp', nonce: 'nonce-1', proof: 'fixture-proof-1' };
const validateResult = items => resultObject({ items }, expected.phase, expected.nonce, expected.proof);

test('child environment preserves explicit runtime settings without forwarding secrets or injection settings', () => {
  const settings = {
    HOME: '/synthetic/home', USER: 'probe-user', LOGNAME: 'probe-user', PATH: '/synthetic/bin',
    TMPDIR: '/synthetic/tmp', LANG: 'en_US.UTF-8', LC_CTYPE: 'UTF-8', SHELL: '/bin/zsh',
    __CF_USER_TEXT_ENCODING: 'synthetic-encoding', SSL_CERT_FILE: '/synthetic/ca.pem',
    HTTPS_PROXY: 'http://synthetic-proxy:8080', http_proxy: 'http://synthetic-proxy:8080',
    ALL_PROXY: 'http://synthetic-proxy:8080', NO_PROXY: 'localhost',
  };
  const source = {
    ...settings, OPENAI_API_KEY: 'synthetic-secret', AWS_SECRET_ACCESS_KEY: 'synthetic-secret',
    GITHUB_TOKEN: 'synthetic-secret', CODEX_HOME: '/synthetic/other-account',
    NODE_OPTIONS: '--require=/synthetic/injected.js', DYLD_INSERT_LIBRARIES: '/synthetic/injected.dylib',
    HTTP_PROXY_SECRET: 'synthetic-secret', CUSTOM_CONFIG: 'synthetic-secret', LC_ALL: undefined,
  };
  const snapshot = { ...source };
  assert.deepEqual(childEnvironment(source), settings);
  assert.deepEqual(source, snapshot);
  assert.deepEqual(childEnvironment({ OPENAI_API_KEY: 'synthetic-secret' }), {});
});

test('thread ownership permits only an exact owned string ID', () => {
  assert.doesNotThrow(() => assertOwnedThread('thread-owned', owned));
  for (const id of ['thread-foreign', 'thread-owned ', '', null, undefined, 7, ['thread-owned'], { toString: () => 'thread-owned' }]) {
    assert.throws(() => assertOwnedThread(id, owned), /UNOWNED_THREAD/);
  }
});

test('MCP inventory accepts only the connected fixture and inert disabled servers', () => {
  assert.doesNotThrow(() => validateMcpInventory(inventory(probeServer())));
  assert.doesNotThrow(() => validateMcpInventory(inventory(
    { name: 'disabled-private-server', runtimeStatus: 'disabled', tools: {} }, probeServer(),
  )));
});

test('MCP inventory refuses partial or missing inventory evidence', () => {
  for (const value of [{ data: [probeServer()], nextCursor: 'next-page' }, { data: {} }, {}]) {
    assert.throws(() => validateMcpInventory(value), /MCP_INVENTORY_INCOMPLETE/);
  }
});

test('MCP inventory refuses extra, missing, disconnected, or misidentified active servers', () => {
  const cases = [
    inventory(),
    inventory({ ...probeServer(), name: 'unexpected-server' }),
    inventory({ ...probeServer(), runtimeStatus: 'connecting' }),
    inventory({ ...probeServer(), runtimeStatus: undefined }),
    inventory(probeServer(), { name: 'extra-server', runtimeStatus: 'connected', tools: {} }),
    inventory(probeServer(), probeServer()),
  ];
  for (const value of cases) {
    assert.throws(() => validateMcpInventory(value), /UNEXPECTED_ACTIVE_MCP_SERVERS/);
  }
});

test('MCP inventory refuses tools exposed by a disabled server', () => {
  assert.throws(() => validateMcpInventory(inventory(
    probeServer(), { name: 'disabled-server', runtimeStatus: 'disabled', tools: { private_action: {} } },
  )), /DISABLED_MCP_HAS_TOOLS/);
});

test('MCP inventory requires exactly the fixture tools rather than matching name suffixes', () => {
  for (const tools of [
    {}, { echo_nonce: {} }, { echo_nonce: {}, wait_probe: {}, extra_action: {} },
    { dangerous_echo_nonce: {}, dangerous_wait_probe: {} },
  ]) {
    assert.throws(() => validateMcpInventory(inventory({ ...probeServer(), tools })), /MCP_TOOLS_NOT_DISCOVERED/);
  }
});

test('turn items unwrap only a complete page bound to the requested turn', () => {
  const messages = [
    { type: 'userMessage', content: [{ type: 'text', text: 'synthetic input' }] },
    finalMessage(expected),
  ];
  assert.deepEqual(itemsForTurn({
    data: messages.map(item => ({ turnId: 'turn-owned', item })), nextCursor: null,
  }, 'turn-owned'), messages);
});

test('turn items refuse mixed-turn or unbound evidence instead of selecting a plausible answer', () => {
  for (const data of [
    [{ turnId: 'turn-foreign', item: finalMessage(expected) }],
    [{ turnId: 'turn-owned', item: finalMessage(expected) }, { turnId: 'turn-foreign', item: finalMessage(expected) }],
    [{ item: finalMessage(expected) }],
    [finalMessage(expected)],
    [{ turnId: 'turn-owned', item: {} }],
    [{ turnId: 'turn-owned' }],
  ]) {
    assert.throws(() => itemsForTurn({ data, nextCursor: null }, 'turn-owned'), /ITEM_TURN_MISMATCH/);
  }
});

test('turn items refuse pagination or malformed response containers', () => {
  for (const response of [
    { data: [{ turnId: 'turn-owned', item: finalMessage(expected) }], nextCursor: 'more' },
    { data: {} }, {},
  ]) {
    assert.throws(() => itemsForTurn(response, 'turn-owned'), /ITEMS_RESPONSE_INCOMPLETE/);
  }
});

test('tool allowance binds both the fixture identity and the intended phase', () => {
  const echo = { type: 'mcpToolCall', server: 'p0_probe', tool: 'echo_nonce' };
  const wait = { type: 'mcpToolCall', server: 'p0_probe', tool: 'wait_probe' };
  assert.equal(isAllowedItem(echo, 'mcp_model_turn'), true);
  assert.equal(isAllowedItem(wait, 'interrupt'), true);
  assert.equal(isAllowedItem(wait, 'steer'), true);
  assert.equal(isAllowedItem(echo, 'steer'), false);
  assert.equal(isAllowedItem({ ...wait, server: 'other-server' }, 'steer'), false);
  assert.equal(isAllowedItem(echo, 'interrupt'), false);
  assert.equal(isAllowedItem(wait, 'mcp_model_turn'), false);
  for (const phase of ['structured_turn', 'host_wakeup', 'post_interrupt', 'initialize', undefined]) {
    assert.equal(isAllowedItem(echo, phase), false);
    assert.equal(isAllowedItem(wait, phase), false);
  }
  assert.equal(isAllowedItem({ ...echo, server: 'other-server' }, 'mcp_model_turn'), false);
  assert.equal(isAllowedItem({ ...echo, tool: 'extra_action' }, 'mcp_model_turn'), false);
  assert.equal(isAllowedItem({ ...echo, server: undefined }, 'mcp_model_turn'), false);
});

test('unexpected native actions and unknown item types are denied in every execution phase', () => {
  for (const phase of ['structured_turn', 'mcp_model_turn', 'host_wakeup', 'interrupt', 'post_interrupt', 'steer']) {
    for (const type of ['commandExecution', 'fileChange', 'webSearch', 'imageGeneration', 'collabAgentToolCall', 'futureUnknownAction']) {
      assert.equal(isAllowedItem({ type }, phase), false, `${type} must be denied in ${phase}`);
    }
    assert.equal(isAllowedItem(null, phase), false);
    assert.equal(isAllowedItem({}, phase), false);
  }
});

test('non-action message and reasoning items remain allowed', () => {
  for (const type of ['userMessage', 'agentMessage', 'plan', 'reasoning', 'contextCompaction']) {
    assert.equal(isAllowedItem({ type }, 'structured_turn'), true);
  }
});

test('result acceptance uses the unique final answer and ignores commentary lookalikes', () => {
  assert.doesNotThrow(() => validateResult([
    finalMessage({ ...expected, proof: 'wrong-commentary-proof' }, 'commentary'),
    { type: 'reasoning', text: 'synthetic reasoning' },
    finalMessage(expected),
  ]));
});

test('missing or duplicate final answers never count as accepted results', () => {
  for (const messages of [
    [], [finalMessage(expected, 'commentary')],
    [{ type: 'userMessage', phase: 'final_answer', text: JSON.stringify(expected) }],
    [finalMessage(expected), finalMessage(expected)],
  ]) {
    assert.throws(() => validateResult(messages), /FINAL_MESSAGE_MISSING_OR_AMBIGUOUS/);
  }
});

test('result acceptance refuses extra fields, non-object JSON, and malformed JSON', () => {
  for (const value of [null, [], 'synthetic text', 42, { ...expected, extra: true }, { phase: expected.phase, nonce: expected.nonce }]) {
    assert.throws(() => validateResult([finalMessage(value)]), /RESULT_SCHEMA_INVALID/);
  }
  assert.throws(() => validateResult([{ type: 'agentMessage', phase: 'final_answer', text: '{not-json' }]), SyntaxError);
});

test('result acceptance requires the exact phase, nonce, and independently recorded fixture proof', () => {
  for (const value of [
    { ...expected, phase: 'wakeup' }, { ...expected, nonce: 'other-turn-nonce' },
    { ...expected, proof: 'fabricated-proof' }, { ...expected, proof: null },
    { ...expected, nonce: 1 },
  ]) {
    assert.throws(() => validateResult([finalMessage(value)]), /RESULT_MISMATCH/);
  }
});

test('event summaries exclude other threads even if a secondary thread field looks owned', () => {
  for (const event of [
    { sequence: 1, method: 'turn/completed', params: { threadId: 'thread-foreign' } },
    { sequence: 2, method: 'turn/completed', params: { threadId: 'thread-foreign', thread: { id: 'thread-owned' } } },
    { sequence: 3, method: 'global/event', params: { secret: 'synthetic-secret' } },
  ]) {
    assert.equal(summarizeEvent(event, owned), null);
  }
});

test('event summaries preserve correlation and status while excluding prompt, tool arguments, and output', () => {
  const summary = summarizeEvent({
    sequence: 7, method: 'item/completed', params: {
      threadId: 'thread-owned', turnId: 'turn-owned', text: 'synthetic-private-prompt',
      item: {
        type: 'mcpToolCall', status: 'completed', tool: 'echo_nonce',
        arguments: { secret: 'synthetic-secret' }, result: { proof: 'synthetic-private-proof' },
      },
      config: { token: 'synthetic-secret' },
    },
  }, owned);
  assert.deepEqual(summary, {
    sequence: 7, method: 'item/completed', threadId: 'thread-owned', turnId: 'turn-owned',
    status: 'completed', itemType: 'mcpToolCall', tool: 'echo_nonce',
  });
  assert.doesNotMatch(JSON.stringify(summary), /synthetic-private|synthetic-secret/);
});

test('event summaries support nested thread and turn identity without including message contents', () => {
  assert.deepEqual(summarizeEvent({
    sequence: 9, method: 'turn/completed', params: {
      thread: { id: 'thread-owned', title: 'synthetic-private-title' },
      turn: { id: 'turn-owned', status: 'interrupted', items: [finalMessage(expected)] },
    },
  }, owned), {
    sequence: 9, method: 'turn/completed', threadId: 'thread-owned', turnId: 'turn-owned',
    status: 'interrupted', itemType: null, tool: null,
  });
});
