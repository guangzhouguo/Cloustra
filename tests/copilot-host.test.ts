import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createHostCopilot } from '../src/server/copilot/host';
import * as CopilotModel from '../src/server/copilot/model';
import type { RemoteContext } from '../src/server/remote/types';
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
  vi.restoreAllMocks();
});
const context = (): RemoteContext => ({
  accessMode: 'remote',
  csrfToken: 'test-only',
  signal: new AbortController().signal,
  assertAuthorized() {},
});
it('maps an app Session to its original native ID without creating a thread or changing settings', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-host-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const appId = randomUUID(),
    nativeId = randomUUID(),
    projectId = randomUUID(),
    sent: any[] = [];
  const session = {
    id: appId,
    title: '报告会话',
    projectId,
    cwd: '/not-exposed',
    nativeThreadId: nativeId,
    agent: 'codex',
    archived: false,
    pendingInteractionCount: 0,
    updatedAt: 'fixture',
    summary: { state: 'idle', capabilities: { send: true } },
  };
  vi.spyOn(CopilotModel, 'createManagedCopilotModel').mockReturnValue(async () => ({
    action: 'lookup',
    intent: 'send',
    target: '报告会话',
  }));
  const host = createHostCopilot({
    dataDir,
    modelService: {} as any,
    workspace: {
      directory: () => ({ projects: [{ id: projectId, name: '报告房间' }], sessions: [session] }),
    } as any,
    store: { listTasks: () => [] },
    codexSync: {
      status: async () => ({ state: 'ready', canSend: true, reason: '' }),
      list: () => [],
      send: async () => {
        throw Error('legacy fallback is unexpected');
      },
      submit: async (...args: any[]) => {
        sent.push(args);
        return { status: 'accepted' } as any;
      },
    },
  });
  cleanup.push(() => host.close());
  const requestId = randomUUID(),
    text = '发给报告会话：检查今天的数据';
  const result = await host.turn({ requestId, text, history: [] }, context());
  expect(sent).toEqual([[nativeId, { requestId, text }, 'queue']]);
  expect(result.links?.[0].sessionId).toBe(appId);
  expect(result.text).toContain('未确认执行完成');
});
it('does not expose host data to a room-only pairing and does not treat a missing model as ready', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-host-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  let reads = 0;
  const host = createHostCopilot({
    dataDir,
    modelService: undefined,
    store: {
      listTasks: () => {
        reads++;
        return [];
      },
    },
    workspace: undefined,
  });
  cleanup.push(() => host.close());
  const ctx = context();
  ctx.principal = {
    computerId: randomUUID(),
    origin: 'https://fixture.invalid',
    preview: false,
    sessionId: 'paired-room:' + randomUUID(),
  };
  await expect(
    host.turn({ requestId: randomUUID(), text: '看看所有任务', history: [] }, ctx),
  ).rejects.toThrow(/权限|授权/);
  expect(reads).toBe(0);
  await expect(
    host.turn({ requestId: randomUUID(), text: '你好', history: [] }, context()),
  ).rejects.toThrow(/模型/);
});
it('chats across turns without touching a disconnected workspace', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-host-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  let reads = 0;
  vi.spyOn(CopilotModel, 'createManagedCopilotModel').mockReturnValue(async (input) => ({
    action: 'reply',
    text: input.history.length ? '继续聊。' : '你好。',
  }));
  const host = createHostCopilot({
    dataDir,
    modelService: {} as any,
    workspace: undefined,
    appWorkspace: {
      list: async () => {
        reads++;
        throw Error('workspace offline');
      },
    },
    store: {
      listTasks: () => {
        throw Error('ordinary chat must not read tasks');
      },
    },
  });
  cleanup.push(() => host.close());
  expect(
    await host.turn({ requestId: randomUUID(), text: '你好', history: [] }, context()),
  ).toEqual({
    text: '你好。',
  });
  expect(
    await host.turn(
      { requestId: randomUUID(), text: '继续', history: [{ role: 'assistant', text: '你好。' }] },
      context(),
    ),
  ).toEqual({ text: '继续聊。' });
  expect(reads).toBe(0);
});
it('rechecks newly arrived native approvals after asynchronous connection readiness', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-approval-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const id = randomUUID(),
    projectId = randomUUID();
  let sends = 0;
  const s = {
    id,
    title: '报告会话',
    projectId,
    cwd: '/private',
    nativeThreadId: randomUUID(),
    agent: 'codex',
    archived: false,
    pendingInteractionCount: 0,
    updatedAt: 'fixture',
    summary: { state: 'idle', capabilities: { send: true } },
  };
  vi.spyOn(CopilotModel, 'createManagedCopilotModel').mockReturnValue(async () => ({
    action: 'lookup',
    intent: 'send',
    target: '报告会话',
  }));
  const host = createHostCopilot({
    dataDir,
    modelService: {} as any,
    workspace: {
      directory: () => ({ projects: [{ id: projectId, name: '报告房间' }], sessions: [s] }),
    } as any,
    store: { listTasks: () => [] },
    codexSync: {
      status: async () => {
        s.pendingInteractionCount = 1;
        return { state: 'ready', canSend: true, reason: '' };
      },
      list: () => [],
      send: async () => {
        sends++;
        return { status: 'accepted' } as any;
      },
    },
  });
  cleanup.push(() => host.close());
  await expect(
    host.turn({ requestId: randomUUID(), text: '发给报告会话：继续', history: [] }, context()),
  ).rejects.toThrow(/审批/);
  expect(sends).toBe(0);
});
it('finds sessions and reports global status from published summaries without reading any session body', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-summary-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const projectId = randomUUID();
  const sessions = ['deepseek', 'codex', 'deepseek', 'codex'].map((agent, index) => ({
    id: randomUUID(),
    projectId,
    title: `报告会话${index + 1}`,
    agent,
    executionDriver: agent === 'codex' ? 'codex-server' : undefined,
    archived: false,
    nativeThreadId: randomUUID(),
    summary: { state: 'running', capabilities: { send: true } },
  }));
  const reads: string[] = [];
  let intent = 'find',
    taskReads = 0;
  vi.spyOn(CopilotModel, 'createManagedCopilotModel').mockReturnValue(async () => ({
    action: 'lookup',
    intent,
    ...(intent === 'find' ? { target: '会话' } : {}),
  }));
  const host = createHostCopilot({
    dataDir,
    modelService: {} as any,
    workspace: {
      directory: () => ({ projects: [{ id: projectId, name: '报告房间' }], sessions }),
    } as any,
    appWorkspace: {
      list: async () => {
        throw Error('enriched directory scans every Server body');
      },
    },
    store: {
      listTasks: () => {
        taskReads++;
        return [];
      },
    },
    codexServer: {
      hasSession: () => true,
      session: (id: string) => {
        reads.push(id);
        throw Error('session detail must stay lazy');
      },
    } as any,
    roomCoordinator: {
      view: (id: string) => {
        reads.push(id);
        throw Error('room detail must stay lazy');
      },
    } as any,
  });
  cleanup.push(() => host.close());
  const found = await host.turn(
    { requestId: randomUUID(), text: '找个会话', history: [] },
    context(),
  );
  expect(found.links).toHaveLength(4);
  expect(reads).toEqual([]);
  expect(taskReads).toBe(0);
  intent = 'status';
  const status = await host.turn(
    { requestId: randomUUID(), text: '看看所有任务进度', history: [] },
    context(),
  );
  expect(status.text).toContain('执行中');
  expect(reads).toEqual([]);
  expect(taskReads).toBe(1);
});
it('loads progress only for the uniquely named room or Server session', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-lazy-progress-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const projectId = randomUUID(),
    roomId = randomUUID(),
    serverId = randomUUID(),
    otherId = randomUUID();
  const sessions = [
    { id: roomId, title: '报告主会话', agent: 'deepseek' },
    { id: serverId, title: '核对会话', agent: 'codex', executionDriver: 'codex-server' },
    { id: otherId, title: '其他会话', agent: 'codex', executionDriver: 'codex-server' },
  ].map((s) => ({
    ...s,
    projectId,
    archived: false,
    nativeThreadId: randomUUID(),
    summary: { state: 'idle', capabilities: { send: true } },
  }));
  const reads: string[] = [];
  let target = '报告主会话';
  vi.spyOn(CopilotModel, 'createManagedCopilotModel').mockReturnValue(async () => ({
    action: 'lookup',
    intent: 'status',
    target,
  }));
  const host = createHostCopilot({
    dataDir,
    modelService: {} as any,
    workspace: {
      directory: () => ({ projects: [{ id: projectId, name: '报告房间' }], sessions }),
    } as any,
    store: { listTasks: () => [] },
    roomCoordinator: {
      view: (id: string) => {
        reads.push(id);
        if (id !== roomId) throw Error('wrong room');
        return {
          room: { status: 'routing' },
          configured: true,
          detail: { items: [{ role: 'assistant', text: '已核对两份报告' }] },
          tasks: [],
        };
      },
    } as any,
    codexServer: {
      hasSession: () => true,
      session: (id: string) => {
        reads.push(id);
        if (id !== serverId) throw Error('other body is private');
        return {
          state: 'running',
          pending: [],
          model: 'fixture',
          effort: 'medium',
          messages: [{ role: 'assistant', text: '正在核对第三份报告' }],
        };
      },
    } as any,
  });
  cleanup.push(() => host.close());
  expect(
    (
      await host.turn(
        { requestId: randomUUID(), text: '报告主会话进度如何', history: [] },
        context(),
      )
    ).text,
  ).toContain('已核对两份报告');
  expect(reads).toEqual([roomId]);
  target = '核对会话';
  expect(
    (await host.turn({ requestId: randomUUID(), text: '核对会话进度如何', history: [] }, context()))
      .text,
  ).toContain('正在核对第三份报告');
  expect(reads).toEqual([roomId, serverId]);
});
it('checks only the addressed native approvals when the published summary has no transient count', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'copilot-native-lazy-'));
  cleanup.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const id = randomUUID(),
    nativeThreadId = randomUUID(),
    projectId = randomUUID(),
    approvals: string[] = [],
    sends: string[] = [];
  const selected = {
    id,
    title: '报告会话',
    projectId,
    nativeThreadId,
    agent: 'codex',
    archived: false,
    summary: { state: 'idle', capabilities: { send: true } },
  };
  const other = { ...selected, id: randomUUID(), title: '其他会话', nativeThreadId: randomUUID() };
  vi.spyOn(CopilotModel, 'createManagedCopilotModel').mockReturnValue(async () => ({
    action: 'lookup',
    intent: 'send',
    target: '报告会话',
  }));
  const host = createHostCopilot({
    dataDir,
    modelService: {} as any,
    workspace: {
      directory: () => ({
        projects: [{ id: projectId, name: '报告房间' }],
        sessions: [selected, other],
      }),
    } as any,
    store: { listTasks: () => [] },
    codexControls: {
      list: async (threadId: string) => {
        approvals.push(threadId);
        if (threadId !== nativeThreadId) throw Error('unrelated approvals must stay unread');
        return { threadId, items: [] };
      },
    } as any,
    codexSync: {
      status: async () => ({ state: 'ready', canSend: true, reason: '' }),
      list: () => [],
      send: async (threadId: string) => {
        sends.push(threadId);
        return { status: 'accepted' } as any;
      },
    },
  } as any);
  cleanup.push(() => host.close());
  expect(
    (
      await host.turn(
        { requestId: randomUUID(), text: '发给报告会话：检查报告', history: [] },
        context(),
      )
    ).text,
  ).toContain('已接受');
  expect(sends).toEqual([nativeThreadId]);
  expect(approvals.length).toBeGreaterThan(0);
  expect(approvals.every((threadId) => threadId === nativeThreadId)).toBe(true);
});
