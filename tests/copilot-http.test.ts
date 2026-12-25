import {openTestModel} from './model-service-fixture.js';
import { afterEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/server/app';
import { CodexAdapter } from '../src/server/adapters/codex';
import { Store } from '../src/server/store';
import { ModelService } from '../src/server/model-service';

const cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const listen = async (server: ReturnType<typeof createServer>) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return 'http://127.0.0.1:' + (server.address() as { port: number }).port;
};
it('chats through the ordinary authenticated host entry even with no workspace, and sends no session task', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'copilot-host-http-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const messages: string[][] = [];
  const modelOrigin = await listen(
    createServer(async (req, res) => {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      const data = JSON.parse(payload);
      messages.push(data.messages.map((item: { content: string }) => item.content));
      res.setHeader('Content-Type', 'application/json');
      if (data.messages.at(-1).content === '模拟模型不可用') {
        res.writeHead(503);
        res.end('{}');
        return;
      }
      res.end(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: messages.length === 1 ? '你好。' : '记得，我们在聊星星。',
            },
          ],
        }),
      );
    }),
  );
  const models = await openTestModel({
    dataDir: dir,
    legacyModel: 'deepseek-v4-flash',
    readLegacyKey: async () => null,
  });
  cleanup.push(() => models.close());
  models.configureManagedInference({
    view: () => ({
      model: 'deepseek-flash',
      revision: 'test',
      models: [{ id: 'deepseek-flash', label: '测试模型' }],
    }),
    check() {},
    begin: async () => ({
      connection: {
        model: 'deepseek-flash',
        baseUrl: modelOrigin,
        apiKey: 'fixture-only',
        revision: 'test',
      },
      finish: async () => {},
    }),
  });
  const store = new Store(join(dir, 'state.sqlite'));
  cleanup.push(() => store.close());
  const app = createApp({
    dataDir: dir,
    projectRoot: dir,
    token: 'test-csrf',
    credentialConfigured: false,
    modelService: models,
    store,
    adapter: new CodexAdapter({ codexHome: join(dir, 'empty') }),
    runtime: {
      send: async () => {
        throw Error('ordinary chat must not start an agent task');
      },
      stop: async () => {},
      close: async () => {},
    },
  });
  cleanup.push(async () => {
    await app.locals.closeCopilot();
    await app.locals.directManager.close();
    app.locals.closeUploadTransfers();
  });
  const base = await listen(createServer(app));
  const post = (body: unknown, token = 'test-csrf') =>
    fetch(base + '/api/copilot/turn', {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json', 'X-Butler-Token': token },
      body: JSON.stringify(body),
    });
  const first = { text: '你好，一起聊星星吧', requestId: randomUUID(), history: [] };
  expect((await post(first, 'incorrect')).status).toBe(403);
  const one = await post(first);
  expect(one.status).toBe(200);
  const answer = await one.json();
  expect(answer.text).toBe('你好。');
  const two = await post({
    text: '还记得我们在聊什么吗',
    requestId: randomUUID(),
    history: [
      { role: 'user', text: first.text },
      { role: 'assistant', text: answer.text },
    ],
  });
  expect(two.status).toBe(200);
  expect((await two.json()).text).toContain('星星');
  expect(messages).toEqual([[first.text], [first.text, answer.text, '还记得我们在聊什么吗']]);
  const failed = { text: '模拟模型不可用', history: [], requestId: randomUUID() };
  const rejected = await post(failed);
  expect(rejected.status).toBe(503);
  expect((await rejected.json()).code).toBe('COPILOT_NOT_DISPATCHED');
  expect((await (await post(failed)).json()).code).toBe('COPILOT_NOT_DISPATCHED');
  expect(messages).toHaveLength(3);
  expect(store.listTasks()).toHaveLength(0);
});

it('serves a read-only first sentence on the same HTTP turn while its one model request is still open', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'copilot-first-sentence-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  let finish!: () => void,
    ready!: () => void,
    calls = 0;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const modelOrigin = await listen(
    createServer((req, res) => {
      req.resume();
      calls++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (data: unknown) => res.write('data: ' + JSON.stringify(data) + '\n\n');
      send({ type: 'message_start', message: { role: 'assistant' } });
      send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      send({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '这就是第一句。' },
      });
      finish = () => {
        send({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '还有一句。' },
        });
        send({ type: 'content_block_stop', index: 0 });
        send({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
        send({ type: 'message_stop' });
        res.end();
      };
      ready();
    }),
  );
  const models = await openTestModel({
    dataDir: dir,
    legacyModel: 'deepseek-v4-flash',
    readLegacyKey: async () => null,
  });
  cleanup.push(() => models.close());
  models.configureManagedInference({
    view: () => ({
      model: 'deepseek-flash',
      revision: 't',
      models: [{ id: 'deepseek-flash', label: 't' }],
    }),
    check() {},
    begin: async () => ({
      connection: {
        model: 'deepseek-flash',
        apiKey: 'fixture',
        baseUrl: modelOrigin,
        revision: 't',
      },
      finish: async () => {},
    }),
  });
  const store = new Store(join(dir, 'state.sqlite'));
  cleanup.push(() => store.close());
  const app = createApp({
    dataDir: dir,
    projectRoot: dir,
    token: 'fixture',
    credentialConfigured: false,
    modelService: models,
    store,
    adapter: new CodexAdapter({ codexHome: join(dir, 'empty') }),
    runtime: {
      send: async () => {
        throw Error('unexpected task');
      },
      stop: async () => {},
      close: async () => {},
    },
  });
  cleanup.push(async () => {
    await app.locals.closeCopilot();
    await app.locals.directManager.close();
    app.locals.closeUploadTransfers();
  });
  const base = await listen(createServer(app)),
    id = randomUUID(),
    path = base + '/api/copilot/turns/' + id + '/first-sentence';
  const post = fetch(base + '/api/copilot/turn', {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json', 'X-Butler-Token': 'fixture' },
    body: JSON.stringify({ requestId: id, text: '普通问题', history: [] }),
  });
  await Promise.race([
    started,
    post.then(async (response) => {
      throw Error(
        'Turn ended before first sentence: ' +
          response.status +
          ' ' +
          (await response.clone().text()),
      );
    }),
  ]);
  try {
    const preview = await fetch(path, { headers: { 'X-Butler-Token': 'fixture' } });
    expect(preview.status).toBe(200);
    expect(preview.headers.get('cache-control')).toBe('no-store');
    expect(await preview.json()).toEqual({ text: '这就是第一句。' });
  } finally {
    finish();
  }
  expect(await (await post).json()).toEqual({ text: '这就是第一句。还有一句。' });
  expect(calls).toBe(1);
});
