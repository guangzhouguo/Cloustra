import { createServer, request as httpRequest } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID,createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import { MobileAccess, MOBILE_SESSION_COOKIE } from '../src/server/mobile-access.js';
import { UwDocuments } from '../src/server/uw/documents.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const token = 'secret-csrf-fixture';
const headers = { 'Content-Type': 'application/json', 'X-Butler-Token': token };
const uploadHeaders = { 'Content-Type': 'application/octet-stream', 'X-Butler-Token': token };
const thread = '01a0b831-0c89-7430-9ca1-c929a550d2b3';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==', 'base64');
type LogRecord = Record<string, unknown>;

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'upload-diagnostics-'));
  const dataDir = join(root, '.local');
  const path = join(dataDir, 'upload-diagnostics.jsonl');
  const store = new Store(join(root, 'state.sqlite'));
  const access = new MobileAccess({ dataDir });
  access.configure({ host: 'butler.example.ts.net:8443', ownerLogin: 'owner@example.test' });
  const app = createApp({ store, adapter: new CodexAdapter({ codexHome: join(root, 'empty') }),
    mobileAccess: access, projectRoot: root, dataDir, token, credentialConfigured: false,
    uwDocuments: new UwDocuments({directory: join(dataDir, 'documents')}),
    runtime: { send: async input => store.createTask(input).task, stop: async () => {}, close: async () => {} } });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw Error('No port');
  const url = `http://127.0.0.1:${address.port}`;
  const records = (): LogRecord[] => {
    try { return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  };
  cleanups.push(async () => {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    app.locals.closeUploadTransfers?.();
    store.close(); rmSync(root, {recursive: true, force: true});
  });
  return { url, root, dataDir, path, access, records };
}

function remotePost(url: string, body: object, extra: Record<string, string> = {}) {
  return new Promise<number>((resolve, reject) => {
    const request = httpRequest(url, { method: 'POST', headers: { ...headers,
      Host: 'butler.example.ts.net:8443', Origin: 'https://butler.example.ts.net:8443',
      'Tailscale-User-Login': 'owner@example.test', ...extra } }, response => {
      response.resume(); response.on('end', () => resolve(response.statusCode!));
    });
    request.on('error', reject); request.end(JSON.stringify(body));
  });
}

it('persists only bounded client upload metadata after pairing and CSRF authorization', async () => {
  const { url, path, access, records } = await fixture();
  const id = randomUUID();
  const body = { id, stage: 'read-start', bytes: 1024, mime: 'image/heic', clientBuild: 'phone.2026-10-11', online: true, visibility: 'visible' };
  expect(await remotePost(url + '/api/upload-diagnostics', body)).toBe(401);
  const paired = access.pair(access.createCode().code, 'phone');
  const Cookie = `${MOBILE_SESSION_COOKIE}=${paired.token}`;
  expect(await remotePost(url + '/api/upload-diagnostics', body, { Cookie, 'X-Butler-Token': 'invalid-secret' })).toBe(403);
  expect(records()).toEqual([]);
  expect(await remotePost(url + '/api/upload-diagnostics', body, { Cookie })).toBe(204);
  expect(records()).toHaveLength(1);
  expect(records()[0]).toEqual({ ...body, at: expect.any(String) });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect((await fetch(url + '/api/upload-diagnostics')).status).toBe(404);
  expect((await fetch(url + '/.local/upload-diagnostics.jsonl')).status).not.toBe(200);
});

it('observes received bytes for an interrupted resumable chunk using the stable transfer ID',async()=>{
  const {url,records}=await fixture(),id=randomUUID(),bytes=Buffer.alloc(65536,71),sha=createHash('sha256').update(bytes).digest('hex');
  const created=await fetch(url+'/api/upload-transfers',{method:'POST',headers,body:JSON.stringify({id,kind:'attachments',name:'private.bin',mime:'application/octet-stream',size:bytes.length,sha256:sha})});
  expect(created.status).toBe(201);
  const request=httpRequest(`${url}/api/upload-transfers/${id}/chunks/0`,{method:'PUT',headers:{...uploadHeaders,'Content-Length':'65536','X-Butler-Chunk-SHA256':sha,'X-Butler-Upload-Id':id}});
  request.on('error',()=>{});request.write(bytes.subarray(0,17));
  try{await expect.poll(()=>records().some(record=>record.id===id&&record.stage==='server-start')).toBe(true);}finally{request.destroy();}
  await expect.poll(()=>records().find(record=>record.id===id&&record.stage==='server-body-error')).toMatchObject({route:'upload-transfer-chunk',chunkIndex:0,receivedBytes:17,expectedBytes:65536});
});

