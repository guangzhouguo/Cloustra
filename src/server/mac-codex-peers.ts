import {execFile} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {posix as path} from 'node:path';
import {promisify} from 'node:util';

export type MacPeerState = 'shared' | 'closed' | 'sidecar' | 'separate' | 'unknown';
const execute = promisify(execFile);
const limits = {timeout: 2000, maxBuffer: 4 * 1024 * 1024};
type Process = {pid: number; parent: number; executable: string};

function desktopClients(rows: Process[], desktop: string) {
  const mains = new Set(rows.filter(row => row.executable === desktop).map(row => row.pid));
  const clients = new Set(mains);
  const versions = path.join(path.dirname(desktop), '../Frameworks/Codex Framework.framework/Versions');
  for (const row of rows) {
    if (!mains.has(row.parent)) continue;
    const helper = path.relative(versions, row.executable);
    if (/^\d+(?:\.\d+)*\/Helpers\/Codex \(Aperitif\)\.app\/Contents\/MacOS\/Codex \(Aperitif\)$/.test(helper)) clients.add(row.pid);
  }
  return clients;
}

// Only ask for PIDs, never command lines or environments. Spot and independent
// stdio servers can also have Node children and are not desktop sidecars.
async function hasSidecar(rows: Process[], clients: Set<number>) {
  const servers = new Set(rows.filter(row => clients.has(row.parent) && path.basename(row.executable) === 'codex').map(row => row.pid));
  const candidates = rows.filter(row => servers.has(row.parent) && path.basename(row.executable) === 'node');
  if (!candidates.length) return false;
  try {
    const {stdout} = await execute('/usr/bin/pgrep', ['-P', [...servers].join(','), '-f',
      '^(.*/)?node[[:space:]]+(.*/)?codex-desktop-sidecar[.]mjs[[:space:]]+serve[[:space:]]'], limits);
    const matches = new Set(stdout.trim().split(/\s+/).map(Number));
    return candidates.some(row => matches.has(row.pid));
  } catch (error) {
    if ((error as {code?: unknown}).code === 1) return false;
    throw error;
  }
}

function isDaemon(executable: string, desktop: string) {
  const resources = path.join(path.dirname(desktop), '../Resources');
  const binary = path.normalize(executable);
  if (binary === path.join(resources, 'codex') ||
      binary === path.join(resources, 'codex-cli/CodexCLI.app/Contents/MacOS/codex')) return true;
  return /\/packages\/app-server-daemon\/releases\/[^/]+\/(?:bin\/codex|CodexCLI\.app\/Contents\/MacOS\/codex)$/.test(binary);
}

// With Darwin lsof, each accepted socket is listed under the bound pathname.
// The client NAME points to that specific server-side device, not the listener.
function matchSockets(raw: string, target: string, rows: Process[], clients: Set<number>, hostPid: number, desktopExecutable: string): MacPeerState {
  const owners = new Set<number>();
  const endpoints = new Set<string>();
  const host = new Set<string>();
  const desktop = new Set<string>();
  let pid = 0;
  for (const record of raw.split('\0\n')) {
    if (record.startsWith('p')) { pid = Number(record.slice(1)); continue; }
    if (!record.startsWith('f')) continue;
    const fields = record.split('\0');
    const device = fields.find(f => f.startsWith('d'))?.slice(1);
    const name = fields.find(f => f.startsWith('n'))?.slice(1);
    if (name === target) {
      owners.add(pid);
      if (device && /^0x[\da-f]+$/i.test(device) && !/^0x0+$/i.test(device)) endpoints.add(device);
    } else if (name?.startsWith('->')) {
      if (pid === hostPid) host.add(name.slice(2));
      if (clients.has(pid)) desktop.add(name.slice(2));
    }
  }
  const daemon = rows.find(row => owners.has(row.pid));
  if (owners.size !== 1 || !daemon || !endpoints.size) return 'unknown';
  if (!isDaemon(daemon.executable, desktopExecutable)) return 'unknown';
  for (const id of host) {
    if (endpoints.has(id) && [...desktop].some(other => other !== id && endpoints.has(other))) return 'shared';
  }
  return 'separate';
}

/** Read-only snapshot of the two clients of the already verified control socket. */
export async function inspectMacCodexPeers(desktopExecutable: string, socketPath: string, hostPid = process.pid): Promise<MacPeerState> {
  const uid = process.getuid?.();
  if (process.platform !== 'darwin' || uid === undefined || !path.isAbsolute(desktopExecutable)) return 'unknown';
  try {
    const {stdout} = await execute('/bin/ps', ['-U', String(uid), '-x', '-ww', '-o', 'pid=,ppid=,comm='], limits);
    const rows: Process[] = [];
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      if (!match) return 'unknown';
      rows.push({pid: Number(match[1]), parent: Number(match[2]), executable: match[3]});
    }
    if (!rows.some(row => row.pid === hostPid)) return 'unknown';
    const clients = desktopClients(rows, desktopExecutable);
    if (!clients.size) return 'closed';
    if (await hasSidecar(rows, clients)) return 'sidecar';
    const target = await realpath(socketPath);
    const sockets = await execute('/usr/sbin/lsof', ['-nP', '-a', '-u', String(uid), '-U', '-Fpfdn0'], limits);
    return matchSockets(sockets.stdout, target, rows, clients, hostPid, desktopExecutable);
  } catch { return 'unknown'; }
}
