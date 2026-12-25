import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {fileURLToPath} from 'node:url';
import {createPrivateDirectory} from './private-storage.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentAdapter, AgentRole, CommandUsageRead, ReconciledTurn, TurnRequest, TurnResult } from './types.js';
import { fault, StdioRpcClient, type RpcConnection, type RpcEvent, type RpcFault } from './rpc-client.js';
import { inspectProcess, sameProcess, saveProcessAudit, type OwnedProcessAudit } from './owned-process-recovery.js';
import { readCodexUsage, unavailableCodexUsage, type CodexUsageSource } from './codex-usage.js';
import type {AgentActivity} from '../../shared/agent-session.js';
import {SessionObservations} from './session-observations.js';

const SERVER = 'butler_orchestrator';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_ITEMS = PAGE_SIZE * MAX_PAGES;
const MAX_TEXT = 1024 * 1024;
const PASSIVE_ITEMS = new Set(['userMessage', 'agentMessage', 'plan', 'reasoning', 'contextCompaction']);
const TERMINAL = new Set(['completed', 'interrupted', 'failed']);
type RecordValue = Record<string, unknown>;
type Config = Record<string, unknown>;
const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 256;
const validTimeout = (value: number) => Number.isSafeInteger(value) && value > 0 && value <= 2 ** 31 - 1;
const validProfileName = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
const fail = (code: string, sent = false): RpcFault => fault(code, code, sent ? 'unknown' : 'not-sent');
function requireValue(condition: unknown, code: string): asserts condition { if (!condition) throw fail(code); }
function safeError(error: unknown, sent = false): RpcFault {
  const value = record(error);
  const code = typeof value.code === 'string' && /^(?:RPC|CODEX)_[A-Z_]{1,60}$/.test(value.code) ? value.code : 'CODEX_OPERATION_FAILED';
  const result = fail(code, sent || value.delivery === 'unknown');
  if (typeof value.rpcCode === 'number' && Number.isSafeInteger(value.rpcCode)) result.rpcCode = value.rpcCode;
  return result;
}

export interface CodexLifecycleEvent {
  type: 'turn.started' | 'turn.completed';
  threadId: string;
  turnId: string;
  status?: string;
  at: number;
  monotonicMs: number;
}
export interface CodexExecutionProfile { model: string; effort: 'low' }
/** Thread configuration confirmations and observed route changes, not a claim
 * about the actual model/effort of every provider response. */
export type CodexProfileEvent =
  | { type: 'thread.profile'; operation: 'start' | 'resume'; threadId: string; status: 'confirmed' | 'rejected';
    model: string | null; modelProvider: string | null; reasoningEffort: string | null; reasonCode: string | null; at: number }
  | { type: 'turn.bound'; threadId: string; turnId: string; source: 'turn/start' | 'reconcile'; at: number }
  | { type: 'model.rerouted'; threadId: string; turnId: string; binding: 'pending' | 'bound';
    fromModel: string | null; toModel: string | null; reason: 'highRiskCyberActivity' | 'unrecognized'; valid: boolean; at: number }
  | { type: 'profile.truncated'; at: number };

export function validateCodexExecutionProfile(value: unknown): asserts value is CodexExecutionProfile {
  const profile = record(value);
  requireValue(Object.keys(profile).length === 2 && Object.hasOwn(profile, 'model') && Object.hasOwn(profile, 'effort')
    && validProfileName(profile.model) && profile.effort === 'low', 'CODEX_INVALID_EXECUTION_PROFILE');
}
export interface OwnedCodexOptions {
  codexBin: string;
  workspace: string;
  diagnosticsDir: string;
  role: AgentRole;
  controlledCode?: boolean;
  projectCode?: boolean;
  ownedThreadIds?: string[];
  mcp?: { command: string; args: string[]; env?: Record<string, string>; tools: string[] };
  turnTimeoutMs?: number;
  rpcTimeoutMs?: number;
  onLifecycle?: (event: CodexLifecycleEvent) => void;
  executionProfile?: CodexExecutionProfile;
  onProfile?: (event: CodexProfileEvent) => void;
  /** Set only by the owned runtime. Standalone adapters have no recovery scope. */
  recoveryDataDir?: string;
}
export interface OwnedProcessLaunch {
  codexBin: string;
  workspace: string;
  diagnosticsDir: string;
  overrides: Config;
  rpcTimeoutMs: number;
  recoveryDataDir?: string;
}
export interface OwnedConnection {
  rpc: RpcConnection;
  stop(): Promise<void>;
  /** An in-memory capability for this exact child, never an arbitrary PID. */
  ownedProcess?: { pid: number; auditPath: string; signalOwned(signal: 'SIGKILL'): void };
}
export interface OwnedCodexDependencies {
  processFactory?: (launch: OwnedProcessLaunch) => Promise<OwnedConnection>;
  /** Host-only test seam. Production always uses the bounded native reader. */
  usageReader?: typeof readCodexUsage;
}

export function codexBaseOverrides(): Config {
  return {
    'features.apps': false, 'features.plugins': false, 'features.shell_tool': false,
    'features.code_mode_host': false, 'features.memories': false, 'features.hooks': false,
    'agents.enabled': false, 'skills.bundled.enabled': false, 'skills.include_instructions': false,
    web_search: 'disabled', notify: [], model_reasoning_summary: 'concise',
  };
}
function childEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value !== undefined
    && /^(?:HOME|USER|LOGNAME|PATH|TMPDIR|TEMP|TMP|SystemRoot|WINDIR|USERPROFILE|APPDATA|LOCALAPPDATA|LANG|LC_[A-Z_]+|SHELL|__CF_USER_TEXT_ENCODING|SSL_CERT_FILE|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i.test(key)));
}

