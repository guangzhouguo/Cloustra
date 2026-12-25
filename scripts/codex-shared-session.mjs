#!/usr/bin/env node
// Legacy activation code is retained for reference only. The CLI supports status and cleanup.
import { execFile, spawn } from 'node:child_process';
import { chmodSync, constants, mkdirSync, realpathSync } from 'node:fs';
import { chmod, mkdir, open, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';

const execute = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = resolve(process.env.MAC_BUTLER_DATA_DIR || join(root, '.local'));
const codexHome = join(homedir(), '.codex');
const desktopExecutable = '/Applications/ChatGPT.app/Contents/MacOS/ChatGPT';
const codexExecutable = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const keys = [
  'features.code_mode_host',
  'plugins.codex-app-tools@openai-bundled.mcp_servers.codex_app.enabled',
  'plugins.code-review@openai-bundled.mcp_servers.code-review.enabled',
];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The OS releases SQLite's lock even after SIGKILL; no stale pid-file reclaim. */
export function acquireActivationLock(directory = dataDir) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, 'codex-shared-lifecycle.sqlite');
  const database = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    database.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
  } catch {
    database.close();
    throw new Error('另一个共享会话启动或恢复操作正在运行。');
  }
  return () => database.close();
}

export function observedOverrides(command) {
  return keys.map((key) => {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const found = [...command.matchAll(new RegExp(`(?:^|\\s)-c\\s+['"]?${escaped}=(true|false)['"]?(?=\\s|$)`, 'g'))];
    if (found.length !== 1) throw new Error('无法核对当前桌面的启动选项；不使用推测的默认值。');
    return `${key}=${found[0][1]}`;
  });
}
export function activationBlockers(processes) {
  return processes.filter((item) => item.executable === desktopExecutable
    || (/\/codex$/.test(item.executable) && /(?:^|\s)app-server(?:\s|$)/.test(item.command))).map((item) => item.pid);
}
export function safeChildEnvironment(source = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([key, value]) => value !== undefined
    && /^(?:HOME|PATH|TMPDIR|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|__CF_USER_TEXT_ENCODING)$/.test(key)));
}
export function validatePlan(value, expectedHome = codexHome) {
  let url;
  try { url = new URL(value?.endpoint); } catch { throw new Error('启动方案地址不正确。'); }
  if (value?.version !== 1 || url.protocol !== 'ws:' || url.hostname !== '127.0.0.1'
    || Number(url.port) < 1024 || !url.port || !['', '/'].includes(url.pathname) || url.username || url.password || url.search || url.hash
    || value.codexHome !== expectedHome || typeof value.codexVersion !== 'string'
    || !Array.isArray(value.overrides) || value.overrides.length !== keys.length
    || !keys.every((key, index) => value.overrides[index] === `${key}=true` || value.overrides[index] === `${key}=false`)) {
    throw new Error('启动方案未通过本机范围或启动选项校验。');
  }
  return value;
}
async function readPrivateJson(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 16384 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw new Error('启动文件权限不正确。');
    return JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
}
async function writePrivateJson(path, value) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try { await file.writeFile(`${JSON.stringify(value, null, 2)}\n`); await file.sync(); }
  finally { await file.close(); }
  await rename(temporary, path);
  await chmod(path, 0o600);
}
async function processSnapshot() {
  const { stdout } = await execute('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { maxBuffer: 1024 * 1024 });
  const processes = stdout.split('\n').flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    return match ? [{ pid: Number(match[1]), parentPid: Number(match[2]), executable: match[3], command: '' }] : [];
  });
  for (const item of processes) if (/\/codex$/.test(item.executable)) {
    try { item.command = (await execute('/bin/ps', ['-p', String(item.pid), '-o', 'command='], { maxBuffer: 32768 })).stdout.trim(); }
    catch { item.command = 'app-server'; } // A race cannot be treated as permission to start another runtime.
  }
  return processes;
}
async function identity(pid) {
  const [start, command] = await Promise.all([
    execute('/bin/ps', ['-p', String(pid), '-o', 'lstart='], { maxBuffer: 4096, env: { ...process.env, LC_ALL: 'C' } }),
    execute('/bin/ps', ['-p', String(pid), '-o', 'comm='], { maxBuffer: 4096 }),
  ]);
  return { pid, startTime: start.stdout.trim().replace(/\s+/g, ' '), executable: command.stdout.trim() };
}
async function version() { return (await execute(codexExecutable, ['--version'], { env: safeChildEnvironment(), timeout: 5000 })).stdout.trim(); }

