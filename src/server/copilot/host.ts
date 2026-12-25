import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { CopilotService, type CopilotSnapshot, type CopilotSession } from './service.js';
import { createManagedCopilotModel } from './model.js';
import type { AppOptions } from '../app.js';
import type { AppWorkspaceService } from '../app-workspace-service.js';
import type { RoomCoordinatorService } from '../room-coordinator/service.js';
import type { RemoteContext } from '../remote/types.js';
import type { AppWorkspaceSession } from '../../shared/agent-workspace.js';
import type { DeliveryStatus } from '../../shared/codex-sync.js';
import { pendingCodexInteractions } from '../../shared/codex-interactions.js';
export interface HostCopilotOptions {
  dataDir: string;
  modelService: AppOptions['modelService'];
  store: Pick<AppOptions['store'], 'listTasks'>;
  workspace: AppOptions['workspace'];
  appWorkspace?: Partial<Pick<AppWorkspaceService, 'list' | 'read'>>;
  codexServer?: AppOptions['codexServer'];
  codexSync?: AppOptions['codexSync'];
  codexControls?: Pick<NonNullable<AppOptions['codexControls']>, 'list'>;
  roomCoordinator?: RoomCoordinatorService;
  authority?: (context: RemoteContext) => () => void;
}
const fail = (message: string, status = 409) => Object.assign(Error(message), { status });
const binding = (s: AppWorkspaceSession) =>
  createHash('sha256')
    .update(
      JSON.stringify([s.id, s.projectId, s.agent, s.executionDriver ?? null, s.nativeThreadId]),
    )
    .digest('hex');
const deliveryStatus = (
  status: DeliveryStatus | undefined,
): 'accepted' | 'running' | 'completed' | 'failed' | 'unknown' =>
  status === 'completed'
    ? 'completed'
    : status === 'running'
      ? 'running'
      : ['failed', 'interrupted', 'cancelled'].includes(status ?? '')
        ? 'failed'
        : ['queued', 'submitting', 'accepted'].includes(status ?? '')
          ? 'accepted'
          : 'unknown';

