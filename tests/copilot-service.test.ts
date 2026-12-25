import { vi, afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  CopilotService,
  type CopilotOptions,
  type CopilotSnapshot,
} from '../src/server/copilot/service';
import type { RemoteContext } from '../src/server/remote/types';
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'copilot-fixture-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const sessionId = randomUUID();
  let authorized = true,
    modelCalls = 0,
    decision: unknown = { action: 'lookup', intent: 'status', target: '报告' };
  const sends: any[] = [];
  const facts: CopilotSnapshot = {
    complete: true,
    devices: [{ name: '当前电脑', state: 'online' }],
    tasks: [{ title: '检查报告', state: 'running' }],
    sessions: [
      {
        id: sessionId,
        title: '报告会话',
        room: '报告房间',
        state: 'idle',
        pending: 0,
        canSend: true,
        preview: '正在核对材料',
      },
    ],
  };
  const context: RemoteContext = {
    accessMode: 'remote',
    csrfToken: 'fixture-owner-a',
    signal: new AbortController().signal,
    assertAuthorized() {
      if (!authorized) throw Object.assign(Error('revoked'), { status: 403 });
    },
  };
  const options: CopilotOptions = {
    directory,
    snapshot: () => structuredClone(facts),
    model: async () => {
      modelCalls++;
      return decision;
    },
    deliver: async (...args) => {
      sends.push(args);
      return { status: 'accepted' };
    },
  };
  const service = new CopilotService(options);
  cleanups.push(() => service.close());
  const input = () => ({ requestId: randomUUID(), text: '看看报告进度', history: [] });
  return {
    service,
    options,
    context,
    facts,
    sessionId,
    sends,
    input,
    decide: (v: unknown) => (decision = v),
    revoke: () => (authorized = false),
    calls: () => modelCalls,
  };
}
it('reads authorized progress only after a resource intent and never puts the directory into the model', async () => {
  const f = fixture(),
    seen: any[] = [];
  f.options.model = async (input) => {
    seen.push(input);
    return { action: 'lookup', intent: 'status', target: '报告' };
  };
  const result = await f.service.turn(f.input(), f.context);
  expect(result.text).toContain('报告会话');
  expect(result.links).toEqual([{ label: '报告会话', sessionId: f.sessionId }]);
  expect(seen[0].facts.sessions).toEqual([]);
  expect(seen[0].facts.tasks).toEqual([]);
  expect(f.sends).toHaveLength(0);
});
it('delivers only an explicit real target through the original interface and distinguishes acceptance from execution', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  const input = { ...f.input(), text: '请发给报告会话：核对今天的数据' };
  const result = await f.service.turn(input, f.context);
  expect(f.sends).toHaveLength(1);
  expect(f.sends[0].slice(0, 3)).toEqual([f.sessionId, input.text, input.requestId]);
  expect(result.text).toContain('已接受');
  expect(result.text).toContain('未确认执行完成');
  expect(await f.service.turn(input, f.context)).toEqual(result);
  expect(f.sends).toHaveLength(1);
  expect(f.calls()).toBe(1);
  await expect(f.service.turn({ ...input, text: '其他内容' }, f.context)).rejects.toThrow();
  expect(f.sends).toHaveLength(1);
});
it('does not turn a greeting, unknown target, or a pending approval into a dispatch', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  await expect(f.service.turn({ ...f.input(), text: '你好' }, f.context)).rejects.toThrow(
    /明确|目标/,
  );
  expect(f.sends).toHaveLength(0);
  f.decide({ action: 'lookup', intent: 'send', target: '不属于当前主机' });
  await expect(
    f.service.turn({ ...f.input(), text: '发给报告会话：继续' }, f.context),
  ).rejects.toThrow(/目标/);
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  f.facts.sessions[0].pending = 1;
  await expect(
    f.service.turn({ ...f.input(), text: '发给报告会话：继续' }, f.context),
  ).rejects.toThrow(/审批/);
  expect(f.sends).toHaveLength(0);
});
it('rechecks authority and session membership after model completion', async () => {
  const f = fixture();
  f.options.model = async () => {
    f.revoke();
    return { action: 'lookup', intent: 'send', target: '报告会话' };
  };
  await expect(
    f.service.turn({ ...f.input(), text: '发给报告会话：继续' }, f.context),
  ).rejects.toThrow(/revoked/);
  expect(f.sends).toHaveLength(0);
});
it('fences uncertain delivery across restart and isolates another authorized caller', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  f.options.deliver = async () => {
    f.sends.push('sent');
    throw Error('disconnected after acceptance');
  };
  const input = { ...f.input(), text: '发给报告会话：继续' };
  await expect(f.service.turn(input, f.context)).rejects.toThrow();
  await f.service.close();
  const restarted = new CopilotService(f.options);
  cleanups.push(() => restarted.close());
  await expect(restarted.turn(input, f.context)).rejects.toThrow();
  expect(f.sends).toHaveLength(1);
  expect(f.calls()).toBe(1);
  const other = { ...f.context, csrfToken: 'fixture-owner-b' };
  f.options.deliver = async () => ({ status: 'completed' });
  expect((await restarted.turn(input, other)).text).toContain('确认完成');
  expect(f.calls()).toBe(2);
});
it('drops links to removed sessions when reading an existing receipt', async () => {
  const f = fixture(),
    input = f.input();
  await f.service.turn(input, f.context);
  f.facts.sessions = [];
  expect((await f.service.turn(input, f.context)).links).toBeUndefined();
  expect(f.calls()).toBe(1);
});
it('opens only one explicitly named authorized session, never merely a search result', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'open', target: '报告会话' });
  expect(
    (await f.service.turn({ ...f.input(), text: '打开报告会话' }, f.context)).openSessionId,
  ).toBe(f.sessionId);
  f.decide({ action: 'lookup', intent: 'find', target: '报告会话' });
  expect(
    (await f.service.turn({ ...f.input(), text: '找一下报告会话' }, f.context)).openSessionId,
  ).toBeUndefined();
  f.decide({ action: 'lookup', intent: 'open', target: '报告会话' });
  expect(
    (await f.service.turn({ ...f.input(), text: '不要打开报告会话' }, f.context)).openSessionId,
  ).toBeUndefined();
  f.facts.sessions.push({ ...f.facts.sessions[0], id: randomUUID() });
  expect(
    (await f.service.turn({ ...f.input(), text: '打开报告会话' }, f.context)).openSessionId,
  ).toBeUndefined();
});
it('keeps multi-turn ordinary chat working without a workspace or directory read', async () => {
  const f = fixture(),
    seen: any[] = [];
  let reads = 0;
  f.options.snapshot = () => {
    reads++;
    throw Error('workspace disconnected');
  };
  f.options.model = async (input) => {
    seen.push(input);
    return { action: 'reply', text: input.history.length ? '我记得刚才的讨论。' : '你好。' };
  };
  expect(await f.service.turn({ ...f.input(), text: '你好' }, f.context)).toEqual({
    text: '你好。',
  });
  const history = [
    { role: 'user' as const, text: '你好' },
    { role: 'assistant' as const, text: '你好。' },
  ];
  expect(
    await f.service.turn({ ...f.input(), text: '我们刚才说了什么', history }, f.context),
  ).toEqual({
    text: '我记得刚才的讨论。',
  });
  expect(reads).toBe(0);
  expect(seen[1].history).toEqual(history);
});
it('expires ordinary chat material but retains write fences without blocking another caller', async () => {
  const f = fixture();
  let now = 1;
  f.options.now = () => now;
  f.decide({ action: 'reply', text: '普通回答' });
  const chat = { ...f.input(), text: '你好' };
  await f.service.turn(chat, f.context);
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  const write = { ...f.input(), text: '发给报告会话：继续' };
  await f.service.turn(write, f.context);
  expect(f.sends).toHaveLength(1);
  now += 8 * 24 * 60 * 60 * 1000;
  f.decide({ action: 'reply', text: '新的普通回答' });
  expect(await f.service.turn(chat, f.context)).toEqual({ text: '新的普通回答' });
  await expect(f.service.turn(write, f.context)).rejects.toThrow(/过期|核对/);
  expect(f.sends).toHaveLength(1);
  expect(f.calls()).toBe(3);
});
it('never dispatches a negated explicit target even when the model proposes sending', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  await expect(
    f.service.turn({ ...f.input(), text: '不要发给报告会话' }, f.context),
  ).rejects.toThrow(/明确/);
  await expect(
    f.service.turn({ ...f.input(), text: '别让报告会话执行任务' }, f.context),
  ).rejects.toThrow(/明确/);
  expect(f.sends).toHaveLength(0);
});