/** Only this detached child's process group is eligible for teardown. */
export async function createOwnedProcess(launch: OwnedProcessLaunch): Promise<OwnedConnection> {
  const source = { dataDir: launch.recoveryDataDir ? realpathSync(launch.recoveryDataDir) : null,
    workspace: realpathSync(launch.workspace), codexBin: realpathSync(launch.codexBin), diagnosticsDir: '' };
  createPrivateDirectory(launch.diagnosticsDir);
  source.diagnosticsDir = realpathSync(launch.diagnosticsDir);
  const controller = inspectProcess(process.pid);
  const directory = mkdtempSync(join(launch.diagnosticsDir, 'codex-'));
  const stderr = openSync(join(directory, 'stderr.log'), 'wx', 0o600);
  const argv = [...Object.entries(launch.overrides).flatMap(([key, value]) => ['-c', `${key}=${JSON.stringify(value)}`]), 'app-server', '--listen', 'stdio://'];
  let child;
  const windows=process.platform==='win32';
  const supervisor=windows?fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../../.local/windows-owned-process/native/CloustraOwnedProcess.exe':'../../native/CloustraOwnedProcess.exe',import.meta.url)):launch.codexBin;
  try { child = spawn(supervisor, windows?[String(process.pid),launch.workspace,launch.codexBin,...argv]:argv, { cwd: launch.workspace, env: childEnvironment(), stdio: ['pipe', 'pipe', stderr], detached: !windows,windowsHide:true }); }
  finally { closeSync(stderr); }
  const ownedPid = child.pid;
  const auditPath = join(directory, 'process-audit.json');
  const audit: OwnedProcessAudit = {
    schemaVersion: 2,
    pid: ownedPid ?? null, processGroupId: ownedPid ?? null, spawnedAt: Date.now(),
    identity: null, closedAt: null,
    controller: controller.kind === 'present' ? controller.identity : null, leader: null,
    source,
    exitObserved: false, processGroupAbsent: false,
  };
  const saveAudit = () => {
    // Diagnostics never alter control flow or grant authority over another PID.
    try { saveProcessAudit(auditPath, audit); } catch { /* Evidence may be unavailable. */ }
  };
  saveAudit();
  child.once('spawn', () => {
    if (ownedPid && process.platform !== 'win32') {
      const inspected = inspectProcess(ownedPid);
      if (inspected.kind === 'present') {
        audit.leader = inspected.identity;
        audit.identity = `${ownedPid} ${inspected.identity.startTime} ${inspected.identity.executable}`;
      }
    }
    saveAudit();
  });
  let exited = false;
  const exit = new Promise<void>((resolve) => {
    const done = () => { exited = true; resolve(); };
    child.once('exit', done); child.once('error', done);
  });
  const rpc = new StdioRpcClient({ input: child.stdout!, output: child.stdin!, timeoutMs: launch.rpcTimeoutMs });
  child.once('error', () => rpc.close());
  const groupAlive = () => {
    if (!ownedPid || ownedPid <= 1) return false;
    if(windows)return !exited;
    try { process.kill(-ownedPid, 0); return true; }
    catch (error) { if (record(error).code === 'ESRCH') return false; throw fail('CODEX_PROCESS_CHECK_FAILED'); }
  };
  const signal = (value: NodeJS.Signals) => {
    if (!groupAlive() || !ownedPid) return;
    // libuv retains this child's Windows process handle; never signal a recycled PID.
    // Closing the supervisor handle ends its anonymous job, including descendants.
    if(windows){child.kill(value);return;}
    try { process.kill(-ownedPid, value); }
    catch (error) { if (record(error).code !== 'ESRCH') throw fail('CODEX_PROCESS_STOP_FAILED'); }
  };
  let stopping: Promise<void> | undefined;
  let retryingStop = false;
  return {
    rpc,
    ...(ownedPid ? { ownedProcess: { pid: ownedPid, auditPath, signalOwned(value: 'SIGKILL') {
      if (value !== 'SIGKILL') throw fail('CODEX_PROCESS_SIGNAL_INVALID');
      if (!groupAlive()) return;
      if(windows){signal(value);return;}
      const current = inspectProcess(ownedPid);
      if (!audit.leader || current.kind !== 'present' || !sameProcess(current.identity, audit.leader)) throw fail('CODEX_PROCESS_IDENTITY_MISMATCH');
      signal(value);
    } } } : {}),
    stop: () => stopping ??= (async () => {
      if (retryingStop && groupAlive()) {
        const current = inspectProcess(ownedPid!);
        if (!audit.leader || current.kind !== 'present' || !sameProcess(current.identity, audit.leader)) throw fail('CODEX_PROCESS_IDENTITY_MISMATCH');
      }
      retryingStop = true;
      rpc.close(); child.stdin?.destroy();
      await Promise.race([exit, delay(1500)]);
      signal('SIGTERM');
      for (let n = 0; n < 15 && groupAlive(); n++) await delay(100);
      signal('SIGKILL');
      for (let n = 0; n < 15 && groupAlive(); n++) await delay(100);
      audit.closedAt = Date.now();
      audit.exitObserved = exited;
      audit.processGroupAbsent = !groupAlive();
      saveAudit();
      if (!exited || !audit.processGroupAbsent) throw fail('CODEX_PROCESS_CLEANUP_FAILED');
    })().catch(error => { stopping = undefined; throw error; }),
  };
}

