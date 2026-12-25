import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OwnedCodexAdapter, validateCodexExecutionProfile, type CodexLifecycleEvent, type CodexProfileEvent, type OwnedCodexDependencies, type OwnedCodexOptions } from './codex-adapter.js';
import type { AdapterFactory } from './runtime.js';
import type { AgentRole } from './types.js';
import { orchestrationToolsForRun } from './tools.js';
import { recoverOwnedProcesses } from './owned-process-recovery.js';

const require = createRequire(import.meta.url);
const key = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
function privateDirectory(directory: string) {
  createPrivateDirectory(directory);
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || !privatePath(directory,stat)) fail('UNSAFE_STORAGE');
}
function savePrivate(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}
export interface OwnedLifecycleContext {
  runId: string;
  commandId: string;
  role: AgentRole;
  invocationId: string;
  kind?: 'consultation';
  consultationId?: string;
  consultationAttempt?: 1 | 2;
}
export interface OwnedRuntimeOptions {
  receiptMode?: 'compact-v1';
  workflowMode?: 'reuse-v1';
  codexBin: string;
  dataDir: string;
  dbPath: string;
  onLifecycle?: (event: CodexLifecycleEvent, context: OwnedLifecycleContext) => void;
  onProfile?: (event: CodexProfileEvent, context: OwnedLifecycleContext) => void;
  dependenciesForCommand?: (...args: Parameters<AdapterFactory>) => OwnedCodexDependencies;
  codeFaultInjection?: import('./code-fault.js').CodeFaultInjection;
  adapterOptions?: Pick<OwnedCodexOptions, 'turnTimeoutMs' | 'rpcTimeoutMs'>;
}
export type OwnedAdapterFactory = AdapterFactory & { prepareRecovery(): Promise<void> };
/** Compiled deployments launch plain Node; tsx is needed only for source development. */
export function orchestrationMcpLaunch() {
  const source = import.meta.url.endsWith('.ts');
  const entry = fileURLToPath(new URL(source ? './mcp-entry.ts' : './mcp-entry.js', import.meta.url));
  if (!existsSync(entry)) fail('MCP_ENTRY_MISSING');
  return { command: process.execPath, args: source ? ['--import', require.resolve('tsx'), entry] : [entry] };
}
export function createOwnedAdapterFactory(options: OwnedRuntimeOptions): OwnedAdapterFactory {
  if (![options.codexBin, options.dataDir, options.dbPath].every(isAbsolute)) fail('ABSOLUTE_RUNTIME_PATHS_REQUIRED');
  privateDirectory(options.dataDir);
  // One host process clock domain. Never compare monotonic times across restarts.
  const invocationId = `invocation-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const launch = orchestrationMcpLaunch();
  const factory: AdapterFactory = (command, lease, snapshot) => {
    if(snapshot.run.gatewayContract&&command.role==='worker')fail('GATEWAY_FACTORY_REQUIRED');
    const contract = snapshot.run.executionContract;
    const executionProfile = contract ? { model: contract.model, effort: contract.effort } : undefined;
    if (executionProfile) validateCodexExecutionProfile(executionProfile);
    const consultation = command.kind === 'consultation';
    if (consultation && (command.role !== 'worker' || command.workerProtocol !== 'consultation-v1'
      || typeof command.consultationId !== 'string' || !command.consultationId || command.consultationId.length > 200
      || command.consultationAttempt !== 1 && command.consultationAttempt !== 2)) fail('INVALID_CONSULTATION_COMMAND');
    if (!consultation && (command.workerProtocol === 'consultation-v1' || command.consultationId !== undefined
      || command.consultationAttempt !== undefined)) fail('INVALID_CONSULTATION_COMMAND');
    if (consultation && command.threadId && snapshot.commands.some(other => other.id !== command.id && other.threadId === command.threadId)) {
      fail('CONSULTATION_THREAD_REUSED');
    }
    // A consultation never borrows a task workspace or native worker thread.
    // Reconciliation alone reuses this exact command's persisted thread binding.
    const workKey = consultation ? join('consultations', key(command.consultationId!), String(command.consultationAttempt))
      : command.role === 'main' ? 'main' : key(command.taskId!);
    const workspace = join(options.dataDir, 'workspaces', key(lease.runId), workKey);
    const diagnosticsDir = join(options.dataDir, 'diagnostics', invocationId, `${key(command.id)}-${randomUUID().slice(0, 8)}`);
    privateDirectory(workspace);
    privateDirectory(diagnosticsDir);
    const context: OwnedLifecycleContext = { runId: lease.runId, commandId: command.id, role: command.role, invocationId,
      ...(consultation ? { kind: 'consultation', consultationId: command.consultationId, consultationAttempt: command.consultationAttempt } : {}) };
    const telemetry = { ...context, events: [] as CodexLifecycleEvent[], truncated: false };
    const telemetryPath = join(diagnosticsDir, 'lifecycle.json');
    savePrivate(telemetryPath, telemetry);
    const profileAudit = executionProfile ? { schemaVersion: 1, ...context, requested: { ...executionProfile },
      events: [] as CodexProfileEvent[], truncated: false } : undefined;
    const profilePath = join(diagnosticsDir, 'profile.json');
    if (profileAudit) savePrivate(profilePath, profileAudit);
    const threadId = command.threadId ?? (command.role === 'main' ? snapshot.run.mainThreadId : null);
    return new OwnedCodexAdapter({
      codexBin: options.codexBin, workspace, diagnosticsDir, role: command.role,
      recoveryDataDir: options.dataDir,
      ...(snapshot.run.codeContract&&!consultation?{controlledCode:true}:{}),
      projectCode: !!snapshot.run.codeContract?.project,
      turnTimeoutMs: options.adapterOptions?.turnTimeoutMs??(snapshot.run.codeContract?.project?900000:undefined),
      rpcTimeoutMs: options.adapterOptions?.rpcTimeoutMs,
      ownedThreadIds: threadId ? [threadId] : [],
      ...(executionProfile ? { executionProfile, onProfile(event: CodexProfileEvent) {
        if (event.type === 'profile.truncated') profileAudit!.truncated = true;
        else if (profileAudit!.events.length < 64) profileAudit!.events.push({ ...event });
        else profileAudit!.truncated = true;
        savePrivate(profilePath, profileAudit);
        options.onProfile?.({ ...event }, context);
      } } : {}),
      onLifecycle(event) {
        if (telemetry.events.length < 32) telemetry.events.push({ ...event });
        else telemetry.truncated = true;
        savePrivate(telemetryPath, telemetry);
        options.onLifecycle?.(event, context);
      },
      ...(command.role === 'main'||(snapshot.run.codeContract||snapshot.run.fileBundle)&&!consultation ? { mcp: {
        ...launch,
        env: {
          BUTLER_ORCHESTRATION_DB: options.dbPath, BUTLER_ORCHESTRATION_RUN: lease.runId,
          BUTLER_ORCHESTRATION_COMMAND: command.id, BUTLER_ORCHESTRATION_OWNER: lease.owner,
          BUTLER_ORCHESTRATION_EPOCH: String(lease.epoch), BUTLER_ORCHESTRATION_ROLE:command.role,
          BUTLER_ORCHESTRATION_RECEIPT_MODE: options.receiptMode??'',
          BUTLER_ORCHESTRATION_WORKFLOW_MODE: options.workflowMode??'',
          ...(snapshot.run.codeContract&&options.codeFaultInjection?{BUTLER_ORCHESTRATION_CODE_FAULT:JSON.stringify(options.codeFaultInjection)}:{}),
        },
        tools: orchestrationToolsForRun(snapshot.run,command.role,options.receiptMode,options.workflowMode).map(tool => tool.name),
      } } : {}),
    }, options.dependenciesForCommand?.(command, lease, snapshot));
  };
  return Object.assign(factory, { async prepareRecovery() {
    const report = await recoverOwnedProcesses({ dataDir: options.dataDir, codexBin: options.codexBin });
    const recoveryDir = join(options.dataDir, 'recovery');
    privateDirectory(recoveryDir);
    savePrivate(join(recoveryDir, `${invocationId}-${randomUUID().slice(0, 8)}.json`), report);
    if (report.blocked) fail('OWNED_PROCESS_RECOVERY_BLOCKED');
  } });
}
