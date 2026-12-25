#!/usr/bin/env node
// Opt-in live protocol spike, not a production orchestrator or desktop bridge.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StdioRpcClient } from './rpc-client.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const digest = (value) => createHash('sha256').update(value).digest('hex');
const readJsonLines = (path) => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];
const check = (condition, label) => { if (!condition) throw new Error(label); };
const save = (path, value) => { writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); chmodSync(path, 0o600); };
const processIdentity = (pid) => execFileSync('/bin/ps', ['-p', String(pid), '-o', 'pid=,lstart=,comm='], { encoding: 'utf8' }).trim();
const fileHash = (path) => existsSync(path) ? digest(readFileSync(path)) : null;
const outputSchema = {
  type: 'object', properties: { phase: { type: 'string' }, nonce: { type: 'string' }, proof: { type: 'string' } },
  required: ['phase', 'nonce', 'proof'], additionalProperties: false,
};

export function childEnvironment(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined
    && /^(?:HOME|USER|LOGNAME|PATH|TMPDIR|LANG|LC_[A-Z_]+|SHELL|__CF_USER_TEXT_ENCODING|SSL_CERT_FILE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i.test(key)));
}

// Process-local overrides only. No config/value/write, credential copying, or
// connection installer; inherited MCP names are explicitly disabled before use.
export function baseOverrides() {
  return {
    'features.apps': false, 'features.plugins': false, 'features.shell_tool': false,
    'features.code_mode_host': false, 'features.memories': false,
    'features.hooks': false,
    'agents.enabled': false, 'skills.bundled.enabled': false,
    'skills.include_instructions': false,
    web_search: 'disabled',
    notify: [],
  };
}

export function assertOwnedThread(threadId, owned) {
  check(typeof threadId === 'string' && owned.has(threadId), 'UNOWNED_THREAD');
}

export function validateMcpInventory(inventory) {
  check(Array.isArray(inventory.data) && !inventory.nextCursor, 'MCP_INVENTORY_INCOMPLETE');
  const active = inventory.data.filter((server) => server.runtimeStatus !== 'disabled');
  check(inventory.data.every((server) => server.runtimeStatus !== 'disabled' || Object.keys(server.tools ?? {}).length === 0), 'DISABLED_MCP_HAS_TOOLS');
  check(active.length === 1 && active[0].name === 'p0_probe' && active[0].runtimeStatus === 'connected', 'UNEXPECTED_ACTIVE_MCP_SERVERS');
  const tools = Object.keys(active[0].tools ?? {}).sort();
  check(tools.length === 2 && tools[0] === 'echo_nonce' && tools[1] === 'wait_probe', 'MCP_TOOLS_NOT_DISCOVERED');
}

export function itemsForTurn(response, turnId) {
  check(Array.isArray(response.data) && !response.nextCursor, 'ITEMS_RESPONSE_INCOMPLETE');
  check(response.data.every((entry) => entry.turnId === turnId && entry.item?.type), 'ITEM_TURN_MISMATCH');
  return response.data.map((entry) => entry.item);
}

export function isAllowedItem(item, phase) {
  if (['userMessage', 'agentMessage', 'plan', 'reasoning', 'contextCompaction'].includes(item?.type)) return true;
  return item?.type === 'mcpToolCall' && item.server === 'p0_probe'
    && ((phase === 'mcp_model_turn' && item.tool === 'echo_nonce') || (['interrupt', 'steer'].includes(phase) && item.tool === 'wait_probe'));
}

export function resultObject(result, phaseName, nonce, proof) {
  const messages = result.items.filter((item) => item.type === 'agentMessage' && item.phase === 'final_answer');
  check(messages.length === 1, 'FINAL_MESSAGE_MISSING_OR_AMBIGUOUS');
  const value = JSON.parse(messages[0].text);
  check(value && Object.keys(value).sort().join(',') === 'nonce,phase,proof', 'RESULT_SCHEMA_INVALID');
  check(value.phase === phaseName && value.nonce === nonce && value.proof === proof, 'RESULT_MISMATCH');
}

export function summarizeEvent(event, owned) {
  const params = event.params ?? {};
  const threadId = params.threadId ?? params.thread?.id;
  if (!owned.has(threadId)) return null;
  return {
    sequence: event.sequence, method: event.method, threadId,
    turnId: params.turnId ?? params.turn?.id ?? null,
    status: params.turn?.status ?? params.item?.status ?? null,
    itemType: params.item?.type ?? null,
    tool: params.item?.type === 'mcpToolCall' ? params.item.tool : null,
  };
}