/** One owner, one stdio process at a time. No delivery or model execution is retried. */
export class OwnedCodexAdapter implements AgentAdapter {
  private sessionListener?: (activity:AgentActivity)=>void;
  private sessionPending=new Map<string,AgentActivity>();
  private sessionTimer?:ReturnType<typeof setTimeout>;
  private sessionObservations=new SessionObservations(activity=>{
    this.sessionPending.set(activity.turnId+':'+activity.id,activity);
    if(!this.sessionTimer)this.sessionTimer=setTimeout(()=>this.flushSession(),200);
  });
  observeSession(listener:(activity:AgentActivity)=>void){this.sessionListener=listener;}
  private flushSession(){
    clearTimeout(this.sessionTimer);this.sessionTimer=undefined;
    if(!this.lifecycle?.persisted)return;
    for(const activity of this.sessionPending.values())if(activity.threadId===this.lifecycle.threadId&&activity.turnId===this.lifecycle.turnId)try{this.sessionListener?.(activity);}catch{/* diagnostic only */}
    this.sessionPending.clear();
  }
  async steer(threadId:string,turnId:string,text:string,requestId:string){
    this.assertOwned(threadId);
    requireValue(this.busy&&this.lifecycle?.threadId===threadId&&this.lifecycle.turnId===turnId,'CODEX_STEER_TURN_CHANGED');
    requireValue(text.trim().length>0&&text.length<=3000&&validId(requestId),'CODEX_STEER_INPUT_INVALID');
    const result=record(await this.rpc().request('turn/steer',{threadId,expectedTurnId:turnId,input:[{type:'text',text}],clientUserMessageId:requestId}));
    requireValue(result.turnId===turnId,'CODEX_STEER_BINDING_MISMATCH');
  }
  private readonly options: Omit<OwnedCodexOptions, 'onLifecycle' | 'onProfile'>;
  private readonly onLifecycle?: (event: CodexLifecycleEvent) => void;
  private readonly onProfile?: (event: CodexProfileEvent) => void;
  private readonly confirmedProfiles = new Set<string>();
  private readonly profileTurns = new Set<string>();
  private readonly profileSeen = new Set<string>();
  private profileTruncated = false;
  private profileReconciliation?: { threadId: string; turnId?: string };
  private lifecycle?: { threadId: string; turnId?: string; persisted: boolean; pending: CodexLifecycleEvent[]; seen: Set<string> };
  private readonly factory: (launch: OwnedProcessLaunch) => Promise<OwnedConnection>;
  private readonly usageReader: typeof readCodexUsage;
  private readonly usageSources = new Map<string, Pick<CodexUsageSource, 'rolloutPath' | 'threadVersion'>>();
  private readonly owned: Set<string>;
  private readonly resumed = new Set<string>();
  private connection?: OwnedConnection;
  private starting?: Promise<void>;
  private closing?: Promise<void>;
  private ready = false;
  private closed = false;
  private busy = false;
  private fatal?: RpcFault;

