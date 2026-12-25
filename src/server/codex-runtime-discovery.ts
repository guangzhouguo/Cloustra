import {execFile} from 'node:child_process';
import {readdir, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import type {CodexBridgeConfig, ManagedProcess} from './codex-bridge.js';

export interface RuntimeDiscovery {configs: CodexBridgeConfig[]; desktopRunning: boolean}
export interface CodexInstallation {executable: string | null; desktop: string | null; desktopHelper?: string | null}
type ProcessRow = ManagedProcess & {parentPid: number};
const execute = promisify(execFile);

export function parseRuntimeProcesses(raw:string):Map<number,ManagedProcess&{parentPid:number}> {
  const rows=new Map<number,ManagedProcess&{parentPid:number}>();
  for(const line of raw.split('\n')){
    if(!line.trim())continue;
    const match=/^\s*(\d+)\s+(\d+)\s+(.+?\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(line);
    if(!match)throw Object.assign(Error('本机进程检查结果不完整。'),{code:'RUNTIME_PROBE_UNAVAILABLE'});
    const pid=Number(match[1]);
    rows.set(pid,{pid,parentPid:Number(match[2]),startTime:match[3].trim().replace(/\s+/g, ' '),executable:match[4]});
  }
  return rows;
}

/** Match only existing Cloustra listeners owned by the actual desktop server.
 * The bridge still checks private socket permissions and performs its normal
 * native handshake. No new server, account lookup or conversation is created. */
export function matchDesktopListeners(installation: CodexInstallation, processes: Map<number, ProcessRow>,
  sockets: Map<number, string>, listeners: {directory: string; native: string}[], codexHome: string): RuntimeDiscovery {
  const desktops = [...processes.values()].filter(p => p.executable === installation.desktop);
  const configs: CodexBridgeConfig[] = [];
  for (const server of processes.values()) {
    if (server.executable !== installation.executable) continue;
    const parent = processes.get(server.parentPid);
    const helper = parent?.executable === installation.desktopHelper ? parent : undefined;
    const desktop = desktops.find(p => p.pid === (helper?.parentPid ?? server.parentPid));
    if (!desktop) continue;
    for (const relay of processes.values()) {
      if (relay.parentPid !== server.pid || !/^\/.*\/node$/.test(relay.executable)) continue;
      for (const listener of listeners) {
        const endpoint = join(listener.directory, 'backend.sock');
        if (!sockets.get(server.pid)?.split('\n').includes('n' + listener.native)
          || !sockets.get(relay.pid)?.split('\n').includes('n' + endpoint)) continue;
        const identity = ({pid, startTime, executable}: ManagedProcess): ManagedProcess => ({pid, startTime, executable});
        configs.push({version: 5, endpoint, nativeEndpoint: 'unix://' + join(listener.directory, 'native.sock'), codexHome,
          server: identity(server), desktop: identity(desktop), relay: identity(relay), ...(helper ? {desktopHelper: identity(helper)} : {})});
      }
    }
  }
  return {configs, desktopRunning: desktops.length > 0};
}

export async function discoverDesktopRuntime(installation: CodexInstallation, codexHome: string): Promise<RuntimeDiscovery> {
  if (process.platform !== 'darwin' || !installation.desktop || !installation.executable) return {configs: [], desktopRunning: false};
  const {stdout} = await execute('/bin/ps', ['-U', String(process.getuid?.()), '-x', '-o', 'pid=,ppid=,lstart=,comm='],
    {timeout: 2000, maxBuffer: 1024 * 1024, env: {...process.env, LC_ALL: 'C'}});
  const processes = parseRuntimeProcesses(stdout);
  const desktopRunning = [...processes.values()].some(p => p.executable === installation.desktop);
  if (!desktopRunning) return {configs: [], desktopRunning: false};
  const servers = [...processes.values()].filter(p => p.executable === installation.executable);
  const serverIds = new Set(servers.map(p => p.pid));
  const pids = [...serverIds, ...[...processes.values()].filter(p => serverIds.has(p.parentPid) && /^\/.*\/node$/.test(p.executable)).map(p => p.pid)];
  if (!pids.length) return {configs: [], desktopRunning};
  const prefix = new RegExp('^cloustra-codex-' + process.getuid?.() + '-[0-9a-f-]{36}$');
  const directories = (await readdir('/private/tmp')).filter(name => prefix.test(name));
  if (!directories.length) return {configs: [], desktopRunning};
  const listeners = (await Promise.all(directories.map(async name => {
    const directory = join('/private/tmp', name);
    try { return {directory, native: await realpath(join(directory, 'native.sock'))}; }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null; throw error; }
  }))).filter((value): value is {directory: string; native: string} => value !== null);
  const sockets = new Map<number, string>();
  try {
    const result = await execute('/usr/sbin/lsof', ['-nP', '-a', '-p', pids.join(','), '-U', '-F', 'pn'], {timeout: 2000, maxBuffer: 262144});
    for (const section of result.stdout.split(/(?=^p\d+$)/m)) {
      const pid = Number(/^p(\d+)\n/.exec(section)?.[1]);
      if (pids.includes(pid)) sockets.set(pid, section);
    }
  } catch (error) { if ((error as {code?: unknown}).code !== 1) throw error; }
  return matchDesktopListeners(installation, processes, sockets, listeners, codexHome);
}
