import {fixtureKeys,openTestModel} from './model-service-fixture.js';
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createManagedCopilotModel } from '../src/server/copilot/model';
import { ModelService } from '../src/server/model-service';
const input = () => ({
  requestId: randomUUID(),
  scope: 'private-scope-hash',
  text: '你好',
  history: [{ role: 'user' as const, text: '先前的问题' }],
  facts: { complete: true, sessions: [], devices: [], tasks: [] },
});
it('reads normal assistant text from the existing managed source and releases its original admission', async () => {
  const finishes: string[] = [],
    bindings: string[] = [],
    requests: any[] = [];
  let checks = 0;
  const models = {
    beginCopilotTextTurn: async (id: string) => {
      bindings.push(id);
      return {
        connection: {
          baseUrl: 'https://api.deepseek.com/anthropic',
          model: 'fixture',
          apiKey: 'fixture-secret',
          revision: 'fixture',
        },
        assertActive: async () => {
          checks++;
        },
        finish: async (result: string) => {
          finishes.push(result);
        },
      };
    },
  };
  const model = createManagedCopilotModel(models as any, async (url, init) => {
    requests.push({ url, body: JSON.parse(String(init?.body)) });
    return Response.json({ content: [{ type: 'text', text: '你好' }] });
  });
  expect(await model(input(), () => {}, new AbortController().signal)).toEqual({
    action: 'reply',
    text: '你好',
  });
  expect(requests[0].body.tools.map((tool: { name: string }) => tool.name)).toEqual([
    'lookup_workspace',
  ]);
  expect(requests[0].body.system).toContain('Clouie');
  expect(requests[0].body.system).toContain('客户端朗读');
  expect(requests[0].body.system).toContain('账号与密钥');
  expect(requests[0].body.system).toContain('主机解锁');
  expect(requests[0].body.system).toContain('云舱浏览器');
  expect(requests[0].body.system).toContain('返回原设备');
  expect(requests[0].body.system).not.toContain('private-scope-hash');
  expect(bindings[0]).toContain('copilot:');
  expect(checks).toBeGreaterThan(0);
  expect(finishes).toEqual(['completed']);
});
it('rejects undeclared model tool output and never retries a failed upstream call', async () => {
  const finished: string[] = [],
    models = {
      bindManaged: () => {},
      beginCopilotTextTurn: async () => ({
        connection: {
          baseUrl: 'https://api.deepseek.com/anthropic',
          model: 'fixture',
          apiKey: 'fixture',
          revision: 'fixture',
        },
        assertActive: async () => {},
        finish: async (v: string) => {
          finished.push(v);
        },
      }),
    };
  let calls = 0;
  const model = createManagedCopilotModel(models as any, async () => {
    calls++;
    return Response.json({
      content: [{ type: 'tool_use', name: 'shell', input: { command: 'invalid' } }],
    });
  });
  await expect(model(input(), () => {}, new AbortController().signal)).rejects.toThrow(/工具/);
  expect(calls).toBe(1);
  expect(finished).toEqual(['completed']);
  const disconnected = createManagedCopilotModel(models as any, async () => {
    calls++;
    throw Error('offline');
  });
  await expect(disconnected(input(), () => {}, new AbortController().signal)).rejects.toThrow();
  expect(calls).toBe(2);
  expect(finished.at(-1)).toBe('unknown');
});
it('consumes a complete Responses reply and checks permission again before returning', async () => {
  let allowed = true;
  const models = {
    bindManaged: () => {},
    beginCopilotTextTurn: async () => ({
      connection: {
        baseUrl: 'http://127.0.0.1:1234/v1',
        protocol: 'responses',
        model: 'fixture',
        apiKey: 'fixture',
        revision: 'fixture',
      },
      assertActive: async () => {},
      finish: async () => {},
    }),
  };
  const model = createManagedCopilotModel(models as any, async () => {
    allowed = false;
    return new Response(
      'data: ' +
        JSON.stringify({
          type: 'response.completed',
          response: {
            output: [
              {
                type: 'message',
                role: 'assistant',
                content: [{ type: 'output_text', text: 'answer' }],
              },
            ],
          },
        }) +
        '\n\n',
    );
  });
  await expect(
    model(
      input(),
      () => {
        if (!allowed) throw Error('revoked');
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow(/revoked/);
});
it('releases a definitively rejected long-context turn so the next chat is not permanently busy', async () => {
  const finished: string[] = [],
    models = {
      bindManaged: () => {},
      beginCopilotTextTurn: async () => ({
        connection: {
          baseUrl: 'https://api.deepseek.com/anthropic',
          model: 'fixture',
          apiKey: 'fixture',
          revision: 'fixture',
        },
        assertActive: async () => {},
        finish: async (v: string) => {
          finished.push(v);
        },
      }),
    };
  const model = createManagedCopilotModel(models as any, async () =>
    Response.json(
      { error: { type: 'invalid_request_error', message: 'context length exceeded' } },
      { status: 400 },
    ),
  );
  await expect(model(input(), () => {}, new AbortController().signal)).rejects.toThrow(
    /上下文|缩短/,
  );
  expect(finished).toEqual(['completed']);
});
it('reports an interrupted source as unknown while allowing the next utterance and personal settings save', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copilot-real-model-'));
  const models = await openTestModel({
    keyStore: fixtureKeys(),
    dataDir: root,
    legacyModel: 'deepseek-v4-pro',
    readLegacyKey: async () => 'fixture',
  });
  let calls = 0;
  const receipts: Array<{ invocationId: string; result: string }> = [];
  models.configureManagedInference({
    view: () => null,
    check() {},
    begin: async ({ invocationId }) => ({
      finish: async (result) => {
        receipts.push({ invocationId, result });
      },
    }),
  });
  const model = createManagedCopilotModel(models, async () => {
    calls++;
    if (calls === 1) throw Error('disconnected');
    return Response.json({
      content: [{ type: 'text', text: '下一句正常' }],
    });
  });
  try {
    const first = input(),
      second = input();
    await expect(model(first, () => {}, new AbortController().signal)).rejects.toThrow(
      /disconnected/,
    );
    expect(models.inferenceInventory().inFlight).toBe(0);
    expect(receipts).toEqual([{ invocationId: first.requestId, result: 'unknown' }]);
    await expect(
      models.save({
        baseUrl: models.publicSettings(true).baseUrl,
        model: 'deepseek-v4-pro',
        apiKey: '',
      }),
    ).resolves.toMatchObject({ credentialConfigured: true });
    expect(await model(second, () => {}, new AbortController().signal)).toEqual({
      action: 'reply',
      text: '下一句正常',
    });
    expect(models.inferenceInventory().inFlight).toBe(0);
    expect(models.inferenceInventory().sessions).toHaveLength(0);
    expect(receipts).toEqual([
      { invocationId: first.requestId, result: 'unknown' },
      { invocationId: second.requestId, result: 'completed' },
    ]);
    expect(calls).toBe(2);
  } finally {
    await models.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('keeps 65 disconnected original source receipts without locking the local conversation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copilot-unresolved-'));
  const models = await openTestModel({
    keyStore: fixtureKeys(),
    dataDir: root,
    legacyModel: 'deepseek-v4-pro',
    readLegacyKey: async () => 'fixture',
  });
  let calls = 0;
  const receipts: string[] = [];
  models.configureManagedInference({
    view: () => null,
    check() {},
    begin: async () => ({
      finish: async (result) => {
        receipts.push(result);
      },
    }),
  });
  const model = createManagedCopilotModel(models, async () => {
    calls++;
    if (calls <= 65) throw Error('offline');
    return Response.json({
      content: [{ type: 'text', text: '还能继续' }],
    });
  });
  try {
    for (let n = 0; n < 65; n++)
      await expect(model(input(), () => {}, new AbortController().signal)).rejects.toThrow(
        /offline/,
      );
    expect(await model(input(), () => {}, new AbortController().signal)).toEqual({
      action: 'reply',
      text: '还能继续',
    });
    expect(calls).toBe(66);
    expect(models.inferenceInventory()).toEqual({ sessions: [], inFlight: 0 });
    expect(receipts.slice(0, 65)).toEqual(Array(65).fill('unknown'));
    expect(receipts[65]).toBe('completed');
  } finally {
    await models.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('releases a received Responses failed terminal without executing any proposed action', async () => {
  const finishes: string[] = [],
    models = {
      bindManaged: () => {},
      beginCopilotTextTurn: async () => ({
        connection: {
          baseUrl: 'http://127.0.0.1:1234/v1',
          protocol: 'responses',
          model: 'fixture',
          apiKey: 'fixture',
          revision: 'fixture',
        },
        assertActive: async () => {},
        finish: async (result: string) => {
          finishes.push(result);
        },
      }),
    };
  const model = createManagedCopilotModel(
    models as any,
    async () =>
      new Response(
        'data: ' +
          JSON.stringify({ type: 'response.failed', response: { status: 'failed' } }) +
          '\n\n',
      ),
  );
  await expect(model(input(), () => {}, new AbortController().signal)).rejects.toThrow(/未完整/);
  expect(finishes).toEqual(['completed']);
});
it('reads a complete Responses answer without accepting a function call', async () => {
  const finishes: string[] = [],
    models = {
      bindManaged: () => {},
      beginCopilotTextTurn: async () => ({
        connection: {
          baseUrl: 'http://127.0.0.1:1234/v1',
          protocol: 'responses',
          model: 'fixture',
          apiKey: 'fixture',
          revision: 'fixture',
        },
        assertActive: async () => {},
        finish: async (v: string) => {
          finishes.push(v);
        },
      }),
    };
  const model = createManagedCopilotModel(
    models as any,
    async () =>
      new Response(
        'data: ' +
          JSON.stringify({
            type: 'response.completed',
            response: {
              output: [
                {
                  type: 'message',
                  role: 'assistant',
                  content: [{ type: 'output_text', text: '你好' }],
                },
              ],
            },
          }) +
          '\n\n',
      ),
  );
  expect(await model(input(), () => {}, new AbortController().signal)).toEqual({
    action: 'reply',
    text: '你好',
  });
  expect(finishes).toEqual(['completed']);
});

it.each(['messages', 'responses'])(
  'keeps JSON examples as chat and accepts only a typed lookup on %s',
  async (protocol) => {
    const make = (parts: unknown[]) =>
      createManagedCopilotModel(
        {
          beginCopilotTextTurn: async () => ({
            connection: {
              protocol,
              baseUrl: 'https://example.test/v1',
              apiKey: 'fixture',
              model: 'fixture',
            },
            assertActive: async () => {},
            finish: async () => {},
          }),
        } as any,
        async () =>
          protocol === 'responses'
            ? new Response(
                'data: ' +
                  JSON.stringify({ type: 'response.completed', response: { output: parts } }) +
                  '\n\n',
              )
            : Response.json({ content: parts, stop_reason: 'tool_use' }),
      );
    const argument = { intent: 'find', target: '论文' };
    const example = JSON.stringify({ action: 'lookup', ...argument });
    const ordinary =
      protocol === 'responses'
        ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: example }] }
        : { type: 'text', text: example };
    const tool =
      protocol === 'responses'
        ? { type: 'function_call', name: 'lookup_workspace', arguments: JSON.stringify(argument) }
        : { type: 'tool_use', name: 'lookup_workspace', input: argument };
    const run = (parts: unknown[]) => make(parts)(input(), () => {}, new AbortController().signal);
    expect(await run([ordinary])).toEqual({ action: 'reply', text: example });
    expect(await run([tool])).toEqual({ action: 'lookup', ...argument });
    await expect(run([tool, tool])).rejects.toThrow();
    await expect(run([{ ...tool, name: 'unknown_tool' }])).rejects.toThrow();
  },
);

it('checks the model binding at turn boundaries without a remote lookup for every stream fragment', async () => {
  let checks = 0;
  const model = createManagedCopilotModel(
    {
      beginCopilotTextTurn: async () => ({
        connection: {
          protocol: 'responses',
          baseUrl: 'https://example.test',
          model: 'fixture',
          apiKey: 'fixture',
          revision: '1',
        },
        assertActive: async () => {
          checks++;
        },
        finish: async () => {},
      }),
    },
    async () => {
      const encoder = new TextEncoder();
      const event = {
        type: 'response.completed',
        response: {
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: '你好。' }],
            },
          ],
        },
      };
      return new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < 64; i++) controller.enqueue(encoder.encode(': ping\n\n'));
            controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
            controller.close();
          },
        }),
      );
    },
  );
  expect(await model(input(), () => {}, new AbortController().signal)).toEqual({
    action: 'reply',
    text: '你好。',
  });
  expect(checks).toBe(2);
});

