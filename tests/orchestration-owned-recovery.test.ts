import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectProcess, processGroupExists, recoverOwnedProcesses, saveProcessAudit, type OwnedProcessAudit } from '../src/server/orchestration/owned-process-recovery.js';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(withDescendant = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'butler-p4-owned-recovery-')));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspaces', 'synthetic', 'worker');
  const diagnostics = join(root, 'diagnostics', 'invocation', 'command');
  const directory = join(diagnostics, 'codex-synthetic');
  mkdirSync(workspace, { recursive: true, mode: 0o700 }); mkdirSync(directory, { recursive: true, mode: 0o700 });
  const workerScript = withDescendant
    ? `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});child.unref();process.stdout.write('ready');setInterval(()=>{},1000)`
    : `process.stdout.write('ready');setInterval(()=>{},1000)`;
  const owner = spawn(process.execPath, ['-e', `
    const {spawn}=require('node:child_process');
    const worker=spawn(process.execPath,['-e',process.argv[2]],{cwd:process.argv[1],detached:true,stdio:['ignore','pipe','ignore']});
    worker.unref(); worker.stdout.once('data',()=>process.stdout.write(String(worker.pid)+'\\n'));
    process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));
  `, workspace, workerScript], { stdio: ['pipe', 'pipe', 'ignore'] });
  let pid = 0;
  cleanups.push(async () => {
    if (pid) { try { process.kill(-pid, 'SIGKILL'); } catch { /* already absent */ } }
    if (owner.exitCode === null && owner.signalCode === null) { owner.kill('SIGTERM'); await once(owner, 'exit'); }
  });
  pid = Number((await once(owner.stdout!, 'data'))[0].toString().trim());
  const controller = inspectProcess(owner.pid!), leader = inspectProcess(pid);
  expect(controller.kind).toBe('present'); expect(leader.kind).toBe('present');
  if (controller.kind !== 'present' || leader.kind !== 'present') throw new Error('offline process identity unavailable');
  const audit: OwnedProcessAudit = { schemaVersion: 2, pid, processGroupId: pid, spawnedAt: Date.now(), identity: 'private offline identity',
    controller: controller.identity, leader: leader.identity,
    source: { dataDir: root, workspace, codexBin: realpathSync(process.execPath), diagnosticsDir: diagnostics },
    closedAt: null, exitObserved: false, processGroupAbsent: false };
  const path = join(directory, 'process-audit.json');
  saveProcessAudit(path, audit);
  const stopOwner = async () => { const exited = once(owner, 'exit'); owner.stdin!.end(); await exited; };
  return { root, owner, pid, audit, path, stopOwner };
}

describe('owned process recovery with isolated real offline children', () => {
  it('reads the actual current executable even when ps comm is only node', () => {
    const current = inspectProcess(process.pid);
    expect(current.kind).toBe('present');
    if (current.kind === 'present') expect(current.identity.executable).toBe(realpathSync(process.execPath));
  });
  it('cleans only a matching orphan group after its recorded controller exited', async () => {
    const f = await fixture(); await f.stopOwner();
    const result = await recoverOwnedProcesses({ dataDir: f.root, codexBin: process.execPath });
    expect(result.blocked).toBe(false);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ status: 'recovered', controllerDead: true, leaderMatched: true, scopeMatched: true, processGroupAbsent: true, signals: ['SIGTERM'] });
    expect(processGroupExists(f.pid)).toBe(false);
    const audit = JSON.parse(readFileSync(f.path, 'utf8'));
    expect(audit.exitObserved).toBe(false); // This new controller did not observe a child exit event.
    expect(audit.recovery.processGroupAbsent).toBe(true);
    expect((await recoverOwnedProcesses({ dataDir: f.root })).entries[0].status).toBe('already_absent');
  });
  it('does not signal a child while its controller is alive', async () => {
    const f = await fixture();
    const result = await recoverOwnedProcesses({ dataDir: f.root });
    expect(result.entries[0]).toMatchObject({ status: 'blocked', reason: 'OWNED_PROCESS_CONTROLLER_ALIVE', signals: [] });
    expect(processGroupExists(f.pid)).toBe(true);
  });
  it.each(['legacy', 'startTime', 'workspace'])('refuses an active group with %s ownership evidence', async kind => {
    const f = await fixture(); await f.stopOwner();
    if (kind === 'legacy') writeFileSync(f.path, JSON.stringify({ pid: f.pid, processGroupId: f.pid }), { mode: 0o600 });
    if (kind === 'startTime') { f.audit.leader!.startTime = 'different process generation'; saveProcessAudit(f.path, f.audit); }
    if (kind === 'workspace') { f.audit.source.workspace = f.root; saveProcessAudit(f.path, f.audit); }
    const result = await recoverOwnedProcesses({ dataDir: f.root });
    expect(result.blocked).toBe(true);
    expect(result.entries[0].signals).toEqual([]);
    expect(result.entries[0].reason).toBe(kind === 'legacy' ? 'OWNED_PROCESS_OWNERSHIP_MISSING' : kind === 'startTime' ? 'OWNED_PROCESS_LEADER_MISMATCH' : 'OWNED_PROCESS_SCOPE_MISMATCH');
    expect(processGroupExists(f.pid)).toBe(true);
  });
  it('does not inspect or alter sibling data roots', async () => {
    const f = await fixture(); const sibling = join(f.root, 'empty-independent-root'); mkdirSync(sibling, { mode: 0o700 });
    const before = readFileSync(f.path, 'utf8');
    expect(await recoverOwnedProcesses({ dataDir: sibling })).toMatchObject({ blocked: false, entries: [] });
    expect(readFileSync(f.path, 'utf8')).toBe(before); expect(processGroupExists(f.pid)).toBe(true);
  });
  it('blocks a live descendant group if its original leader is gone', async () => {
    const f = await fixture(true);
    process.kill(f.pid, 'SIGKILL'); // This exact leader was created by this fixture.
    for (let n = 0; n < 50 && inspectProcess(f.pid).kind !== 'absent'; n++) await new Promise(resolve => setTimeout(resolve, 20));
    expect(inspectProcess(f.pid).kind).toBe('absent');
    await f.stopOwner();
    expect(processGroupExists(f.pid)).toBe(true);
    const result = await recoverOwnedProcesses({ dataDir: f.root });
    expect(result.entries[0]).toMatchObject({ status: 'blocked', reason: 'OWNED_PROCESS_LEADER_ABSENT', controllerDead: true, signals: [] });
    expect(processGroupExists(f.pid)).toBe(true);
  });
});
