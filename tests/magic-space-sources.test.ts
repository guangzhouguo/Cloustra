import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, realpath, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import { Store } from '../src/server/store.js';
import { UwDocuments } from '../src/server/uw/documents.js';
import { DocumentEdits } from '../src/client/uw-document-client.js';
import type { SessionDetail } from '../src/shared/types.js';
import type { UwDocument } from '../src/shared/uw-documents.js';

const thread = '11111111-1111-4111-8111-111111111111';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
async function fixture(encoded = false) {
  const root = await mkdtemp(join(tmpdir(), 'magic-sources-'));
  const original = await sharp({ create: { width: 180, height: 120, channels: 3, background: 'white' } }).png().toBuffer();
  const path = join(root, encoded ? 'history-image.txt' : 'source.png');
  await writeFile(path, encoded ? `data:image/png;base64,${original.toString('base64')}` : original);
  const detail: SessionDetail = {
    session: { id: thread, provider: 'codex', title: 'Source sync', cwd: root, model: null, updatedAt: '', archived: false, state: 'completed', stateSource: 'persisted', capabilities: { read: true, send: true, interrupt: false } },
    items: [{ id: 'image', turnId: 'turn', role: 'assistant', text: 'Image output', kind: 'agentMessage', timestamp: null, imageSources: [{ id: 'image-file', name: 'source.png', path, ...(encoded ? { encoding: 'image-data-url' as const } : {}) }] }],
    totalItems: 1, coverage: 'complete', coverageNote: '', observedAt: '', usage: { contextWindow: null, contextUsed: null, lastInputTokens: null, lastOutputTokens: null, cumulativeTokens: null, observedAt: null, source: 'fixture', note: '' },
  };
  class Adapter extends CodexAdapter { override async read() { return structuredClone(detail); } }
  const adapter = new Adapter({ codexHome: join(root, 'empty') }), store = new Store(join(root, 'state.sqlite'));
  const documents = new UwDocuments({ directory: join(root, 'documents'), python: resolve('.local/pdf-editor-venv/bin/python') });
  const app = createApp({ store, adapter, uwDocuments: documents, projectRoot: root, dataDir: root, credentialConfigured: true, token: 'test-token', runtime: { send: async () => { throw Error('unused'); }, stop: async () => {}, close: async () => {} } });
  const server = createServer(app); await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); if (!address || typeof address === 'string') throw Error('port');
  cleanups.push(async () => { await new Promise<void>(done => server.close(() => done())); store.close(); await rm(root, { recursive: true, force: true }); });
  const http = (endpoint: string, body?: unknown) => new Promise<{ status: number; bytes: Buffer; json: () => any }>((accept, reject) => {
    const req = request(`http://127.0.0.1:${address.port}${endpoint}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-Butler-Token': 'test-token' } }, response => {
      const chunks: Buffer[] = []; response.on('data', chunk => chunks.push(chunk)); response.on('end', () => { const bytes = Buffer.concat(chunks); accept({ status: response.statusCode!, bytes, json: () => JSON.parse(bytes.toString()) }); });
    }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  let projected!:SessionDetail;
  await vi.waitFor(async()=>{projected=(await http(`/api/sessions/${thread}`)).json();expect(projected.items[0].images![0].url).toMatch(/^\/api\/session-images\//);});
  return { path, original, documents, http, imageUrl: projected.items[0].images![0].url!, base: `/api/uw/codex/sessions/${thread}/documents` };
}

it('keeps a file-backed session image linked and preserves a legacy draft without source-write authority when the source changes', async () => {
  const f = await fixture();
  const opened = await f.http(f.base + '/open', { url: f.imageUrl }); expect(opened.status).toBe(200);
  const first = opened.json() as UwDocument;
  expect(first.sourcePath).toBe(await realpath(f.path));
  const draft = new DocumentEdits({...first,historyCapability:undefined}); draft.add({ page: 1, type: 'highlight', rect: { x: .1, y: .1, width: .3, height: .1 } });
  const replacement = await sharp({ create: { width: 180, height: 120, channels: 3, background: 'blue' } }).png().toBuffer();
  await writeFile(f.path, replacement);
  const refreshed = await f.http(f.base + '/refresh', {}); expect(refreshed.status).toBe(200);
  const items = refreshed.json().items as UwDocument[], latest = items.find(doc => doc.id !== first.id)!;
  expect(items).toHaveLength(2); expect(latest.sourceKey).toBe(first.sourceKey);
  expect(items.find(doc => doc.id === first.id)?.latestSourceId).toBe(latest.id);
  expect(draft.document.id).toBe(first.id); expect(draft.overlays).toHaveLength(1); expect(draft.objects).toHaveLength(1);
  const saved = await f.http(`${f.base}/${first.id}/save`, draft.saveRequest(randomUUID())); expect(saved.status).toBe(200);
  expect(saved.json()).toMatchObject({ id: first.id, revision: 1 });
  expect((await f.http(`${f.base}/${first.id}/download?revision=0`)).bytes).toEqual(f.original);
  expect((await f.http(`${f.base}/${latest.id}/download?revision=0`)).bytes).toEqual(replacement);
  expect(await readFile(f.path)).toEqual(replacement);
});

it('imports encoded native-history images as image bytes without watching or treating the carrier as an image file', async () => {
  const f = await fixture(true), carrier = await readFile(f.path);
  const opened = await f.http(f.base + '/open', { url: f.imageUrl }); expect(opened.status).toBe(200);
  const doc = opened.json() as UwDocument;
  expect(doc.kind).toBe('image'); expect(doc.sourcePath).not.toBe(await realpath(f.path));
  expect((await f.http(`${f.base}/${doc.id}/download?revision=0`)).bytes).toEqual(f.original);
  await writeFile(f.path, 'not an image carrier any more');
  expect((await f.http(f.base + '/refresh', {})).json().items).toEqual([expect.objectContaining({ id: doc.id, sourceMissing: false })]);
  expect((await f.http(`${f.base}/${doc.id}/download?revision=0`)).bytes).toEqual(f.original);
  expect(carrier.toString()).toMatch(/^data:image\/png;base64,/);
});

it('observes external source and saved manifest without writing unchanged files on every refresh',async()=>{
  const f=await fixture();const doc=await f.documents.open(thread,f.path);
  const sources=await f.documents.syncSources();
  expect(sources).toContainEqual({threadId:thread,path:await realpath(f.path)});
  const manifest=sources.find(source=>source.path.endsWith('/manifest.json'))!;expect(manifest.threadId).toBe(thread);
  const before=await stat(manifest.path);await new Promise(r=>setTimeout(r,10));
  await f.documents.refresh(thread);await f.documents.refresh(thread);
  expect((await stat(manifest.path)).mtimeMs).toBe(before.mtimeMs);
  expect((await f.documents.get(thread,doc.id)).revision).toBe(0);
});

it('rejects a stale image token or a token from another session instead of importing a mismatched source', async () => {
  const f = await fixture();
  expect((await f.http(f.base.replace(thread, '22222222-2222-4222-8222-222222222222') + '/open', { url: f.imageUrl })).status).toBe(404);
  await writeFile(f.path, await sharp({ create: { width: 180, height: 120, channels: 3, background: 'red' } }).png().toBuffer());
  expect((await f.http(f.base + '/open', { url: f.imageUrl })).status).toBe(404);
  expect((await f.http(f.base)).json().items).toEqual([]);
});
