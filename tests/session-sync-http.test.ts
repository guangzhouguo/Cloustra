import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../src/server/app';
import { Store } from '../src/server/store';
import { CodexAdapter } from '../src/server/adapters/codex';
import { Applications } from '../src/server/applications';
import { WorkspaceStore } from '../src/server/agent-workspace';
import type { SessionDetail } from '../src/shared/types';

const id = '11111111-1111-4111-8111-111111111111';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });
it('serves an authenticated incremental endpoint using the same safe projection as the full endpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'butler-session-sync-'));
  const store = new Store(join(root, 'state.sqlite'));
  const workspace = new WorkspaceStore(join(root,'workspace.sqlite'));
  let observedAt = '2026-10-11T00:00:00Z';
  const source: SessionDetail = {
    session: { id, provider: 'codex', title: 'Example', cwd: '', model: null, updatedAt: '', archived: false,
      state: 'unknown', stateSource: 'persisted', capabilities: { read: true, send: false, interrupt: false } },
    items: [{ id: 'a', turnId: 'turn', role: 'assistant', kind: 'message', text: 'First', timestamp: null,
      imageSources: [] }],
    totalItems: 1, coverage: 'complete', coverageNote: '', observedAt,
    usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null, observedAt: null, source: '', note: '' },
  };
  // History mirroring is for explicitly selected App bindings. Viewing an
  // unknown native conversation is deliberately no longer an import action.
  workspace.importSession(source.session);
  const limits: (number | undefined)[] = [];
  const applications = new Applications({ projectRoot: root, sources: { codex: {
    available: () => true, list: async () => { throw Error('unused'); },
    read: async (_id, limit) => { limits.push(limit); return structuredClone({ ...source, observedAt }); },
  } } });
  const server = createServer(createApp({ store, workspace, adapter: new CodexAdapter({ codexHome: join(root, 'empty') }),
    projectRoot: root, dataDir: root, credentialConfigured: false, token: 'test-token', applications,
    runtime: { send: async () => { throw Error('unused'); }, stop: async () => {}, close: async () => {} } }));
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); workspace.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const address = server.address(); if (!address || typeof address === 'string') throw Error('port');
  const url = `http://127.0.0.1:${address.port}/api/apps/codex/sessions/${id}`;
  const first = await fetch(url + '/sync');
  expect(first.status).toBe(200);
  const snapshot = await first.json();
  expect(snapshot.type).toBe('snapshot');
  expect(snapshot.detail.items[0]).not.toHaveProperty('imageSources');
  expect(snapshot.detail.session.capabilities.send).toBe(false);
  expect(limits).toEqual([20]);
  observedAt = '2026-10-11T00:00:01Z';
  expect(await (await fetch(url + `/sync?cursor=${snapshot.cursor}`)).json()).toEqual({ type: 'unchanged', cursor: snapshot.cursor, observedAt });
  source.items[0].text = 'First and more';
  const changed = await (await fetch(url + `/sync?cursor=${snapshot.cursor}`)).json();
  expect(changed).toMatchObject({ type: 'delta', baseCursor: snapshot.cursor, order: ['turn:a'], removed: [], upserts: [{ text: 'First and more' }] });
  expect(limits).toEqual([20,20,20]);
  expect((await fetch(url + '/sync?limit=100')).status).toBe(200);
  expect(limits.at(-1)).toBe(100);
  expect((await fetch(url + '/sync?limit=201')).status).toBe(400);
  expect((await fetch(url + '/sync', { headers: { Origin: 'https://untrusted.invalid' } })).status).toBe(403);
  expect((await (await fetch(url)).json()).items[0].text).toBe('First and more');
  expect(workspace.savedMessages(id)).toMatchObject([{id:'a',text:'First and more'}]);
  expect(workspace.settings(id).sessionId).not.toBe(id);
  workspace.close();
  // An unavailable mirror must not blank the working native conversation.
  expect((await (await fetch(url)).json()).items[0].text).toBe('First and more');
});
