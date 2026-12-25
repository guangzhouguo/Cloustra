import { randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import { Store } from '../src/server/store';
import { CodexAdapter } from '../src/server/adapters/codex';
import { PublicAccess } from '../src/server/public-access';
import { createPublicServer } from '../src/server/public-routes';
import { isAllowedPublicRequest } from '../src/server/public-policy';
import { boardPayload, CLIPBOARD_TEXT_LIMIT } from '../src/shared/clipboard';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const origin = 'https://butler.example.test';
const remote = { Host: 'butler.example.test', Origin: origin };
function request(url: string, method = 'GET', headers: Record<string, string> = {}, body?: unknown): Promise<{ status: number; value: any; headers: import('node:http').IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, res => {
      const parts: Buffer[] = []; res.on('data', part => parts.push(part));
      res.on('end', () => { const text = Buffer.concat(parts).toString(); resolve({ status: res.statusCode!, value: text ? JSON.parse(text) : null, headers: res.headers }); });
    }); req.on('error', reject); req.end(Buffer.isBuffer(body) || body === undefined ? body : JSON.stringify(body));
  });
}
async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'butler-clipboard-')), store = new Store(join(root, 'state.sqlite'));
  let text = '  Mac 文字\nhttps://example.test/🙂  ';
  const clipboard = { available: true, readText: vi.fn(async () => text), writeText: vi.fn(async (value: string) => { text = value; }) };
  const access = new PublicAccess({ dataDir: root, origin });
  const app = createApp({ store, clipboard, publicAccess: access, adapter: new CodexAdapter({ codexHome: join(root, 'empty') }), projectRoot: root, dataDir: root, credentialConfigured: false, token: 'local-token', runtime: { send: async () => { throw Error('unused'); }, stop: async () => {}, close: async () => {} } });
  const local = createServer(app), publicServer = createPublicServer(app);
  for (const server of [local, publicServer]) await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => { for (const server of [local, publicServer]) { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); } app.locals.closeUploadTransfers(); store.close(); rmSync(root, { recursive: true, force: true }); });
  const url = (server: typeof local) => `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  async function pair() {
    const invite = access.createInvite();
    const response = await request(url(publicServer) + '/api/mobile/pair', 'POST', { ...remote, 'Content-Type': 'application/json' }, { invite: invite.token, deviceName: 'test phone' });
    expect(response.status).toBe(200);
    const Cookie = response.headers['set-cookie']![0].split(';')[0];
    const session = access.getSession(Cookie)!;
    return { id: session.id, headers: { ...remote, Cookie, 'Content-Type': 'application/json', 'X-Butler-Token': session.csrfToken } };
  }
  return { local: url(local), url: url(publicServer), pair, clipboard, access, setText: (value: string) => { text = value; } };
}
it('requires pairing and the current device token even for reads, with no clipboard access on status', async () => {
  const f = await fixture(), path = f.url + '/api/clipboard';
  expect((await request(path + '/status', 'GET', remote)).status).toBe(401);
  expect((await request(path + '/read', 'POST', { ...remote, 'Content-Type': 'application/json' }, {})).status).toBe(401);
  const a = await f.pair(), b = await f.pair();
  const status = await request(path + '/status', 'GET', a.headers);
  expect(status.value).toEqual({ available: true, board: true, maxBytes: CLIPBOARD_TEXT_LIMIT }); expect(status.headers['cache-control']).toBe('no-store');
  expect(f.clipboard.readText).not.toHaveBeenCalled();
  for (const token of ['', 'local-token', b.headers['X-Butler-Token']]) for (const route of ['read', 'write']) {
    expect((await request(path + '/' + route, 'POST', { ...a.headers, 'X-Butler-Token': token }, route === 'read' ? {} : { text: 'wrong' })).status).toBe(403);
  }
  expect((await request(path + '/read', 'POST', { ...a.headers, Origin: 'https://evil.test' }, {})).status).toBe(403);
  expect(f.clipboard.readText).not.toHaveBeenCalled(); expect(f.clipboard.writeText).not.toHaveBeenCalled();
  const read = await request(path + '/read', 'POST', a.headers, {});
  expect(read.value.text).toBe('  Mac 文字\nhttps://example.test/🙂  '); expect(read.headers['cache-control']).toBe('no-store');
  expect((await request(path + '/write', 'POST', a.headers, { text: '  手机\n🙂  ' })).status).toBe(204);
  expect(f.clipboard.writeText).toHaveBeenCalledExactlyOnceWith('  手机\n🙂  ');
  expect((await request(path + '/read', 'POST', b.headers, {})).value.text).toBe('  手机\n🙂  ');
  await request(f.local + '/api/public/admin/revoke', 'POST', { 'Content-Type': 'application/json', 'X-Butler-Token': 'local-token' }, { id: a.id });
  expect((await request(path + '/read', 'POST', a.headers, {})).status).toBe(401);
  expect((await request(path + '/write', 'POST', a.headers, { text: 'revoked' })).status).toBe(401);
  expect(f.clipboard.writeText).toHaveBeenCalledTimes(1);
});
it('validates data before changing the clipboard and reports empty/oversized/unavailable host content', async () => {
  const f = await fixture(), path = f.local + '/api/clipboard', headers = { 'Content-Type': 'application/json', 'X-Butler-Token': 'local-token' };
  expect((await request(path + '/read', 'POST', { 'Content-Type': 'application/json' }, {})).status).toBe(403);
  for (const body of [{ text: '' }, { text: 'hi', command: 'bad' }, { text: 42 }, {}]) expect((await request(path + '/write', 'POST', headers, body)).status).toBe(400);
  expect((await request(path + '/write', 'POST', headers, { text: '界'.repeat(CLIPBOARD_TEXT_LIMIT / 2) })).status).toBe(413);
  expect(f.clipboard.writeText).not.toHaveBeenCalled();
  f.setText(''); expect((await request(path + '/read', 'POST', headers, {})).status).toBe(422);
  f.setText('x'.repeat(CLIPBOARD_TEXT_LIMIT + 1)); expect((await request(path + '/read', 'POST', headers, {})).status).toBe(413);
  f.clipboard.available = false; expect((await request(path + '/write', 'POST', headers, { text: 'keep clipboard' })).status).toBe(503);
  expect((await request(path + '/status')).value.available).toBe(false);
  for (const method of ['GET', 'HEAD', 'DELETE', 'PUT']) for (const action of ['read', 'write']) expect(isAllowedPublicRequest(method, '/api/clipboard/' + action)).toBe(false);
  expect(isAllowedPublicRequest('POST', '/api/clipboard/clear')).toBe(false);
});
it('shares a complete batch with another paired browser without leaking or losing partially uploaded data', async () => {
  const f = await fixture(), a = await f.pair(), b = await f.pair(), path = f.url + '/api/clipboard/board';
  const id = randomUUID(), upload = path + '/upload?requestId=' + randomUUID();
  const data = Buffer.from(await boardPayload('一起发送', [new File(['附件内容'], '文件.txt')]).arrayBuffer());
  const headers = { ...a.headers, 'Content-Type': 'application/octet-stream', 'X-File-Name': 'clipboard.bin', 'X-Butler-Request-Id': id };
  const list = async () => (await request(path, 'POST', b.headers, {})).value.items;
  expect((await request(upload, 'POST', { ...headers, 'X-Butler-Token': b.headers['X-Butler-Token'] }, data)).status).toBe(403);
  expect((await request(upload, 'POST', headers, data.subarray(0, -1))).status).toBe(400);
  expect(await list()).toEqual([]);
  for (let i = 0; i < 2; i++) expect((await request(upload, 'POST', headers, data)).status).toBe(200);
  const items = await list();
  expect(items).toMatchObject([{ text: '一起发送' }, { name: '文件.txt', size: 12 }]);
  const writers = Array.from({ length: 5 }, (_, i) =>
    request(path + '/text', 'POST', i % 2 ? a.headers : b.headers, { text: '同时发送' + i, requestId: randomUUID() }));
  expect((await Promise.all(writers)).every(r => r.status === 200)).toBe(true);
  expect((await list()).map((row: {text: string}) => row.text).sort()).toEqual(writers.map((_, i) => '同时发送' + i));
  expect((await request(path + '/items/' + items[1].id, 'POST', b.headers, {})).status).toBe(404);
  expect(f.clipboard.readText).not.toHaveBeenCalled();
  expect(f.clipboard.writeText).not.toHaveBeenCalled();
});