it.each(['responses', 'anthropic'])(
  'publishes only the first spoken sentence and finishes %s before socket close',
  async (protocol) => {
    const encoder = new TextEncoder();
    let writer!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        writer = c;
      },
    });
    const frame = (value: unknown) =>
      writer.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\n\n'));
    let first = '';
    const model = createManagedCopilotModel(
      {
        beginCopilotTextTurn: async () => ({
          connection: {
            protocol,
            model: 'fixture',
            baseUrl: 'https://fixture.test',
            apiKey: 'test',
          },
          assertActive: async () => {},
          finish: async () => {},
        }),
      } as any,
      async () => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
    );
    const answer = model(
      input(),
      () => {},
      new AbortController().signal,
      (text) => {
        first = text;
      },
    );
    if (protocol === 'responses') {
      frame({ type: 'response.reasoning_text.delta', delta: '内部内容。' });
      frame({ type: 'response.output_text.delta', delta: '我在。说吧！' });
    } else {
      frame({ type: 'message_start', message: { role: 'assistant' } });
      frame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      frame({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: '我在。说吧！' },
      });
    }
    await expect.poll(() => first, { timeout: 900 }).toBe('我在。');
    if (protocol === 'responses')
      frame({
        type: 'response.completed',
        response: {
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: '我在。说吧！' }],
            },
          ],
        },
      });
    else {
      frame({ type: 'content_block_stop', index: 0 });
      frame({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
      frame({ type: 'message_stop' });
    }
    await expect(answer).resolves.toEqual({ action: 'reply', text: '我在。说吧！' });
  },
);