function argumentsFor(overrides) {
  // execFile/spawn argument arrays, never shell-interpolated TOML.
  return [...Object.entries(overrides).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]), 'app-server', '--listen', 'stdio://'];
}

export async function runProbe({ codexBin, runDir, protectedPids = [] }) {
  check(isAbsolute(codexBin) && isAbsolute(runDir), 'ABSOLUTE_PATHS_REQUIRED');
  const binary = realpathSync(codexBin);
  check(!protectedPids.includes(process.pid), 'CANNOT_PROTECT_SELF');
  mkdirSync(runDir, { mode: 0o700 }); // Existing runs cannot be overwritten/replayed.
  const workspace = join(runDir, 'workspace');
  mkdirSync(workspace, { mode: 0o700 });
  const fixtureAudit = join(runDir, 'fixture.jsonl');
  const reportPath = join(runDir, 'report.json');
  const checkpointPath = join(runDir, 'checkpoint.json');
  const protectedBefore = protectedPids.map((pid) => ({ pid, identity: processIdentity(pid) }));
  const guardedFiles = [
    join(homedir(), '.codex/config.toml'),
    join(homedir(), 'Library/Application Support/Mac Butler/codex-bridge/codex-bridge.json'),
    join(homedir(), 'Library/Application Support/Mac Butler/codex-bridge/codex-connection.json'),
  ];
  const guardedBefore = guardedFiles.map((path) => ({ path, hash: fileHash(path) }));
  const owned = new Set();
  const report = {
    version: 1, startedAt: new Date().toISOString(), status: 'running',
    runtime: 'owned-stdio', binary, binarySha256: fileHash(binary),
    codexVersion: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(),
    checks: {}, events: [], threadId: null, turns: [], ownedPids: [],
    // These are deliberately not claims of P1 orchestration or desktop support.
    notTested: ['shared-desktop mutation APIs', 'live transport reconnect', 'durable orchestration wakeup', 'crash during external side effects', 'thread-scoped MCP configuration'],
  };
  let current, phase = 'initialize';
  let overrides = baseOverrides();
  let activeTurn, fatal, aborted = false;
  const intents = [];
  const signalHandler = () => { aborted = true; void current?.stop().catch(() => {}); };
  process.once('SIGTERM', signalHandler);
  process.once('SIGINT', signalHandler);
  const mark = (name, evidence = true) => {
    report.checks[name] = evidence; save(reportPath, report);
    process.stdout.write(`${JSON.stringify({ phase: name, status: 'passed' })}\n`);
  };

  async function start() {
    check(!aborted, 'PROBE_ABORTED');
    const stderrFd = openSync(join(runDir, `stderr-${report.ownedPids.length}.log`), 'wx', 0o600);
    const child = spawn(binary, argumentsFor(overrides), { cwd: workspace, env: childEnvironment(), stdio: ['pipe', 'pipe', stderrFd], detached: true });
    closeSync(stderrFd);
    check(child.pid && !protectedPids.includes(child.pid), 'INVALID_OWNED_PID');
    report.ownedPids.push(child.pid);
    let exited = false;
    const exit = new Promise((done) => { child.once('exit', () => { exited = true; done(); }); child.once('error', () => { exited = true; done(); }); });
    const rpc = new StdioRpcClient({ input: child.stdout, output: child.stdin, timeoutMs: 20000 });
    rpc.onEvent((event) => {
      const summary = summarizeEvent(event, owned);
      if (summary) {
        report.events.push(summary);
        if (report.events.length > 1000) report.events.shift();
        if (event.params?.item && !isAllowedItem(event.params.item, phase)) {
          fatal = 'UNEXPECTED_ITEM';
          // Observer errors are intentionally swallowed by the transport. Latch
          // the failure and stop our own process instead of throwing here.
          void current?.stop().catch(() => {});
        }
      }
    });
    let stopPromise;
    const stop = () => stopPromise ??= (async () => {
      rpc.close();
      child.stdin.destroy();
      // The detached process group belongs to this probe, including its fixture.
      // A parent exit does not prove the MCP child exited.
      const groupAlive = () => { try { process.kill(-child.pid, 0); return true; } catch { return false; } };
      const send = (signal) => { if (groupAlive()) { try { process.kill(-child.pid, signal); } catch { /* already exited */ } } };
      await Promise.race([exit, delay(1500)]);
      send('SIGTERM');
      for (let n = 0; n < 15 && groupAlive(); n++) await delay(100);
      send('SIGKILL');
      for (let n = 0; n < 15 && groupAlive(); n++) await delay(100);
      check(exited, 'OWNED_PROCESS_DID_NOT_EXIT');
      check(!groupAlive(), 'OWNED_PROCESS_GROUP_DID_NOT_EXIT');
    })();
    current = { rpc, child, stop };
    const init = await rpc.request('initialize', {
      clientInfo: { name: 'mac_butler_p0', title: 'Mac Butler P0', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    rpc.notify('initialized', {});
    check(init && typeof init.userAgent === 'string', 'INITIALIZE_RESPONSE_INVALID');
    return rpc;
  }

  async function requestThread(method, params, options) {
    check(!aborted, 'PROBE_ABORTED');
    check(!fatal, fatal);
    assertOwnedThread(params.threadId, owned);
    return current.rpc.request(method, params, options);
  }

  async function startTurn(text, schema = outputSchema, extra = {}) {
    const threadId = report.threadId;
    assertOwnedThread(threadId, owned);
    const cursor = current.rpc.cursor;
    const clientUserMessageId = randomUUID();
    const intent = { clientUserMessageId, inputHash: digest(text), status: 'unknown_until_ack', turnId: null };
    intents.push(intent);
    save(checkpointPath, { threadId, turns: report.turns, intents });
    const result = await requestThread('turn/start', {
      threadId, input: [{ type: 'text', text }], clientUserMessageId, effort: 'low',
      ...(schema ? { outputSchema: schema } : {}), ...extra,
    });
    check(typeof result.turn?.id === 'string', 'TURN_ID_MISSING');
    activeTurn = result.turn.id;
    intent.turnId = activeTurn; intent.status = 'acknowledged';
    report.turns.push({ turnId: activeTurn, clientUserMessageId });
    save(checkpointPath, { threadId, turns: report.turns, intents });
    return { turnId: activeTurn, cursor };
  }

  async function finishTurn(handle, expectedStatus = 'completed') {
    const { turnId, cursor } = handle;
    const event = await current.rpc.waitForEvent((event) => event.method === 'turn/completed'
      && event.params?.threadId === report.threadId && event.params?.turn?.id === turnId, { after: cursor, timeoutMs: 180000 });
    check(event.params.turn.status === expectedStatus, `TURN_NOT_${expectedStatus.toUpperCase()}`);
    activeTurn = null;
    const intent = intents.find((item) => item.turnId === turnId);
    if (intent) intent.status = expectedStatus;
    save(checkpointPath, { threadId: report.threadId, turns: report.turns, intents });
    const items = await readTurnItems(turnId);
    check(items.every((item) => isAllowedItem(item, phase)), 'UNEXPECTED_ITEM');
    return { turn: event.params.turn, items };
  }

  async function readTurnItems(turnId) {
    const response = await requestThread('thread/items/list', { threadId: report.threadId, turnId, limit: 100, sortDirection: 'asc' });
    return itemsForTurn(response, turnId);
  }

  try {
    let rpc = await start();
    const config = (await rpc.request('config/read', { cwd: workspace, includeLayers: false })).config;
    // Config is never persisted or printed: it may include provider credentials.
    for (const name of Object.keys(config.mcp_servers ?? {})) {
      check(/^[A-Za-z0-9_-]+$/.test(name), 'UNSUPPORTED_MCP_CONFIG_NAME');
      overrides[`mcp_servers.${name}.enabled`] = false;
    }
    for (const name of Object.keys(config.plugins ?? {})) {
      overrides[`plugins.${JSON.stringify(name)}.enabled`] = false;
    }
    overrides = {
      ...overrides,
      'mcp_servers.p0_probe.command': process.execPath,
      'mcp_servers.p0_probe.args': [join(scriptDir, 'mcp-fixture.mjs')],
      'mcp_servers.p0_probe.env.BUTLER_P0_FIXTURE_AUDIT': fixtureAudit,
      'mcp_servers.p0_probe.env.BUTLER_P0_IGNORE_CANCEL': '1',
      'mcp_servers.p0_probe.enabled': true, 'mcp_servers.p0_probe.required': true,
      'mcp_servers.p0_probe.omit_tools_from': ['deferred', 'code_mode'],
      'mcp_servers.p0_probe.startup_timeout_sec': 15,
      'mcp_servers.p0_probe.tool_timeout_sec': 30,
    };
    await current.stop();
    rpc = await start();
    const effective = (await rpc.request('config/read', { cwd: workspace, includeLayers: false })).config;
    for (const [key, value] of Object.entries(baseOverrides())) {
      const actual = key.split('.').reduce((object, part) => object?.[part], effective);
      check(JSON.stringify(actual) === JSON.stringify(value), 'PROCESS_OVERRIDE_NOT_EFFECTIVE');
    }
    const enabledServers = Object.entries(effective.mcp_servers ?? {}).filter(([, item]) => item.enabled !== false).map(([name]) => name);
    check(enabledServers.length === 1 && enabledServers[0] === 'p0_probe', 'UNEXPECTED_MCP_CONFIGURATION');
    check(JSON.stringify(effective.mcp_servers.p0_probe.omit_tools_from) === '["deferred","code_mode"]', 'DIRECT_MCP_EXPOSURE_NOT_EFFECTIVE');
    mark('process_local_configuration', { enabledMcpServers: enabledServers, mcpExposure: 'direct', shell: false, apps: false, plugins: false, subagents: false });

    phase = 'thread_start';
    const started = await rpc.request('thread/start', {
      cwd: workspace, sandbox: 'read-only', ephemeral: false, serviceName: 'mac-butler-p0',
      developerInstructions: 'This is a bounded synthetic lifecycle probe. Use only the explicitly requested p0_probe tool. Do not read files, run shell commands, access the network, change configuration, or delegate work.',
    }, { timeoutMs: 45000 });
    check(typeof started.thread?.id === 'string' && realpathSync(started.cwd) === realpathSync(workspace), 'THREAD_BINDING_INVALID');
    check(started.sandbox?.type === 'readOnly', 'READ_ONLY_SANDBOX_NOT_CONFIRMED');
    report.threadId = started.thread.id; owned.add(started.thread.id);
    report.model = started.model; report.modelProvider = started.modelProvider;
    save(checkpointPath, { threadId: report.threadId, turns: [] });
    mark('thread_created', { persistent: started.thread.ephemeral === false, sandbox: started.sandbox.type });

    const inventory = await requestThread('mcpServerStatus/list', { threadId: report.threadId, limit: 100 });
    const servers = inventory.data ?? inventory.servers;
    report.mcpInventory = Array.isArray(servers) ? servers.map((server) => ({
      keys: Object.keys(server), name: server.name, runtimeStatus: server.runtimeStatus,
      tools: Object.keys(server.tools ?? {}),
    })) : { keys: Object.keys(inventory) };
    validateMcpInventory(inventory);
    mark('mcp_discovered', { servers: ['p0_probe'], tools: ['echo_nonce', 'wait_probe'] });

    phase = 'structured_turn';
    const nonce = `p0_${randomUUID().replaceAll('-', '')}`;
    const first = await startTurn(`Return exactly {"phase":"first","nonce":"${nonce}","proof":"none"}. Do not use tools.`);
    resultObject(await finishTurn(first), 'first', nonce, 'none');
    check(report.events.some((event) => event.method === 'turn/started' && event.turnId === first.turnId), 'START_EVENT_MISSING');
    mark('structured_turn_and_events');

    phase = 'mcp_model_turn';
    const mcp = await startTurn(`The configured MCP tool has the exact callable name mcp__p0_probe__echo_nonce and takes {"nonce":string}. Call it directly exactly once with nonce "${nonce}"; its name is already known, so do not use tool discovery. Return its actual nonce and proof, with phase "mcp". Do not use other tools.`);
    const mcpResult = await finishTurn(mcp);
    const calls = readJsonLines(fixtureAudit).filter((event) => event.kind === 'completed' && event.tool === 'echo_nonce' && event.nonce === nonce);
    check(calls.length === 1, 'MCP_CALL_COUNT_INVALID');
    resultObject(mcpResult, 'mcp', nonce, calls[0].proof);
    check(mcpResult.items.some((item) => item.type === 'mcpToolCall' && item.server === 'p0_probe' && item.tool === 'echo_nonce' && item.status === 'completed'), 'MCP_ITEM_MISSING');
    mark('model_executed_mcp');

    phase = 'process_resume';
    await current.stop();
    rpc = await start();
    const checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'));
    check(checkpoint.threadId === report.threadId, 'CHECKPOINT_ID_MISMATCH');
    const resumed = await requestThread('thread/resume', { threadId: checkpoint.threadId, excludeTurns: true });
    check(resumed.thread?.id === checkpoint.threadId, 'RESUME_ID_MISMATCH');
    const history = await requestThread('thread/turns/list', { threadId: report.threadId, limit: 100, sortDirection: 'asc' });
    const turns = history.data ?? history.turns;
    check(Array.isArray(turns) && !history.nextCursor && turns.length === 2 && checkpoint.turns.every((turn) => turns.some((stored) => stored.id === turn.turnId && stored.status === 'completed')), 'HISTORY_RECONCILIATION_FAILED');
    resultObject({ items: await readTurnItems(first.turnId) }, 'first', nonce, 'none');
    resultObject({ items: await readTurnItems(mcp.turnId) }, 'mcp', nonce, calls[0].proof);
    mark('owned_process_restart_and_history', { completedTurns: turns.length });

    phase = 'host_wakeup';
    const wake = await startTurn('A synthetic worker completion event is now ready. Return phase "wakeup" and the nonce and proof returned by echo_nonce in the previous turn. Do not call any tools.');
    resultObject(await finishTurn(wake), 'wakeup', nonce, calls[0].proof);
    check(readJsonLines(fixtureAudit).filter((event) => event.tool === 'echo_nonce' && event.kind === 'started').length === 1, 'RESTART_REPLAYED_TOOL');
    mark('host_started_followup_with_context');

    phase = 'interrupt';
    const waitNonce = `wait_${randomUUID().replaceAll('-', '')}`;
    const waiting = await startTurn(`The exact callable name is mcp__p0_probe__wait_probe and its argument is {"nonce":string}. Call it directly once with nonce "${waitNonce}"; no tool discovery is needed. Wait for the result before replying. Do not use other tools.`, null);
    await rpc.waitForEvent((event) => event.method === 'item/started' && event.params?.threadId === report.threadId
      && event.params?.turnId === waiting.turnId && event.params?.item?.type === 'mcpToolCall'
      && event.params.item.tool === 'wait_probe', { after: waiting.cursor, timeoutMs: 120000 });
    // item/started may precede execution. Wait for independent fixture evidence.
    for (let count = 0; count < 30 && !readJsonLines(fixtureAudit).some((event) => event.kind === 'started' && event.nonce === waitNonce); count++) await delay(100);
    check(readJsonLines(fixtureAudit).some((event) => event.kind === 'started' && event.nonce === waitNonce), 'WAIT_TOOL_NEVER_STARTED');
    await requestThread('turn/interrupt', { threadId: report.threadId, turnId: waiting.turnId });
    const interrupted = await finishTurn(waiting, 'interrupted');
    const interruptedObservedAt = Date.now();
    check(!interrupted.items.some((item) => item.type === 'agentMessage' && item.phase === 'final_answer'), 'INTERRUPTED_TURN_HAS_FINAL_ANSWER');
    mark('interrupt_confirmed_by_terminal_event');
    // Observe beyond the fixture deadline, without starting another turn.
    await delay(16000);
    const afterInterrupt = await requestThread('thread/turns/list', { threadId: report.threadId, limit: 100 });
    const afterTurns = afterInterrupt.data ?? afterInterrupt.turns;
    check(afterTurns.length === 4 && afterTurns.find((turn) => turn.id === waiting.turnId)?.status === 'interrupted', 'LATE_RESULT_CHANGED_TURN');
    const waitEvents = readJsonLines(fixtureAudit).filter((event) => event.nonce === waitNonce);
    const lateCompletion = waitEvents.find((event) => event.kind === 'completed' && Date.parse(event.at) > interruptedObservedAt);
    check(lateCompletion, 'SYNTHETIC_LATE_RESULT_NOT_OBSERVED');
    const lateItems = await readTurnItems(waiting.turnId);
    check(!lateItems.some((item) => item.type === 'agentMessage' && item.phase === 'final_answer'), 'LATE_RESULT_CREATED_FINAL_ANSWER');
    mark('post_interrupt_turn_stayed_terminal', {
      mcpCancellationObserved: waitEvents.some((event) => event.kind === 'cancelled'),
      mcpCancellationIgnoredByFixture: waitEvents.some((event) => event.kind === 'cancellation_ignored'),
      fixtureCompletedAfterInterrupt: true,
      lateCompletionAfterTerminalMs: Date.parse(lateCompletion.at) - interruptedObservedAt,
    });

    phase = 'post_interrupt';
    const recovery = await startTurn(`Return exactly {"phase":"recovered","nonce":"${nonce}","proof":"none"}. Do not use tools.`);
    resultObject(await finishTurn(recovery), 'recovered', nonce, 'none');
    mark('thread_usable_after_interrupt');

    phase = 'steer';
    const steerNonce = `steer_${randomUUID().replaceAll('-', '')}`;
    const steering = await startTurn(`Call the configured mcp__p0_probe__wait_probe directly once with {"nonce":"${steerNonce}"}. Wait for the result, then return {"phase":"unsteered","nonce":"${steerNonce}","proof":"none"}. No other tools.`);
    await rpc.waitForEvent((event) => event.method === 'item/started' && event.params?.threadId === report.threadId
      && event.params?.turnId === steering.turnId && event.params?.item?.type === 'mcpToolCall'
      && event.params.item.server === 'p0_probe' && event.params.item.tool === 'wait_probe', { after: steering.cursor, timeoutMs: 120000 });
    let staleRejected = false;
    try {
      await requestThread('turn/steer', { threadId: report.threadId, expectedTurnId: first.turnId, input: [{ type: 'text', text: 'This stale steering request must be rejected.' }] });
    } catch (error) {
      check(error?.code === 'RPC_REMOTE_ERROR', 'STEER_GUARD_DELIVERY_UNKNOWN');
      staleRejected = true;
    }
    check(staleRejected, 'STALE_STEER_NOT_REJECTED');
    const steered = await requestThread('turn/steer', {
      threadId: report.threadId, expectedTurnId: steering.turnId,
      input: [{ type: 'text', text: `After the tool completes, return {"phase":"steered","nonce":"${steerNonce}","proof":"none"} instead. Do not call another tool.` }],
    });
    check(steered.turnId === steering.turnId, 'STEER_TURN_MISMATCH');
    resultObject(await finishTurn(steering), 'steered', steerNonce, 'none');
    check(readJsonLines(fixtureAudit).filter((event) => event.kind === 'completed' && event.nonce === steerNonce).length === 1, 'STEER_TOOL_COMPLETION_MISSING');
    mark('active_steer_guard_and_result', { staleTurnRejected: true, sameTurnCompleted: true });
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    // No raw server text/args/config; private diagnostics stay in runDir.
    report.failure = {
      phase, code: fatal ?? (/^[A-Z0-9_]+$/.test(error?.code ?? '') ? error.code : /^[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'Error'),
      ...(Number.isSafeInteger(error?.rpcCode) ? { rpcCode: error.rpcCode } : {}),
      ...(['not-sent', 'unknown'].includes(error?.delivery) ? { delivery: error.delivery } : {}),
    };
    process.stdout.write(`${JSON.stringify({ phase, status: 'failed', code: report.failure.code })}\n`);
  } finally {
    if (activeTurn && current) {
      try { await requestThread('turn/interrupt', { threadId: report.threadId, turnId: activeTurn }); } catch { /* unknown: never resend */ }
    }
    try { await current?.stop(); } catch { report.status = 'failed'; report.cleanupFailed = true; }
    report.checks.protectedProcessesUnchanged = protectedBefore.length ? protectedBefore.every(({ pid, identity }) => { try { return processIdentity(pid) === identity; } catch { return false; } }) : null;
    report.checks.guardedFilesUnchanged = guardedBefore.every(({ path, hash }) => fileHash(path) === hash);
    if (report.checks.protectedProcessesUnchanged === false || !report.checks.guardedFilesUnchanged) report.status = 'failed';
    report.finishedAt = new Date().toISOString();
    save(reportPath, report);
    process.removeListener('SIGTERM', signalHandler); process.removeListener('SIGINT', signalHandler);
  }
  return { status: report.status, reportPath };
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--live')) {
    process.stdout.write('Opt-in: node scripts/orchestration-p0/probe.mjs --live --codex /absolute/codex --run-dir /absolute/new-directory [--protect-pid PID]\n');
    return;
  }
  const option = (key) => args[args.indexOf(key) + 1];
  check(args.includes('--codex') && args.includes('--run-dir'), 'REQUIRED_OPTIONS_MISSING');
  const protectedPids = args.flatMap((value, index) => value === '--protect-pid' ? [Number(args[index + 1])] : []);
  check(protectedPids.every((pid) => Number.isSafeInteger(pid) && pid > 1), 'INVALID_PROTECTED_PID');
  const result = await runProbe({ codexBin: option('--codex'), runDir: resolve(option('--run-dir')), protectedPids });
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (result.status !== 'passed') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(() => { process.stderr.write('P0 probe failed before validation; no automatic retry.\n'); process.exitCode = 1; });
}
