import { execFileSync } from 'node:child_process';
import {privatePath} from '../../shared/private-files.mjs';
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface ProcessIdentity {
  pid: number;
  parentPid: number;
  processGroupId: number;
  startTime: string;
  executable: string;
  cwd: string;
}
export type ProcessInspection = { kind: 'absent' } | { kind: 'unknown' } | { kind: 'present'; identity: ProcessIdentity };
export interface OwnedProcessAudit {
  schemaVersion: 2;
  pid: number | null;
  processGroupId: number | null;
  spawnedAt: number;
  identity: string | null;
  controller: ProcessIdentity | null;
  leader: ProcessIdentity | null;
  source: { dataDir: string | null; workspace: string; codexBin: string; diagnosticsDir: string };
  closedAt: number | null;
  exitObserved: boolean;
  processGroupAbsent: boolean;
  recovery?: { checkedAt: number; processGroupAbsent: boolean; signals: string[] };
}
const code = (error: unknown) => (error as { code?: string })?.code;
const validPid = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 1;
const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const inside = (root: string, path: string) => { const part = relative(root, path); return Boolean(part) && !part.startsWith(`..${sep}`) && part !== '..' && !isAbsolute(part); };
function fail(value: string): never { throw Object.assign(new Error(value), { code: value }); }

/** A failed inspection is never treated as proof that a process is dead. */
export function inspectProcess(pid: number): ProcessInspection {
  if (!validPid(pid)) return { kind: 'unknown' };
  try { process.kill(pid, 0); } catch (error) { return { kind: code(error) === 'ESRCH' ? 'absent' : 'unknown' }; }
  if(process.platform==='win32')return {kind:'unknown'};
  try {
    const line = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'pid=,ppid=,pgid=,lstart=,comm='], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C' },
    }).trim();
    const match = /^(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(.+)$/.exec(line);
    if (!match || Number(match[1]) !== pid) return { kind: 'unknown' };
    let executable: string, cwd: string;
    if (process.platform === 'linux') {
      executable = realpathSync(readlinkSync(`/proc/${pid}/exe`));
      cwd = realpathSync(readlinkSync(`/proc/${pid}/cwd`));
    } else if (process.platform === 'darwin') {
      // `ps comm` may be just `node`, and argv[0] is caller-controlled. Ask
      // libproc for the executable path; never weaken this to basename checks.
      executable = realpathSync(execFileSync('/usr/bin/python3', ['-c',
        'import ctypes,sys; p=ctypes.CDLL("/usr/lib/libproc.dylib"); b=ctypes.create_string_buffer(4096); n=p.proc_pidpath(int(sys.argv[1]),b,len(b)); sys.exit(1) if n<=0 else print(b.value.decode())', String(pid)],
      { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }).trim());
      const rows = execFileSync('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
        encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'],
      }).split('\n').filter(row => row.startsWith('n'));
      if (rows.length !== 1) return { kind: 'unknown' };
      cwd = realpathSync(rows[0].slice(1));
    } else return { kind: 'unknown' };
    return { kind: 'present', identity: { pid, parentPid: Number(match[2]), processGroupId: Number(match[3]), startTime: match[4].replace(/\s+/g, ' '), executable, cwd } };
  } catch {
    try { process.kill(pid, 0); } catch (error) { if (code(error) === 'ESRCH') return { kind: 'absent' }; }
    return { kind: 'unknown' };
  }
}

export function sameProcess(left: ProcessIdentity, right: ProcessIdentity): boolean {
  return left.pid === right.pid && left.startTime === right.startTime && left.executable === right.executable
    && left.processGroupId === right.processGroupId && left.cwd === right.cwd;
}
function identity(value: unknown): ProcessIdentity | null {
  const v = object(value);
  return validPid(v.pid) && Number.isSafeInteger(v.parentPid) && validPid(v.processGroupId)
    && typeof v.startTime === 'string' && v.startTime.length > 0 && v.startTime.length <= 100
    && typeof v.executable === 'string' && isAbsolute(v.executable) && typeof v.cwd === 'string' && isAbsolute(v.cwd)
    ? v as unknown as ProcessIdentity : null;
}
export function processGroupExists(pgid: number): boolean {
  if (!validPid(pgid)) fail('OWNED_PROCESS_IDENTITY_INVALID');
  // Windows audits name the job supervisor. Its death closes the kill-on-close
  // job; a still-live or reused PID remains blocked rather than being signalled.
  try { process.kill(process.platform==='win32'?pgid:-pgid, 0); return true; } catch (error) {
    if (code(error) === 'ESRCH') return false;
    return fail('OWNED_PROCESS_CHECK_FAILED');
  }
}
export function saveProcessAudit(path: string, value: OwnedProcessAudit): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
export interface OwnedRecoveryEntry {
  auditPath: string;
  pid: number | null;
  processGroupId: number | null;
  status: 'already_absent' | 'recovered' | 'blocked';
  reason: string | null;
  controllerDead: boolean;
  leaderMatched: boolean;
  scopeMatched: boolean;
  processGroupAbsent: boolean;
  signals: ('SIGTERM' | 'SIGKILL')[];
}
export interface OwnedRecoveryReport { checkedAt: number; blocked: boolean; entries: OwnedRecoveryEntry[] }
export interface OwnedRecoveryOptions { dataDir: string; codexBin?: string }

