import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { Applications } from '../src/server/applications.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import { CodexSidebarReader } from '../src/server/adapters/codex-sidebar.js';
import { OrchestrationService } from '../src/server/orchestration/service.js';
import { preparePreviewDirectory, startOrchestrationPreview, type PreviewModules } from '../scripts/orchestration-ui-preview.ts';
import { checkP3ProcessAudits, readP3Lifecycle, readP3Snapshot } from '../scripts/orchestration-p3-live.ts';
import type { RunSnapshot } from '../src/server/orchestration/types.js';

const modules: PreviewModules = { createApp, Store, Applications, CodexAdapter, CodexSidebarReader, OrchestrationService };
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function fixture() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'butler-orchestration-preview-')));
  cleanups.push(() => rmSync(parent, { recursive: true, force: true }));
  const projectRoot = join(parent, 'checkout');
  mkdirSync(join(projectRoot, 'dist/client'), { recursive: true, mode: 0o700 });
  writeFileSync(join(projectRoot, 'dist/client/index.html'), '<!doctype html><title>Owned preview fixture</title>');
  return { parent, projectRoot, dataDir: join(parent, 'preview') };
}
describe('isolated orchestration preview', () => {
  it('serves production HTTP routes with empty legacy sources and never dispatches on create or read', async () => {
    const f = fixture(), factory = vi.fn(() => { throw Error('must not execute a model'); });
    const preview = await startOrchestrationPreview({ ...f, adapterFactory: factory, modules });
    cleanups.push(() => preview.close());
    expect(new URL(preview.url).hostname).toBe('127.0.0.1');
    expect(await (await fetch(preview.url)).text()).toContain('Owned preview fixture');
    const bootstrap = await (await fetch(preview.url + '/api/bootstrap')).json();
    expect(bootstrap.settings.credentialConfigured).toBe(false);
    expect(bootstrap.applications.filter((app: { localHistory: boolean }) => app.localHistory)).toEqual([]);
    expect(bootstrap.messages).toEqual([]);
    expect((await fetch(preview.url + '/api/apps/codex/sidebar')).status).toBe(200);
    expect((await fetch(preview.url + '/api/host/files')).status).toBe(403);
    expect((await fetch(preview.url + '/api/apps/codex/open', { method: 'POST' })).status).toBe(403);
    expect((await fetch(preview.url + '/api/host/codex-connection', { method: 'POST' })).status).toBe(403);
    expect((await fetch(preview.url + '/api/orchestration/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403);
    const response = await fetch(preview.url + '/api/orchestration/runs', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Butler-Token': bootstrap.csrfToken },
      body: JSON.stringify({ requestId: randomUUID(), objective: 'Offline ownership test', parallelWorkers: 2 }),
    });
    expect(response.status).toBeLessThan(300);
    const created = await response.json();
    expect(created.run.control.phase).toBe('idle');
    expect(created.commands).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
    expect(statSync(join(f.dataDir, 'preview-manifest.json')).mode & 0o777).toBe(0o600);
    expect(statSync(f.dataDir).mode & 0o777).toBe(0o700);
    await preview.close();
    const manifest = JSON.parse(readFileSync(join(f.dataDir, 'preview-manifest.json'), 'utf8'));
    expect(manifest.closedAt).toEqual(expect.any(String));
    expect(manifest.cleanupErrorCode).toBeNull();
    const database = join(f.dataDir, 'orchestration/orchestration.sqlite');
    expect(existsSync(database + '-wal')).toBe(false);
    expect(existsSync(database + '-shm')).toBe(false);
    const snapshot = readP3Snapshot(database, created.run.id);
    expect(snapshot.commands).toEqual([]);
    const resumed = await startOrchestrationPreview({ ...f, adapterFactory: factory, modules });
    cleanups.push(() => resumed.close());
    const detail = await (await fetch(resumed.url + '/api/orchestration/runs/' + created.run.id)).json();
    expect(detail.run.id).toBe(created.run.id);
    expect(detail.run.control.phase).toBe('idle');
    expect(detail.commands).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
  });
  it('refuses to adopt existing runs, foreign nonempty roots, public permissions or symlinks', () => {
    const f = fixture();
    mkdirSync(f.dataDir, { mode: 0o700 });
    writeFileSync(join(f.dataDir, 'orchestration.sqlite'), 'P2 must remain unchanged');
    expect(() => preparePreviewDirectory(f.dataDir, f.projectRoot)).toThrow('PREVIEW_NONEMPTY_DIRECTORY_REJECTED');
    expect(() => preparePreviewDirectory(join(f.dataDir, 'nested'), f.projectRoot)).toThrow('PREVIEW_EXISTING_RUN_REJECTED');
    expect(readFileSync(join(f.dataDir, 'orchestration.sqlite'), 'utf8')).toBe('P2 must remain unchanged');
    const link = join(f.parent, 'linked'); symlinkSync(f.dataDir, link);
    expect(() => preparePreviewDirectory(link, f.projectRoot)).toThrow('PREVIEW_SYMLINK_REJECTED');
    const publicDir = join(f.parent, 'public'); mkdirSync(publicDir, { mode: 0o755 });
    expect(() => preparePreviewDirectory(publicDir, f.projectRoot)).toThrow('PREVIEW_PRIVATE_DIRECTORY_REQUIRED');
  });
  it('keeps the original preview alive when a duplicate controller tries to use its data root', async () => {
    const f = fixture(), factory = vi.fn(() => { throw Error('must not execute'); });
    const first = await startOrchestrationPreview({ ...f, adapterFactory: factory, modules });
    cleanups.push(() => first.close());
    await expect(startOrchestrationPreview({ ...f, adapterFactory: factory, modules })).rejects.toThrow();
    expect((await fetch(first.url + '/api/health')).status).toBe(200);
    expect(factory).not.toHaveBeenCalled();
  });
  it('closes its own HTTP preconnections without waiting for the browser to disconnect', async () => {
    const f = fixture(), factory = vi.fn(() => { throw Error('must not execute'); });
    const preview = await startOrchestrationPreview({ ...f, adapterFactory: factory, modules });
    cleanups.push(() => preview.close());
    const port = Number(new URL(preview.url).port);
    const preconnect = createConnection({ host: '127.0.0.1', port });
    preconnect.on('error', () => {});
    cleanups.push(() => { preconnect.destroy(); });
    await once(preconnect, 'connect');
    const partial = createConnection({ host: '127.0.0.1', port });
    partial.on('error', () => {});
    cleanups.push(() => { partial.destroy(); });
    await once(partial, 'connect');
    partial.write('GET /api/health HTTP/1.1\r\nHost: 127.0.0.1');
    const preconnectClosed = new Promise<void>(resolve => preconnect.once('close', () => resolve()));
    const partialClosed = new Promise<void>(resolve => partial.once('close', () => resolve()));
    const completed = await Promise.race([
      preview.close().then(() => true),
      delay(1500, false),
    ]);
    expect(completed).toBe(true);
    await Promise.all([preconnectClosed, partialClosed]);
    expect(factory).not.toHaveBeenCalled();
    const manifest = JSON.parse(readFileSync(join(f.dataDir, 'preview-manifest.json'), 'utf8'));
    expect(manifest.closedAt).toEqual(expect.any(String));
    expect(manifest.cleanupErrorCode).toBeNull();
  });
});
describe('P3 lifecycle evidence reader', () => {
  it('preserves genuine per-command records and their invocation identity across restarts', () => {
    const f = fixture(), runId = randomUUID();
    for (const [index, invocationId] of ['first', 'second'].entries()) {
      const path = join(f.parent, 'diagnostics', invocationId, 'command-unique');
      mkdirSync(path, { recursive: true, mode: 0o700 });
      const value = { runId, commandId: 'worker-' + index, role: 'worker', invocationId, truncated: false,
        events: [{ type: 'turn.started', threadId: 'owned-thread-' + index, turnId: 'turn-' + index, at: 1000 + index, monotonicMs: 10, status: 'inProgress' },
          { type: 'turn.completed', threadId: 'owned-thread-' + index, turnId: 'turn-' + index, at: 2000 + index, monotonicMs: 1010, status: 'completed' }] };
      writeFileSync(join(path, 'lifecycle.json'), JSON.stringify(value), { mode: 0o600 });
    }
    const value = readP3Lifecycle(f.parent, runId);
    expect(value.lifecycle).toHaveLength(4);
    expect(new Set(value.lifecycle.map(event => event.invocationId))).toEqual(new Set(['first', 'second']));
    expect(value.truncated).toBe(false);
    expect(readP3Lifecycle(f.parent, randomUUID()).lifecycle).toEqual([]);
  });
  it('rejects malformed telemetry rather than manufacturing completion events', () => {
    const f = fixture(), path = join(f.parent, 'diagnostics', 'first', 'command');
    mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(join(path, 'lifecycle.json'), JSON.stringify({ runId: 'run', commandId: 'command', invocationId: 'first', role: 'worker', events: [], truncated: 'false' }));
    expect(() => readP3Lifecycle(f.parent, 'run')).toThrow('P3_INVALID_TELEMETRY');
  });
  it('requires both process audits for each command and rejects missing cleanup evidence', () => {
    const f = fixture(), path = join(f.parent, 'diagnostics', 'first', 'command');
    mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(join(path, 'lifecycle.json'), JSON.stringify({ runId: 'run', commandId: 'command' }));
    const snapshot = { run: { id: 'run' }, commands: [{ id: 'command' }] } as RunSnapshot;
    expect(checkP3ProcessAudits(f.parent, snapshot).passed).toBe(false);
    mkdirSync(join(path, 'codex-preflight'));
    expect(() => checkP3ProcessAudits(f.parent, snapshot)).toThrow('P3_PROCESS_AUDIT_MISSING');
    const audit = { pid: 2147483000, processGroupId: 2147483000, spawnedAt: 10, closedAt: 20,
      identity: '2147483000 synthetic fixture process', exitObserved: true, processGroupAbsent: true };
    writeFileSync(join(path, 'codex-preflight/process-audit.json'), JSON.stringify(audit));
    expect(checkP3ProcessAudits(f.parent, snapshot).passed).toBe(false);
    mkdirSync(join(path, 'codex-execution'));
    writeFileSync(join(path, 'codex-execution/process-audit.json'), JSON.stringify({ ...audit, closedAt: null }));
    expect(checkP3ProcessAudits(f.parent, snapshot).allClosed).toBe(false);
  });
});