/** Current-host resources only. A room-only capability never grants the catalog. */
export function createHostCopilot(o: HostCopilotOptions): CopilotService {
  const authorize = (context: RemoteContext) => {
    context.assertAuthorized();
    context.signal.throwIfAborted();
    if (context.principal?.sessionId.startsWith('paired-room:'))
      throw fail('此连接仅有指定房间权限，未授权小舱读取主机或调用模型。', 403);
  };
  const directory = async (context: RemoteContext) => {
    authorize(context);
    // AppWorkspaceService.list enriches every Server entry with full detail.
    // Broad Copilot lookup uses only the already published directory summaries.
    const d = o.workspace?.directory() ?? {
      sessions: [],
      projects: [],
      sync: { available: false },
    };
    authorize(context);
    return d;
  };
  const current = (id: string) =>
    o.workspace?.directory().sessions.find((s) => s.id === id && !s.archived);
  const nativePending = async (s: AppWorkspaceSession, context: RemoteContext) => {
    if (!s.nativeThreadId || !o.codexControls)
      return s.pendingInteractionCount ?? s.summary?.pendingInteractionCount;
    authorize(context);
    const view = await o.codexControls.list(s.nativeThreadId, undefined, 'background');
    authorize(context);
    const latest = current(s.id);
    if (
      !latest ||
      binding(latest) !== binding(s) ||
      view.threadId !== s.nativeThreadId ||
      view.warning
    )
      throw fail('原会话审批状态或执行绑定尚未核对；尚未投递。');
    return pendingCodexInteractions(view).length;
  };
  const configured = o.modelService ? createManagedCopilotModel(o.modelService) : undefined;
  return new CopilotService({
    directory: join(o.dataDir, 'copilot'),
    authorize,
    model: async (input, guard, signal, firstSentence) => {
      guard();
      if (!configured) throw fail('当前主机的助手模型尚未就绪，请检查原模型连接。', 503);
      return configured(input, guard, signal, firstSentence);
    },
    snapshot: async (context, request) => {
      const d = await directory(context),
        sessions: CopilotSession[] = [],
        tasks: CopilotSnapshot['tasks'] = [],
        projects = new Map(d.projects.map((project) => [project.id, project.name]));
      for (const s of d.sessions.filter((s) => !s.archived)) {
        const details = request?.details && request.sessionId === s.id;
        let state = s.summary?.state ?? 'unknown',
          pending = s.pendingInteractionCount ?? s.summary?.pendingInteractionCount ?? 0,
          canSend = s.summary?.capabilities.send === true,
          preview: string | undefined;
        if (details && s.agent === 'deepseek' && o.roomCoordinator) {
          try {
            const v = o.roomCoordinator.view(s.id);
            state = v.room.status;
            canSend = v.configured;
            preview = v.detail.items.filter((i) => i.role === 'assistant').at(-1)?.text;
            tasks.push(
              ...v.tasks.map((t) => ({
                title: t.title,
                state: t.state,
                sessionId: s.id,
              })),
            );
          } catch {
            state = 'unknown';
          }
        } else if (
          details &&
          s.agent === 'codex' &&
          s.executionDriver === 'codex-server' &&
          o.codexServer?.hasSession(s.id)
        ) {
          const v = o.codexServer.session(s.id);
          state = v.state;
          pending = v.pending.length;
          canSend = !!v.model && !!v.effort;
          preview = v.messages.filter((m) => m.role === 'assistant').at(-1)?.text;
        } else if (s.agent === 'codex' && s.nativeThreadId) {
          // Unknown approval state is not permission to dispatch into a native Session.
          canSend =
            !!o.codexSync &&
            s.summary?.capabilities.send === true &&
            (s.pendingInteractionCount ?? s.summary?.pendingInteractionCount) === 0;
          if (details && request.intent === 'send') {
            const count = await nativePending(s, context);
            pending = count ?? pending;
            canSend = !!o.codexSync && count === 0;
          } else if (details && o.appWorkspace?.read) {
            const detail = await o.appWorkspace.read(s.id, 20);
            authorize(context);
            const latest = current(s.id);
            if (
              !latest ||
              binding(latest) !== binding(s) ||
              detail.session.id !== s.nativeThreadId ||
              (detail.workspace && detail.workspace.sessionId !== s.id)
            )
              throw fail('原会话身份或执行绑定已变化，请重新查询。');
            state = detail.session.state;
            pending = detail.session.pendingInteractionCount ?? pending;
            canSend = canSend && detail.session.capabilities.send;
            preview = detail.items.filter((item) => item.role === 'assistant').at(-1)?.text;
          }
        }
        sessions.push({
          id: s.id,
          title: s.title,
          room: projects.get(s.projectId),
          state,
          pending,
          canSend,
          preview: preview?.slice(0, 800),
          binding: binding(s),
        });
      }
      if (request?.intent === 'status' && request.includeTasks && !request.details)
        tasks.push(
          ...o.store.listTasks().map((t) => ({
            title: t.title,
            state: t.status,
          })),
        );
      authorize(context);
      return {
        sessions,
        tasks,
        devices: [{ name: '当前授权电脑（仅此连接范围）', state: 'connected' }],
        complete: !('sync' in d) || d.sync?.available !== false,
      };
    },
    deliver: async (id, text, requestId, context, expectedBinding) => {
      const d = await directory(context),
        s = d.sessions.find((s) => s.id === id && !s.archived);
      if (!s || (expectedBinding && binding(s) !== expectedBinding))
        throw fail('原会话的设备、房间或执行绑定已变化；尚未投递。');
      const recheck = (checkPending = true) => {
        authorize(context);
        const latest = current(id);
        if (o.workspace && (!latest || binding(latest) !== binding(s)))
          throw fail('原会话映射已变化；尚未投递。');
        if (checkPending && s.agent === 'codex') {
          if (s.executionDriver !== 'codex-server' && o.codexControls) return;
          const pending =
            s.executionDriver === 'codex-server'
              ? o.codexServer?.session(s.id).pending.length
              : ((latest ?? s).pendingInteractionCount ??
                (latest ?? s).summary?.pendingInteractionCount);
          if (pending !== 0) throw fail('原会话的审批状态已变化或尚未核对；尚未投递。');
        }
      };
      recheck();
      if (s.agent === 'deepseek' && o.roomCoordinator) {
        const guard = o.authority?.(context) ?? context.assertAuthorized;
        guard();
        await o.roomCoordinator.send(s.id, { requestId, text }, guard);
        authorize(context);
        return { status: 'accepted' };
      }
      if (s.agent !== 'codex') throw fail('此会话尚未接入原消息投递接口。');
      if (s.executionDriver === 'codex-server') {
        const server = o.codexServer;
        if (!server?.hasSession(s.id)) throw fail('原 Codex Server 会话尚未就绪。');
        const original = server.session(s.id);
        if (original.pending.length) throw fail('原会话正在等待主人处理审批或问题。');
        if (!original.model || !original.effort) throw fail('请先在原会话选择模型与思考强度。');
        await server.sendRequest(
          s.id,
          { requestId, text, model: original.model, effort: original.effort },
          async () => recheck(),
        );
        recheck(false);
        o.roomCoordinator?.humanInput(s.id, requestId);
        return { status: deliveryStatus(server.deliveries(s.id, [requestId])[0]?.status) };
      }
      const native = o.codexSync;
      if (!s.nativeThreadId || !native) throw fail('原本机会话尚未接通。');
      if (
        !o.codexControls &&
        (s.pendingInteractionCount ?? s.summary?.pendingInteractionCount) !== 0
      )
        throw fail('原会话的审批状态尚未核对；尚未投递。');
      const status = await native.status();
      recheck();
      if (!status.canSend) throw fail(status.reason || '原会话连接不可用。');
      if ((await nativePending(s, context)) !== 0)
        throw fail('原会话正在等待主人处理审批或状态尚未核对；尚未投递。');
      recheck(false);
      const result = native.submit
        ? await native.submit(s.nativeThreadId, { requestId, text }, 'queue')
        : await native.send(s.nativeThreadId, { requestId, text });
      recheck(false);
      o.roomCoordinator?.humanInput(s.nativeThreadId, requestId);
      return { status: deliveryStatus(result.status) };
    },
  });
}