it('keeps resumable transfer creation behind pairing, CSRF and the original device identity',async()=>{
  const {url,access}=await fixture(),id=randomUUID(),body={id,kind:'attachments',name:'private.bin',mime:'application/octet-stream',size:6,sha256:createHash('sha256').update('pixels').digest('hex')};
  const path=url+'/api/upload-transfers';
  expect(await remotePost(path,body)).toBe(401);
  const a=access.pair(access.createCode().code,'phone-a'),b=access.pair(access.createCode().code,'phone-b');
  const Cookie=`${MOBILE_SESSION_COOKIE}=${a.token}`;
  expect(await remotePost(path,body,{Cookie,'X-Butler-Token':'invalid'})).toBe(403);
  expect(await remotePost(path,body,{Cookie})).toBe(201);
  expect(await remotePost(path,body,{Cookie:`${MOBILE_SESSION_COOKIE}=${b.token}`})).toBe(403);
  access.revoke(a.session.id);
  expect(await remotePost(path,body,{Cookie})).toBe(401);
});

it('rejects unknown, unbounded, malformed and oversized diagnostic fields without retaining them', async () => {
  const { url, records } = await fixture();
  const valid = { id: randomUUID(), stage: 'upload-failed', bytes: 104857600, elapsedMs: 86400000,
    code: 'TIMEOUT', httpStatus: 504, mime: 'application/octet-stream', clientBuild: 'build-1', online: false, visibility: 'hidden' };
  const post = (body: object) => fetch(url + '/api/upload-diagnostics', { method: 'POST', headers, body: JSON.stringify(body) });
  for (const extra of [{ id: 'not-an-id' }, { stage: 'server-start' }, { bytes: 104857601 }, { bytes: -1 }, { bytes: 0.5 },
    { elapsedMs: 86400001 }, { code: 'secret-error' }, { httpStatus: 600 }, { mime: 'image/png\nsecret' },
    { clientBuild: 'secret/path' }, { transport:'private-agent' }, { phase:'sent' }, {lastLoaded:-1}, {lastLoaded:104857601},
    { online: 'true' }, { visibility: 'prerender' }, { filename: 'secret-name.jpg' }, { error: 'secret-error' }]) {
    expect((await post({ ...valid, ...extra })).status).toBe(400);
  }
  expect((await post({ ...valid, unknown: 'private'.repeat(800) })).status).toBe(413);
  expect(records()).toEqual([]);
  expect((await post(valid)).status).toBe(204);
  expect(records()).toHaveLength(1);
  expect((await post({...valid, code:'CANCELLED'})).status).toBe(204);
  expect(records()[1]).toMatchObject({code:'CANCELLED'});
  expect((await post({...valid,transport:'xhr',phase:'uploading',lastLoaded:13})).status).toBe(204);
  expect(records()[2]).toMatchObject({transport:'xhr',phase:'uploading',lastLoaded:13});
  expect((await post({...valid,transport:'websocket',phase:'recovering',lastLoaded:66615})).status).toBe(204);
  expect(records()[3]).toMatchObject({phase:'recovering',lastLoaded:66615});
});

it('observes actual image and attachment uploads without consuming or logging their contents', async () => {
  const { url, path, records } = await fixture();
  for (const [route, bytes] of [['/api/codex-images', png], ['/api/attachments', Buffer.from('secret-file-content')]] as const) {
    const id = randomUUID();
    const response = await fetch(url + route, {method: 'POST', headers: { ...uploadHeaders,
      'X-Butler-Upload-Id': id, 'X-Butler-Upload-Build':'fixture-progress-3','X-Butler-Upload-Transport':'xhr',
      'X-File-Name': 'secret-name.png', Cookie: 'private-cookie', 'User-Agent': 'private-user-agent' }, body: bytes});
    expect(response.status).toBe(201);
    const attachment = await response.json();
    expect(Buffer.from(await (await fetch(url + attachment.url)).arrayBuffer())).toEqual(bytes);
    await expect.poll(() => records().filter(record => record.id === id).length).toBe(2);
    const [start, end] = records().filter(record => record.id === id);
    expect(start).toMatchObject({id, stage: 'server-start', route: route.slice(5), contentLength: bytes.length, legacy: false,
      clientBuild:'fixture-progress-3',transport:'xhr'});
    expect(end).toMatchObject({id, stage: 'server-end', route: route.slice(5), httpStatus: 201, bodyBytes: bytes.length, legacy: false});
  }
  const log = readFileSync(path, 'utf8');
  for (const secret of [token, 'secret-name', 'secret-file-content', 'private-cookie', 'private-user-agent', 'X-File-Name']) expect(log).not.toContain(secret);
});