it('limits live speech to its authenticated device and forgets it when the turn finishes', async () => {
  const f = fixture(),
    input = f.input();
  let release!: () => void;
  f.options.model = async (_input, _guard, _signal, first) => {
    first?.('这是第一句。');
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { action: 'reply', text: '这是第一句。还有第二句。' };
  };
  const owner = { ...f.context, copilotPeer: 'device-A' };
  const turn = f.service.turn(input, owner);
  try {
    expect(
      await f.service.firstSentence(input.requestId, { ...owner, copilotPeer: 'device-B' }),
    ).toBe('');
    expect(await f.service.firstSentence(input.requestId, owner)).toBe('这是第一句。');
    await expect(
      f.service.firstSentence(input.requestId, { ...owner, signal: AbortSignal.abort() }),
    ).rejects.toThrow();
  } finally {
    release();
  }
  await turn;
  expect(await f.service.firstSentence(input.requestId, owner)).toBe('');
});

it('asks for the subject of an unqualified check without reading the workspace, including inside a session', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'status' });
  const reads = vi.spyOn(f.options, 'snapshot');
  for (const sessionId of [undefined, f.sessionId]) {
    const result = await f.service.turn(
      { ...f.input(), text: '你直接给我去检检测一下。', sessionId },
      f.context,
    );
    expect(result.text).toMatch(/检测什么|检测哪|检查什么/);
    expect(result.links).toBeUndefined();
  }
  expect(reads).not.toHaveBeenCalled();
});