async function prepare() {
  const processes = await processSnapshot();
  const desktopIds = new Set(processes.filter((item) => item.executable === desktopExecutable).map((item) => item.pid));
  const runtimes = processes.filter((item) => desktopIds.has(item.parentPid) && item.executable === codexExecutable && /(?:^|\s)app-server(?:\s|$)/.test(item.command));
  if (runtimes.length !== 1) throw new Error('准备阶段需要当前正常运行的 Codex 桌面，以核对它的启动选项。');
  const plan = validatePlan({ version: 1, endpoint: 'ws://127.0.0.1:4320', codexHome, codexVersion: await version(), overrides: observedOverrides(runtimes[0].command) });
  await writePrivateJson(join(dataDir, 'codex-shared-plan.json'), plan);
  return { prepared: true, plan: join(dataDir, 'codex-shared-plan.json'), runningAppsChanged: false };
}
async function status() {
  const {MacCodexDaemonBridge} = await import(pathToFileURL(join(root, 'dist/server/server/mac-codex-daemon-bridge.js')).href);
  const {discoverCodex} = await import('./codex-discovery.mjs');
  const client = new MacCodexDaemonBridge({installation:()=>discoverCodex({dataDir})});
  try { return await client.status(); } finally { await client.close(); }
}
async function handshake(endpoint, pid) {
  const socket = new WebSocket(endpoint, { handshakeTimeout: 2000, perMessageDeflate: false });
  try {
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const pending = new Map();
    socket.on('message', (bytes) => {
      let value;
      try { value = JSON.parse(bytes.toString()); } catch { return; }
      pending.get(value.id)?.(value);
    });
    const request = (id, method, params) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('共享进程握手超时。')); }, 2000);
      pending.set(id, (message) => { clearTimeout(timer); pending.delete(id); message.error ? reject(new Error('共享进程拒绝握手。')) : resolve(message.result); });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const initialized = await request(1, 'initialize', { clientInfo: { name: 'mac_butler_setup', version: '0.1.0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
    socket.send(JSON.stringify({ method: 'initialized' }));
    const diagnostics = await request(2, 'server/diagnostics', {});
    if (initialized.codexHome !== codexHome || diagnostics.process?.id !== pid) throw new Error('端口上的进程与本次启动的进程不一致。');
  } finally { socket.terminate(); }
}
async function requireOriginProtection(endpoint) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(endpoint, { origin: 'https://example.invalid', handshakeTimeout: 2000 });
    socket.on('error', () => {});
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('无法核对浏览器来源隔离。')); }, 2500);
    socket.once('unexpected-response', (_request, response) => {
      clearTimeout(timer); response.resume(); socket.terminate();
      response.statusCode === 403 ? resolve() : reject(new Error('共享进程未按预期拒绝浏览器来源。'));
    });
    socket.once('open', () => { clearTimeout(timer); socket.terminate(); reject(new Error('共享进程允许任意网页连接，未启动桌面。')); });
  });
}
async function launchStart(confirm) {
  if (!confirm) throw new Error('start 必须显式带 --confirm；请先确认结束 Codex 当前任务并手动退出桌面。');
  const blockers = activationBlockers(await processSnapshot());
  if (blockers.length) throw new Error(`Codex 桌面或会话进程仍在运行（${blockers.join(', ')}）。未启动、未退出任何进程。`);
  const plan = validatePlan(await readPrivateJson(join(dataDir, 'codex-shared-plan.json')));
  if (await version() !== plan.codexVersion) throw new Error('Codex 版本已变化，请正常启动桌面后重新 prepare。');
  // Import before any process launch so an unbuilt checkout fails without side effects.
  const { CodexRpcBridge } = await import(pathToFileURL(join(root, 'dist/server/server/codex-bridge.js')).href);
  let config;
  let desktopSpawned = false;
  try {
    if (activationBlockers(await processSnapshot()).length) throw new Error('检测到另一个 Codex 启动，已取消。');
    const args = [...plan.overrides.flatMap((option) => ['-c', option]), 'app-server', '--analytics-default-enabled', '--listen', plan.endpoint];
    const server = spawn(codexExecutable, args, { detached: true, stdio: 'ignore', env: safeChildEnvironment() });
    await new Promise((resolve, reject) => { server.once('spawn', resolve); server.once('error', reject); });
    server.unref();
    config = { version: 1, endpoint: plan.endpoint, codexHome, server: await identity(server.pid), desktop: null };
    await writePrivateJson(join(dataDir, 'codex-bridge.json'), config);
    let initialized = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      try { await handshake(plan.endpoint, server.pid); initialized = true; break; }
      catch { await wait(250); }
    }
    if (!initialized) throw new Error('共享进程未通过身份握手。可用 stop 清理本次启动的进程。');
    await requireOriginProtection(plan.endpoint);
    // A racing ordinary launch must not create two independent owners of the same history.
    if ((await processSnapshot()).some((item) => item.executable === desktopExecutable)) throw new Error('Codex 已被其他入口启动，未再次启动桌面；请退出后 stop。');
    const desktop = spawn(desktopExecutable, [], { detached: true, stdio: 'ignore', env: { ...safeChildEnvironment(), CODEX_APP_SERVER_WS_URL: plan.endpoint } });
    await new Promise((resolve, reject) => { desktop.once('spawn', resolve); desktop.once('error', reject); });
    desktopSpawned = true;
    desktop.unref();
    config.desktop = await identity(desktop.pid);
    await writePrivateJson(join(dataDir, 'codex-bridge.json'), config);
    const client = new CodexRpcBridge({ dataDir });
    try {
      for (let attempt = 0; attempt < 40; attempt++) {
        const current = await client.status();
        if (current.canSend) return { ...current, note: '进程连接已核对。原会话消息、桌面工具和审批仍需按验收步骤验证。' };
        await wait(250);
      }
    } finally { client.close(); }
    throw new Error('桌面尚未连接共享进程；未启用发送。请检查桌面状态，或手动退出后运行 stop 恢复普通启动。');
  } catch (error) {
    // Before desktop launch this server cannot own user work. Do not leave a
    // failed Origin-protection listener behind. After launch, rollback is manual.
    if (!desktopSpawned && config?.server) {
      await cleanupUnattachedServer(config.server);
      await rm(join(dataDir, 'codex-bridge.json'), { force: true });
    }
    throw error;
  }
}
/** Only use with the identity captured from a process this invocation just spawned. */
export async function cleanupUnattachedServer(record) {
  const matches = async () => {
    try { return JSON.stringify(await identity(record.pid)) === JSON.stringify(record); }
    catch { return false; }
  };
  if (!await matches()) return false;
  process.kill(record.pid, 'SIGTERM');
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!await matches()) return true;
    await wait(100);
  }
  // No desktop was started and no thread was resumed. This is our failed setup
  // listener, not an existing user runtime. Verify identity again before cleanup.
  if (await matches()) process.kill(record.pid, 'SIGKILL');
  return true;
}
async function stop() {
  if ((await processSnapshot()).some((item) => item.executable === desktopExecutable)) throw new Error('请先手动退出 Codex 桌面；不会替你结束正在运行的任务。');
  const config = await readPrivateJson(join(dataDir, 'codex-bridge.json'));
  if (config.server?.executable !== codexExecutable || !Number.isSafeInteger(config.server?.pid) || config.server.pid <= 1) throw new Error('缺少可验证的本次启动进程。');
  let current;
  try { current = await identity(config.server.pid); } catch { current = null; }
  if (current && JSON.stringify(current) !== JSON.stringify(config.server)) throw new Error('进程身份已变化，未结束该进程。');
  if (current) {
    process.kill(config.server.pid, 'SIGTERM');
    for (let attempt = 0; attempt < 20; attempt++) {
      try { await identity(config.server.pid); } catch { current = null; break; }
      await wait(250);
    }
    if (current) throw new Error('共享进程仍在退出中，未强制结束。请稍后再次检查。');
  }
  await rm(join(dataDir, 'codex-bridge.json'), { force: true });
  return { stopped: true, next: '现在可从应用程序目录正常打开 ChatGPT（Codex）桌面。' };
}
async function main() {
  if (process.platform !== 'darwin') throw new Error('此连接启动工具仅支持 macOS。');
  const [action, flag, ...extra] = process.argv.slice(2);
  if (extra.length || (flag && !(action === 'start' && flag === '--confirm'))) throw new Error('不支持的参数。');
  if (action === 'status') return status();
  if (action === 'stop') {
    const release = acquireActivationLock();
    try { return await stop(); }
    finally { release(); }
  }
  throw new Error('已停用旧版启动工具。请从云舱打开 Codex，使用 status 检查直连状态。');
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((result) => process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : '操作失败。'}\n`); process.exitCode = 1;
  });
}