it('records parser errors, authentication rejection and legacy document upload attempts', async () => {
  const { url, records } = await fixture();
  const id = randomUUID();
  expect((await fetch(url + '/api/codex-images', {method: 'POST', headers: {...uploadHeaders, 'X-Butler-Upload-Id': id}, body: 'invalid-image'})).status).toBe(400);
  await expect.poll(() => records().filter(record => record.id === id).length).toBe(2);
  expect(records().find(record => record.id === id && record.stage === 'server-end')).toMatchObject({httpStatus:400, bodyBytes:13});
  const authId = randomUUID();
  expect((await fetch(url + '/api/attachments', {method:'POST', headers:{'X-Butler-Upload-Id':authId}, body:'private'})).status).toBe(403);
  await expect.poll(() => records().filter(record => record.id === authId).length).toBe(2);
  expect(records().find(record => record.id === authId && record.stage === 'server-end')).toMatchObject({httpStatus:403});
  expect((await fetch(url + `/api/uw/codex/sessions/${thread}/documents/upload`, {method: 'POST', headers: {...uploadHeaders,
    'X-File-Name':'incomplete.pdf','X-Butler-Upload-Id':'secret-invalid-id','X-Butler-Upload-Build':'secret/path','X-Butler-Upload-Transport':'secret-agent'}, body: 'private'})).status).toBe(415);
  await expect.poll(() => records().filter(record => record.route === 'uw-document').length).toBe(2);
  const legacy = records().filter(record => record.route === 'uw-document');
  expect(legacy[0]).toMatchObject({stage: 'server-start', legacy: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/)});
  expect(legacy[1]).toMatchObject({id:legacy[0].id, stage:'server-end', legacy:true, httpStatus:415});
  expect(JSON.stringify(records())).not.toContain(thread);
  expect(JSON.stringify(records())).not.toContain('secret-invalid-id');
  expect(JSON.stringify(records())).not.toContain('secret/path');
  expect(JSON.stringify(records())).not.toContain('secret-agent');
});

it.each([0,17])('records the raw parser received byte count on disconnect after %i bytes', async received => {
  const { url, records } = await fixture();
  const id = randomUUID();
  const request = httpRequest(url + '/api/attachments', { method: 'POST', headers: {
    ...uploadHeaders, 'X-Butler-Upload-Id': id, 'Content-Length': '4096' } });
  request.on('error', () => {});
  request.flushHeaders();
  if(received)request.write(Buffer.alloc(received,65));
  try {
    await expect.poll(() => records().some(record => record.id === id && record.stage === 'server-start')).toBe(true);
  } finally { request.destroy(); }
  await expect.poll(() => records().some(record => record.id === id && record.stage === 'server-aborted')).toBe(true);
  await expect.poll(() => records().some(record => record.id === id && record.stage === 'server-body-error')).toBe(true);
  const events = records().filter(record => record.id === id);
  expect(events.map(record => record.stage)).toEqual(['server-start', 'server-aborted','server-body-error']);
  expect(events[1]).toMatchObject({contentLength:4096, elapsedMs:expect.any(Number)});
  expect(events[1].bodyBytes).toBeUndefined();
  expect(events[2]).toMatchObject({bodyError:'request.aborted',receivedBytes:received,expectedBytes:4096});
});

it('records raw parser size rejection before an oversized image reaches its handler', async () => {
  const {url, records} = await fixture();
  const id = randomUUID();
  const response = await fetch(url + '/api/codex-images', {method:'POST', headers:{...uploadHeaders, 'X-Butler-Upload-Id':id}, body:Buffer.alloc(20 * 1024 * 1024 + 1)});
  expect(response.status).toBe(413);
  await expect.poll(() => records().filter(record => record.id === id).length).toBe(3);
  expect(records().find(record => record.id === id && record.stage === 'server-end')).toMatchObject({httpStatus:413, contentLength:20971521});
  expect(records().find(record => record.id === id && record.stage === 'server-body-error')).toMatchObject({bodyError:'entity.too.large'});
  expect(records().find(record => record.id === id && record.stage === 'server-end')?.bodyBytes).toBeUndefined();
});

it('rotates a full diagnostics file within 128 KiB and restores private file permissions', async () => {
  const { url, dataDir, path, records } = await fixture();
  mkdirSync(dataDir, {recursive:true});
  writeFileSync(path, 'old-record\n'.repeat(14000), {mode:0o644});
  const body = {id:randomUUID(), stage:'read-complete', bytes:25};
  expect((await fetch(url + '/api/upload-diagnostics', {method:'POST', headers, body:JSON.stringify(body)})).status).toBe(204);
  expect(statSync(path).size).toBeLessThanOrEqual(128 * 1024);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(records()).toEqual([{...body, at:expect.any(String)}]);
});

it('does not break an upload when the diagnostics file cannot be written', async () => {
  const { url, path } = await fixture();
  mkdirSync(path, {recursive:true});
  const response = await fetch(url + '/api/attachments', {method:'POST', headers:uploadHeaders, body:'kept'});
  expect(response.status).toBe(201);
  const uploaded = await response.json();
  expect(await (await fetch(url + uploaded.url)).text()).toBe('kept');
});