it('summarizes overall status and keeps unrelated task errors out of scoped answers', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'status' });
  f.facts.tasks.push({
    title: '另一个人的旧任务',
    state: 'failed',
    error: 'Invalid schema for function — request_id: internal',
  });
  f.facts.sessions[0].state = 'inProgress';
  for (const text of ['看看云舱整体状态', '看看这个会话的进度', '现在设备在线吗']) {
    const result = await f.service.turn({ ...f.input(), text, sessionId: f.sessionId }, f.context);
    expect(result.text).not.toMatch(/另一个人的旧任务|Invalid schema|request_id|inProgress/);
    if (text.includes('会话')) expect(result.text).toContain('执行中');
    if (text.includes('设备')) expect(result.text).not.toContain('报告会话');
  }
});

it('uses the immediately preceding user-named session for a read-only follow-up', async () => {
  const f = fixture();
  f.decide({ action: 'lookup', intent: 'status', target: '报告会话' });
  const turn = {
    ...f.input(),
    text: '直接帮我检测一下',
    history: [{ role: 'user' as const, text: '我想看报告会话的进度' }],
  };
  expect((await f.service.turn(turn, f.context)).links).toEqual([
    { label: '报告会话', sessionId: f.sessionId },
  ]);
  f.decide({ action: 'lookup', intent: 'send', target: '报告会话' });
  await expect(f.service.turn({ ...turn, requestId: randomUUID() }, f.context)).rejects.toThrow(
    /目标/,
  );
  expect(f.sends).toHaveLength(0);
});