  constructor(options: OwnedCodexOptions, dependencies: OwnedCodexDependencies = {}) {
    requireValue(isAbsolute(options.codexBin) && isAbsolute(options.workspace) && isAbsolute(options.diagnosticsDir), 'CODEX_ABSOLUTE_PATHS_REQUIRED');
    requireValue(options.recoveryDataDir === undefined || isAbsolute(options.recoveryDataDir), 'CODEX_ABSOLUTE_PATHS_REQUIRED');
    requireValue(options.role === 'main' || options.role === 'worker', 'CODEX_INVALID_ROLE');
    requireValue(validTimeout(options.turnTimeoutMs ?? 180000) && validTimeout(options.rpcTimeoutMs ?? 20000), 'CODEX_INVALID_TIMEOUT');
    requireValue((options.ownedThreadIds ?? []).every(validId), 'CODEX_INVALID_THREAD_ID');
    if (options.executionProfile !== undefined) validateCodexExecutionProfile(options.executionProfile);
    if (options.mcp) {
      requireValue((options.role === 'main'||options.controlledCode===true||options.mcp.tools.every(n=>n==='butler_files'||n==='butler_read_file')) && isAbsolute(options.mcp.command), 'CODEX_INVALID_MCP_CONFIGURATION');
      requireValue(Array.isArray(options.mcp.args) && options.mcp.args.every((arg) => typeof arg === 'string'), 'CODEX_INVALID_MCP_CONFIGURATION');
      requireValue(options.mcp.tools.length > 0 && new Set(options.mcp.tools).size === options.mcp.tools.length
        && options.mcp.tools.every((name) => /^[A-Za-z0-9_-]{1,128}$/.test(name)), 'CODEX_INVALID_MCP_CONFIGURATION');
      requireValue(Object.entries(options.mcp.env ?? {}).every(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string'), 'CODEX_INVALID_MCP_CONFIGURATION');
    }
    // Snapshot caller-owned arrays/maps so permissions cannot change mid-turn.
    requireValue(options.onLifecycle === undefined || typeof options.onLifecycle === 'function', 'CODEX_INVALID_OBSERVER');
    requireValue(options.onProfile === undefined || typeof options.onProfile === 'function', 'CODEX_INVALID_OBSERVER');
    const { onLifecycle, onProfile, ...configuration } = options;
    this.options = structuredClone(configuration);
    this.onLifecycle = onLifecycle;
    this.onProfile = onProfile;
    this.factory = dependencies.processFactory ?? createOwnedProcess;
    this.usageReader = dependencies.usageReader ?? readCodexUsage;
    this.owned = new Set(options.ownedThreadIds ?? []);
  }

  start(): Promise<void> {
    if (this.closed) return Promise.reject(fail('CODEX_CLOSED'));
    return this.starting ??= this.initialize().catch(async (error: unknown) => {
      await this.close(); throw safeError(error);
    });
  }

  private async open(overrides: Config): Promise<RpcConnection> {
    requireValue(!this.closed, 'CODEX_CLOSED');
    const connection = await this.factory({
      codexBin: this.options.codexBin, workspace: this.options.workspace, diagnosticsDir: this.options.diagnosticsDir,
      overrides: structuredClone(overrides), rpcTimeoutMs: this.options.rpcTimeoutMs ?? 20000,
      recoveryDataDir: this.options.recoveryDataDir,
    });
    // close() may run while process creation is still pending. The newly
    // acquired child must still be torn down, even if close already resolved.
    if (this.closed) { await connection.stop(); throw fail('CODEX_CLOSED'); }
    this.connection = connection;
    const rpc = connection.rpc;
    rpc.onEvent((event) => this.observe(event));
    const init = record(await rpc.request('initialize', {
      clientInfo: { name: 'mac_butler_orchestration', title: 'Mac Butler Orchestration', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    }));
    requireValue(typeof init.userAgent === 'string', 'CODEX_INITIALIZE_INVALID');
    rpc.notify('initialized', {});
    return rpc;
  }

  private async initialize(): Promise<void> {
    const profile = this.options.executionProfile;
    let overrides: Config = { ...codexBaseOverrides(), ...(profile ? { model: profile.model, model_reasoning_effort: profile.effort } : {}) };
    let rpc = await this.open(overrides);
    // Never persist or include configuration in errors; it may contain credentials.
    const inherited = record(record(await rpc.request('config/read', { cwd: this.options.workspace, includeLayers: false })).config);
    for (const name of Object.keys(record(inherited.mcp_servers))) {
      requireValue(/^[A-Za-z0-9_-]+$/.test(name), 'CODEX_UNSUPPORTED_MCP_NAME');
      overrides[`mcp_servers.${name}.enabled`] = false;
    }
    for (const name of Object.keys(record(inherited.plugins))) {
      // Codex -c splits dotted keys literally; TOML-style quoted segments create
      // a different plugin whose name includes quote characters (verified on
      // 0.163.0-alpha.10.2). Only proven single-segment names are supported.
      requireValue(/^[A-Za-z0-9_@-]{1,256}$/.test(name), 'CODEX_UNSUPPORTED_PLUGIN_NAME');
      overrides[`plugins.${name}.enabled`] = false;
    }
    const mcp = this.options.mcp;
    // Refuse a same-name inherited transport: merging could retain unrelated
    // env, URL or per-tool approvals that this process does not own.
    requireValue(!mcp || !(SERVER in record(inherited.mcp_servers)), 'CODEX_RESERVED_MCP_NAME_INHERITED');
    if (mcp) {
      overrides = { ...overrides,
        [`mcp_servers.${SERVER}.command`]: mcp.command,
        [`mcp_servers.${SERVER}.args`]: mcp.args,
        [`mcp_servers.${SERVER}.enabled`]: true,
        [`mcp_servers.${SERVER}.required`]: true,
        [`mcp_servers.${SERVER}.default_tools_approval_mode`]: 'auto',
        [`mcp_servers.${SERVER}.enabled_tools`]: mcp.tools,
        [`mcp_servers.${SERVER}.omit_tools_from`]: ['deferred', 'code_mode'],
        [`mcp_servers.${SERVER}.startup_timeout_sec`]: 30,
        [`mcp_servers.${SERVER}.tool_timeout_sec`]: this.options.projectCode ? 210 : 60,
      };
      for (const [name, value] of Object.entries(mcp.env ?? {})) overrides[`mcp_servers.${SERVER}.env.${name}`] = value;
    }
    await this.connection!.stop();
    this.connection = undefined;
    rpc = await this.open(overrides);
    const effective = record(record(await rpc.request('config/read', { cwd: this.options.workspace, includeLayers: false })).config);
    for (const [key, value] of Object.entries(codexBaseOverrides())) {
      const actual = key.split('.').reduce<unknown>((object, part) => record(object)[part], effective);
      requireValue(JSON.stringify(actual) === JSON.stringify(value), 'CODEX_OVERRIDE_NOT_EFFECTIVE');
    }
    if (profile) requireValue(effective.model === profile.model && effective.model_reasoning_effort === profile.effort,
      'CODEX_EXECUTION_PROFILE_CONFIG_MISMATCH');
    requireValue(Object.values(record(effective.plugins)).every((plugin) => record(plugin).enabled === false), 'CODEX_PLUGIN_NOT_DISABLED');
    const enabled = Object.entries(record(effective.mcp_servers)).filter(([, server]) => record(server).enabled !== false);
    requireValue(mcp ? enabled.length === 1 && enabled[0][0] === SERVER : enabled.length === 0, 'CODEX_UNEXPECTED_MCP_CONFIGURATION');
    if (mcp) {
      const config = record(enabled[0][1]);
      for (const [key, value] of Object.entries({ command: mcp.command, args: mcp.args, enabled_tools: mcp.tools, omit_tools_from: ['deferred', 'code_mode'], required: true, default_tools_approval_mode: 'auto' })) {
        requireValue(JSON.stringify(config[key]) === JSON.stringify(value), 'CODEX_MCP_OVERRIDE_NOT_EFFECTIVE');
      }
      for (const [key, value] of Object.entries(mcp.env ?? {})) requireValue(record(config.env)[key] === value, 'CODEX_MCP_OVERRIDE_NOT_EFFECTIVE');
    }
    requireValue(!this.closed, 'CODEX_CLOSED');
    this.ready = true;
  }

  private rpc(): RpcConnection {
    if (this.fatal) throw this.fatal;
    requireValue(this.ready && !this.closed && this.connection, 'CODEX_NOT_READY');
    return this.connection.rpc;
  }
  private assertOwned(threadId: string): void { requireValue(validId(threadId) && this.owned.has(threadId), 'CODEX_UNOWNED_THREAD'); }
  private instructions(): string {
    const tools = this.options.mcp?.tools.map((name) => `mcp__${SERVER}__${name}`).join(', ');
    if(this.options.controlledCode)return `You are the ${this.options.role} agent for a controlled code task. Use only these directly exposed MCP tools: ${tools}. Read/write code only through these tools; ${this.options.role==='worker'?'use code_publish with runTests=true for final testing and publication':'run only code_test'}. Native shell/files/network/plugins/builtin agents remain forbidden. The host code contract is authoritative; begin with code_state, preserve its complete output fields and scope. Unknown receipts require reconciliation, never blind replay. No Git commit or external merge/deploy is permitted. Keep the user informed with short public commentary messages starting exactly with [进度摘要]. Send one before implementing, one after receiving supplemental guidance describing its effect on your own task, and one after validation. Summarize intended action, evidence or blockers in 1-3 sentences, in the user's language; do not provide private reasoning. Report only your own work and do not claim a test passed before its receipt. These commentary messages are separate from and must not alter the required final output schema.`;
    return `You are the ${this.options.role} agent for a bounded text task. ${this.options.mcp?.tools.includes('butler_files')?'Read task materials using butler_files and butler_read_file only. Do not access other files, run shell commands':'Do not read files, run shell commands'}, access the network, change configuration, or delegate through built-in agents. ${tools ? `Use only these explicitly exposed orchestration MCP tools when needed: ${tools}. Their names are known; call them directly without tool discovery.` : 'Do not use any tools; return text based only on the supplied task.'}`;
  }
  private threadParams(): RecordValue {
    const profile = this.options.executionProfile;
    return { cwd: this.options.workspace, sandbox: 'read-only', developerInstructions: this.instructions(),
      config: { model_reasoning_summary: 'concise', ...(profile ? { model_reasoning_effort: profile.effort } : {}) },
      ...(profile ? { model: profile.model } : {}) };
  }
  private validateBinding(response: RecordValue, expected?: string): string {
    const thread = record(response.thread);
    requireValue(validId(thread.id) && (!expected || thread.id === expected), 'CODEX_THREAD_BINDING_INVALID');
    requireValue(typeof response.cwd === 'string' && realpathSync(response.cwd) === realpathSync(this.options.workspace), 'CODEX_THREAD_BINDING_INVALID');
    requireValue(record(response.sandbox).type === 'readOnly' && thread.ephemeral === false, 'CODEX_THREAD_POLICY_INVALID');
    return thread.id;
  }
  private rememberUsageSource(response: RecordValue, threadId: string): void {
    const thread = record(response.thread);
    // A malformed/unsupported usage source must not affect execution. The
    // reader independently checks the header, workspace, version and binary.
    const eligible = (!thread.sessionId || thread.sessionId === threadId)
      && (thread.forkedFromId === undefined || thread.forkedFromId === null);
    this.usageSources.set(threadId, {
      rolloutPath: eligible && typeof thread.path === 'string' ? thread.path : null,
      threadVersion: eligible && typeof thread.cliVersion === 'string' ? thread.cliVersion : null,
    });
  }
  private emitProfile(event: CodexProfileEvent): void {
    if (!this.options.executionProfile) return;
    const key = JSON.stringify({ ...event, at: 0 });
    if (this.profileSeen.has(key)) return;
    if (this.profileSeen.size >= 64) {
      if (this.profileTruncated) return;
      this.profileTruncated = true;
      event = { type: 'profile.truncated', at: Date.now() };
    } else this.profileSeen.add(key);
    try { void Promise.resolve(this.onProfile?.({ ...event })).catch(() => {}); } catch { /* audit availability does not alter execution */ }
  }
  private confirmProfile(response: RecordValue, threadId: string, operation: 'start' | 'resume'): void {
    const profile = this.options.executionProfile;
    if (!profile) return;
    const confirmed = response.model === profile.model && response.reasoningEffort === profile.effort && validProfileName(response.modelProvider);
    this.emitProfile({ type: 'thread.profile', operation, threadId, status: confirmed ? 'confirmed' : 'rejected',
      model: validProfileName(response.model) ? response.model : null,
      modelProvider: validProfileName(response.modelProvider) ? response.modelProvider : null,
      reasoningEffort: validProfileName(response.reasoningEffort) ? response.reasoningEffort : null,
      reasonCode: confirmed ? null : 'CODEX_EXECUTION_PROFILE_UNCONFIRMED', at: Date.now() });
    requireValue(confirmed, 'CODEX_EXECUTION_PROFILE_UNCONFIRMED');
    this.confirmedProfiles.add(threadId);
  }
  private bindProfileTurn(threadId: string, turnId: string, source: 'turn/start' | 'reconcile'): void {
    if (!this.options.executionProfile) return;
    if (this.profileTurns.size < 64) this.profileTurns.add(JSON.stringify([threadId, turnId]));
    this.emitProfile({ type: 'turn.bound', threadId, turnId, source, at: Date.now() });
  }
  async createThread(): Promise<string> {
    try {
      const response = record(await this.rpc().request('thread/start', { ...this.threadParams(), ephemeral: false, serviceName: 'mac-butler-orchestration' }));
      const threadId = this.validateBinding(response);
      this.confirmProfile(response, threadId, 'start');
      this.owned.add(threadId);
      await this.inventory(threadId);
      this.resumed.add(threadId);
      this.rememberUsageSource(response, threadId);
      return threadId;
    } catch (error) { throw safeError(error); }
  }
  async resumeThread(threadId: string): Promise<void> {
    this.assertOwned(threadId);
    if (this.resumed.has(threadId)) return;
    try {
      const response = record(await this.rpc().request('thread/resume', { ...this.threadParams(), threadId, excludeTurns: true }));
      this.validateBinding(response, threadId);
      this.confirmProfile(response, threadId, 'resume');
      await this.inventory(threadId);
      this.resumed.add(threadId);
      this.rememberUsageSource(response, threadId);
    } catch (error) { throw safeError(error); }
  }
  private async inventory(threadId: string): Promise<void> {
    const servers = await this.pages('mcpServerStatus/list', { threadId });
    const active = servers.filter((server) => server.runtimeStatus !== 'disabled');
    requireValue(servers.every((server) => server.runtimeStatus !== 'disabled' || Object.keys(record(server.tools)).length === 0), 'CODEX_DISABLED_MCP_HAS_TOOLS');
    const mcp = this.options.mcp;
    if (!mcp) { requireValue(active.length === 0, 'CODEX_UNEXPECTED_ACTIVE_MCP'); return; }
    requireValue(active.length === 1 && active[0].name === SERVER && active[0].runtimeStatus === 'connected', 'CODEX_UNEXPECTED_ACTIVE_MCP');
    requireValue(JSON.stringify(Object.keys(record(active[0].tools)).sort()) === JSON.stringify([...mcp.tools].sort()), 'CODEX_UNEXPECTED_MCP_TOOLS');
  }
  private allowed(item: RecordValue): boolean {
    if (typeof item.type === 'string' && PASSIVE_ITEMS.has(item.type)) return true;
    return (this.options.role === 'main'||this.options.controlledCode===true) && item.type === 'mcpToolCall' && item.server === SERVER
      && typeof item.tool === 'string' && Boolean(this.options.mcp?.tools.includes(item.tool));
  }
  private emitLifecycle(event: CodexLifecycleEvent): void {
    const active = this.lifecycle;
    if (!active?.persisted || event.threadId !== active.threadId || event.turnId !== active.turnId || active.seen.has(event.type)) return;
    active.seen.add(event.type);
    // Only the narrow immutable-by-copy summary escapes. Observers cannot
    // mutate protocol evidence or fail the execution, including async rejects.
    try { void Promise.resolve(this.onLifecycle?.({ ...event })).catch(() => {}); } catch { /* diagnostic only */ }
  }
  private observe(event: RpcEvent): void {
    const params = record(event.params);
    const active = this.lifecycle;
    if(active&&validId(params.turnId)&&(!active.turnId||params.turnId===active.turnId))this.sessionObservations.observe(event,active.threadId,params.turnId);
    if (this.options.executionProfile && event.method === 'model/rerouted' && validId(params.threadId) && this.owned.has(params.threadId)
      && validId(params.turnId)) {
      const bound = this.profileTurns.has(JSON.stringify([params.threadId, params.turnId]));
      const current = active ?? this.profileReconciliation;
      if (bound || current && current.threadId === params.threadId && (!current.turnId || current.turnId === params.turnId)) {
        // Before ACK the native turn ID is a candidate, never a fabricated
        // command binding. Keep it for a later exact history reconciliation.
        this.emitProfile({ type: 'model.rerouted', threadId: params.threadId, turnId: params.turnId, binding: bound ? 'bound' : 'pending',
          fromModel: validProfileName(params.fromModel) ? params.fromModel : null,
          toModel: validProfileName(params.toModel) ? params.toModel : null,
          reason: params.reason === 'highRiskCyberActivity' ? params.reason : 'unrecognized',
          valid: validProfileName(params.fromModel) && validProfileName(params.toModel) && params.reason === 'highRiskCyberActivity', at: Date.now() });
      }
    }
    const turn = record(params.turn);
    if (active && params.threadId === active.threadId && this.owned.has(active.threadId) && validId(turn.id)
      && (!active.turnId || turn.id === active.turnId)) {
      const type = event.method === 'turn/started' && turn.status === 'inProgress' ? 'turn.started'
        : event.method === 'turn/completed' && typeof turn.status === 'string' && TERMINAL.has(turn.status) ? 'turn.completed' : null;
      if (type) {
        const summary: CodexLifecycleEvent = { type, threadId: active.threadId, turnId: turn.id,
          status: turn.status as string, at: Date.now(), monotonicMs: performance.now() };
        if (active.persisted) this.emitLifecycle(summary);
        else if (active.pending.length < 32) active.pending.push(summary);
      }
    }
    if (typeof params.threadId !== 'string' || !this.owned.has(params.threadId) || !params.item) return;
    if (!this.allowed(record(params.item))) {
      this.fatal = fail('CODEX_UNEXPECTED_ACTION_ITEM', true);
      // Do not throw through an observer. Close the transport to wake waiters,
      // then stop only our process group, including its owned MCP child.
      this.connection?.rpc.close();
      void this.connection?.stop().catch(() => { /* close() reports teardown failure. */ });
    }
  }
  private async pages(method: string, params: RecordValue): Promise<RecordValue[]> {
    const rows: RecordValue[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = record(await this.rpc().request(method, { ...params, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) }));
      requireValue(Array.isArray(response.data) && response.data.length <= PAGE_SIZE, 'CODEX_HISTORY_INVALID');
      for (const entry of response.data) {
        requireValue(entry !== null && typeof entry === 'object' && !Array.isArray(entry), 'CODEX_HISTORY_INVALID');
        rows.push(record(entry));
      }
      requireValue(rows.length <= MAX_ITEMS, 'CODEX_HISTORY_LIMIT');
      if (response.nextCursor == null) return rows;
      requireValue(validId(response.nextCursor) && !seen.has(response.nextCursor), 'CODEX_HISTORY_CURSOR_INVALID');
      cursor = response.nextCursor; seen.add(cursor);
    }
    throw fail('CODEX_HISTORY_LIMIT');
  }
  private async items(threadId: string, turnId?: string): Promise<RecordValue[]> {
    const rows = await this.pages('thread/items/list', { threadId, ...(turnId ? { turnId } : {}), sortDirection: 'asc' });
    for (const entry of rows) {
      requireValue(validId(entry.turnId) && (!turnId || entry.turnId === turnId) && typeof record(entry.item).type === 'string', 'CODEX_ITEM_TURN_MISMATCH');
      requireValue(this.allowed(record(entry.item)), 'CODEX_UNEXPECTED_ACTION_ITEM');
    }
    return rows;
  }
  private async terminal(threadId: string, turnId: string, status: string): Promise<TurnResult> {
    requireValue(TERMINAL.has(status), 'CODEX_TERMINAL_STATUS_INVALID');
    const entries = await this.items(threadId, turnId);
    for(const entry of entries)this.sessionObservations.observe({method:'item/completed',params:{threadId,turnId,item:entry.item},sequence:0},threadId,turnId);
    const messages = entries.map((entry) => record(entry.item)).filter((item) => item.type === 'agentMessage' && item.phase === 'final_answer');
    requireValue(status === 'completed' ? messages.length === 1 : messages.length === 0, 'CODEX_FINAL_ANSWER_AMBIGUOUS');
    if (messages.length) requireValue(typeof messages[0].text === 'string' && Buffer.byteLength(messages[0].text) <= MAX_TEXT, 'CODEX_FINAL_ANSWER_INVALID');
    return { threadId, turnId, status: status as TurnResult['status'], text: messages.length ? messages[0].text as string : null };
  }
  async runTurn(request: TurnRequest, onAccepted: (turnId: string) => void | Promise<void>): Promise<TurnResult> {
    this.assertOwned(request.threadId);
    requireValue(this.resumed.has(request.threadId), 'CODEX_THREAD_NOT_RESUMED');
    requireValue(!this.options.executionProfile || this.confirmedProfiles.has(request.threadId), 'CODEX_EXECUTION_PROFILE_UNCONFIRMED');
    requireValue(validId(request.clientMessageId) && validId(request.commandId) && typeof request.input === 'string'
      && request.input.length > 0 && Buffer.byteLength(request.input) <= MAX_TEXT, 'CODEX_TURN_INPUT_INVALID');
    requireValue(!this.busy, 'CODEX_TURN_ALREADY_ACTIVE');
    const rpc = this.rpc();
    this.busy = true;
    this.sessionObservations.clear();this.sessionPending.clear();
    this.lifecycle = { threadId: request.threadId, persisted: false, pending: [], seen: new Set() };
    let sent = false;
    try {
      const after = rpc.cursor;
      sent = true;
      const response = record(await rpc.request('turn/start', {
        threadId: request.threadId, input: [{ type: 'text', text: request.input }], clientUserMessageId: request.clientMessageId,
        effort: this.options.executionProfile?.effort ?? 'low', summary: 'concise', ...(this.options.executionProfile ? { model: this.options.executionProfile.model } : {}),
        ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
      }));
      const turnId = record(response.turn).id;
      requireValue(validId(turnId), 'CODEX_TURN_ID_MISSING');
      this.lifecycle.turnId = turnId;
      // Persist acceptance immediately, before waiting on notifications/history.
      await onAccepted(turnId);
      this.bindProfileTurn(request.threadId, turnId, 'turn/start');
      this.lifecycle.persisted = true;
      this.flushSession();
      for (const event of this.lifecycle.pending) this.emitLifecycle(event);
      this.lifecycle.pending = [];
      if (this.fatal) throw this.fatal;
      let event: RpcEvent;
      try {
        event = await rpc.waitForEvent((value) => {
          const params = record(value.params);
          return value.method === 'turn/completed' && params.threadId === request.threadId && record(params.turn).id === turnId;
        }, { after, timeoutMs: this.options.turnTimeoutMs ?? 180000 });
      } catch (error) {
        if (this.fatal) throw this.fatal;
        const reconciled = await this.reconcile(request.threadId, request.clientMessageId, turnId);
        if (reconciled.kind === 'terminal') return reconciled.result;
        throw error;
      }
      const status = record(record(event.params).turn).status;
      requireValue(typeof status === 'string', 'CODEX_TERMINAL_STATUS_INVALID');
      return await this.terminal(request.threadId, turnId, status);
    } catch (error) { throw safeError(this.fatal ?? error, sent); }
    finally { this.flushSession();clearTimeout(this.sessionTimer);this.sessionPending.clear();this.busy = false; this.lifecycle = undefined; }
  }
  async reconcile(threadId: string, clientMessageId: string, turnId: string | null): Promise<ReconciledTurn> {
    this.assertOwned(threadId);
    requireValue(validId(clientMessageId) && (turnId === null || validId(turnId)), 'CODEX_RECONCILE_INPUT_INVALID');
    this.profileReconciliation = { threadId, ...(turnId ? { turnId } : {}) };
    try {
      await this.resumeThread(threadId);
      let exact = turnId;
      if (!exact) {
        const matches = (await this.items(threadId)).filter((entry) => {
          const item = record(entry.item); return item.type === 'userMessage' && item.clientId === clientMessageId;
        });
        if (matches.length === 0) return { kind: 'not_found' };
        if (matches.length !== 1) return { kind: 'ambiguous' };
        exact = matches[0].turnId as string;
      }
      const turns = (await this.pages('thread/turns/list', { threadId, sortDirection: 'asc' })).filter((turn) => turn.id === exact);
      if (turns.length === 0) return { kind: 'not_found' };
      if (turns.length !== 1) return { kind: 'ambiguous' };
      this.bindProfileTurn(threadId, exact, 'reconcile');
      const status = turns[0].status;
      if (status === 'inProgress') return { kind: 'running', turnId: exact };
      if (typeof status === 'string' && TERMINAL.has(status)) return { kind: 'terminal', result: await this.terminal(threadId, exact, status) };
      return { kind: 'ambiguous' };
    } catch (error) { throw safeError(error, true); }
    finally { this.profileReconciliation = undefined; }
  }
  async readFailedTurn(threadId:string,turnId:string):Promise<TurnResult|null> {
    this.assertOwned(threadId);
    requireValue(validId(turnId),'CODEX_RECONCILE_INPUT_INVALID');
    const response=record(await this.rpc().request('thread/read',{threadId,includeTurns:false}));
    const thread=record(response.thread);
    requireValue(thread.id===threadId&&thread.originator==='mac_butler_orchestration','CODEX_THREAD_BINDING_MISMATCH');
    const turns=(await this.pages('thread/turns/list',{threadId,sortDirection:'asc'})).filter(turn=>turn.id===turnId);
    if(turns.length!==1)return null;
    const status=turns[0].status;
    return status==='interrupted'||status==='failed'?this.terminal(threadId,turnId,status):null;
  }
  async interrupt(threadId: string, turnId: string): Promise<void> {
    this.assertOwned(threadId);
    requireValue(validId(turnId) && this.resumed.has(threadId), 'CODEX_INTERRUPT_INPUT_INVALID');
    try { await this.rpc().request('turn/interrupt', { threadId, turnId }); }
    catch (error) { throw safeError(error, true); }
  }
  async readUsage(threadId: string, turnId: string): Promise<CommandUsageRead> {
    // This method deliberately needs no live RPC connection and never resumes
    // or creates a thread. Runtime calls it after its owned process is closed.
    if (!validId(threadId) || !validId(turnId) || !this.owned.has(threadId)) {
      return unavailableCodexUsage(threadId, turnId, 'CODEX_USAGE_BINDING_INVALID');
    }
    if (this.closed && !this.closing) return unavailableCodexUsage(threadId, turnId, 'CODEX_USAGE_CLEANUP_INCOMPLETE');
    if (!this.closed) return unavailableCodexUsage(threadId, turnId, 'CODEX_USAGE_NOT_CLOSED');
    try { await this.closing; }
    catch { return unavailableCodexUsage(threadId, turnId, 'CODEX_USAGE_CLEANUP_INCOMPLETE'); }
    const source = this.usageSources.get(threadId);
    if (!source) return unavailableCodexUsage(threadId, turnId, 'CODEX_USAGE_PATH_MISSING');
    try {
      return await this.usageReader({ codexBin: this.options.codexBin, workspace: this.options.workspace, threadId, turnId, ...source });
    } catch { return unavailableCodexUsage(threadId, turnId, 'CODEX_USAGE_READ_FAILED'); }
  }
  close(): Promise<void> {
    this.closed = true; this.ready = false;
    return this.closing ??= (async () => {
      try { await this.connection?.stop(); this.connection = undefined; }
      catch { throw fail('CODEX_PROCESS_CLEANUP_FAILED'); }
    })().catch(error => { this.closing = undefined; throw error; });
  }
}