/** Only audits below this one data root are considered. No historical roots are searched. */
export async function recoverOwnedProcesses(options: OwnedRecoveryOptions): Promise<OwnedRecoveryReport> {
  if (!isAbsolute(options.dataDir) || options.codexBin !== undefined && !isAbsolute(options.codexBin)) fail('ABSOLUTE_RUNTIME_PATHS_REQUIRED');
  const root = realpathSync(options.dataDir);
  const rootStat = lstatSync(options.dataDir);
  if (!rootStat.isDirectory() || !privatePath(options.dataDir,rootStat)) fail('UNSAFE_STORAGE');
  const diagnostics = join(root, 'diagnostics');
  const report: OwnedRecoveryReport = { checkedAt: Date.now(), blocked: false, entries: [] };
  const paths: string[] = [];
  let visited = 0;
  function walk(directory: string, depth: number) {
    if (depth > 4 || ++visited > 4096) fail('OWNED_PROCESS_AUDIT_LIMIT');
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || !privatePath(directory,stat)) fail('UNSAFE_STORAGE');
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) fail('UNSAFE_STORAGE');
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.name === 'process-audit.json') paths.push(path);
    }
  }
  try { walk(diagnostics, 0); } catch (error) { if (code(error) !== 'ENOENT') throw error; }
  if (paths.length > 1024) fail('OWNED_PROCESS_AUDIT_LIMIT');
  for (const path of paths.sort()) {
    const entry: OwnedRecoveryEntry = { auditPath: path, pid: null, processGroupId: null, status: 'blocked', reason: null,
      controllerDead: false, leaderMatched: false, scopeMatched: false, processGroupAbsent: false, signals: [] };
    report.entries.push(entry);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink!==1 || !privatePath(path,stat) || stat.size > 65536) fail('OWNED_PROCESS_AUDIT_INVALID');
      const audit = object(JSON.parse(readFileSync(path, 'utf8')));
      entry.pid = validPid(audit.pid) ? audit.pid : null;
      entry.processGroupId = validPid(audit.processGroupId) ? audit.processGroupId : null;
      if (!entry.pid || entry.processGroupId !== entry.pid) fail('OWNED_PROCESS_IDENTITY_INVALID');
      if (!processGroupExists(entry.processGroupId)) { entry.status = 'already_absent'; entry.processGroupAbsent = true; continue; }
      const leader = identity(audit.leader), controller = identity(audit.controller), source = object(audit.source);
      if (audit.schemaVersion !== 2 || !leader || !controller) fail('OWNED_PROCESS_OWNERSHIP_MISSING');
      if (leader.pid !== entry.pid || leader.processGroupId !== entry.pid || leader.parentPid !== controller.pid || controller.pid === leader.pid) fail('OWNED_PROCESS_IDENTITY_INVALID');
      if (source.dataDir !== root || typeof source.workspace !== 'string' || typeof source.diagnosticsDir !== 'string'
        || typeof source.codexBin !== 'string' || !inside(join(root, 'workspaces'), source.workspace)
        || !inside(diagnostics, source.diagnosticsDir) || !inside(source.diagnosticsDir, path)
        || realpathSync(source.workspace) !== source.workspace || realpathSync(source.diagnosticsDir) !== source.diagnosticsDir
        || realpathSync(source.codexBin) !== source.codexBin || source.workspace !== leader.cwd || source.codexBin !== leader.executable
        || options.codexBin !== undefined && realpathSync(options.codexBin) !== source.codexBin) fail('OWNED_PROCESS_SCOPE_MISMATCH');
      entry.scopeMatched = true;
      const ownerNow = inspectProcess(controller.pid);
      if (ownerNow.kind === 'unknown') fail('OWNED_PROCESS_CONTROLLER_UNVERIFIED');
      if (ownerNow.kind === 'present' && ownerNow.identity.startTime === controller.startTime) fail('OWNED_PROCESS_CONTROLLER_ALIVE');
      entry.controllerDead = true;
      const checkLeader = () => {
        const current = inspectProcess(leader.pid);
        if (current.kind === 'absent') fail('OWNED_PROCESS_LEADER_ABSENT');
        if (current.kind !== 'present' || !sameProcess(current.identity, leader)) fail('OWNED_PROCESS_LEADER_MISMATCH');
        entry.leaderMatched = true;
      };
      const signal = (value: 'SIGTERM' | 'SIGKILL') => {
        if (!processGroupExists(leader.processGroupId)) return;
        checkLeader(); // Revalidate immediately before every destructive action.
        try { process.kill(-leader.processGroupId, value); entry.signals.push(value); }
        catch (error) { if (code(error) !== 'ESRCH') throw error; }
      };
      checkLeader();
      signal('SIGTERM');
      for (let n = 0; n < 20 && processGroupExists(leader.processGroupId); n++) await delay(100);
      signal('SIGKILL');
      for (let n = 0; n < 20 && processGroupExists(leader.processGroupId); n++) await delay(100);
      entry.processGroupAbsent = !processGroupExists(leader.processGroupId);
      if (!entry.processGroupAbsent) fail('OWNED_PROCESS_CLEANUP_FAILED');
      entry.status = 'recovered';
      // Recovery proves group absence, not that this process observed its child exit.
      saveProcessAudit(path, { ...audit, closedAt: Date.now(), processGroupAbsent: true,
        recovery: { checkedAt: report.checkedAt, processGroupAbsent: true, signals: entry.signals } } as unknown as OwnedProcessAudit);
    } catch (error) {
      entry.reason = /^OWNED_PROCESS_[A-Z_]+$/.test(code(error) ?? '') ? code(error)! : 'OWNED_PROCESS_AUDIT_UNVERIFIED';
      report.blocked = true;
    }
  }
  return report;
}
