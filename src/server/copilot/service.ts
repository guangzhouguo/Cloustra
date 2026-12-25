import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  copilotReplySchema,
  copilotTurnSchema,
  type CopilotReply,
  type CopilotTurnInput,
} from '../../shared/remote/copilot.js';
import type { RemoteContext } from '../remote/types.js';
import { inferenceDatabase } from '../brain-inference/database.js';
import { brainCanonical } from '../../shared/brain-messages.js';
import { redactError } from '../security.js';

export interface CopilotSession {
  id: string;
  title: string;
  room?: string;
  state: string;
  pending: number;
  preview?: string;
  canSend: boolean;
  binding?: string;
}
export interface CopilotSnapshot {
  sessions: CopilotSession[];
  tasks: Array<{ title: string; state: string; sessionId?: string; error?: string }>;
  devices: Array<{ name: string; state: string }>;
  complete: boolean;
}
export interface CopilotSnapshotRequest {
  intent: 'status' | 'find' | 'open' | 'send' | 'verify';
  sessionId?: string;
  details?: boolean;
  includeTasks?: boolean;
}
export type CopilotDecision =
  | { action: 'reply'; text: string }
  | { action: 'lookup'; intent: 'status' | 'find' | 'open' | 'send'; target?: string };
export type CopilotModel = (
  input: CopilotTurnInput & { scope: string; facts: CopilotSnapshot },
  guard: () => void,
  signal: AbortSignal,
  onFirstSentence?: (text: string) => void,
) => Promise<unknown>;
export interface CopilotOptions {
  directory: string;
  snapshot: (
    context: RemoteContext,
    request?: CopilotSnapshotRequest,
  ) => CopilotSnapshot | Promise<CopilotSnapshot>;
  model: CopilotModel;
  deliver: (
    sessionId: string,
    text: string,
    requestId: string,
    context: RemoteContext,
    expectedBinding?: string,
  ) => Promise<{
    status: 'accepted' | 'running' | 'completed' | 'failed' | 'unknown';
    text?: string;
  }>;
  authorize?: (context: RemoteContext) => void;
  now?: () => number;
}
const decisionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('reply'), text: z.string().trim().min(1).max(16000) }).strict(),
  z
    .object({
      action: z.literal('lookup'),
      intent: z.enum(['status', 'find', 'open', 'send']),
      target: z.string().trim().min(1).max(200).optional(),
    })
    .strict(),
]);
const fail = (message: string, status = 409) => Object.assign(Error(message), { status });
const hash = (value: unknown) => createHash('sha256').update(brainCanonical(value)).digest('hex');
type Receipt = { fingerprint: string; state: string; result: string | null; error: string | null };
function explicitDispatch(
  input: CopilotTurnInput,
  target: CopilotSession,
  sessions: CopilotSession[],
) {
  const names = [
    target.id,
    ...(target.title.trim().length >= 2 &&
    sessions.filter((s) => s.title === target.title).length === 1
      ? [target.title]
      : []),
    ...(input.sessionId === target.id ? ['这个会话', '当前会话'] : []),
  ];
  return names.some((name) => {
    const index = input.text.indexOf(name);
    if (index < 0) return false;
    const before = input.text.slice(0, index),
      after = input.text.slice(index + name.length);
    if (/(?:不要|不许|禁止|无需|先别|别|勿).{0,16}$/u.test(before)) return false;
    return (
      /(?:发送给|发给|发到|转交给?|转发给?|派给|委派给?|交给|请让|让|叫|通知|告诉|安排)\s*[「“"']?$/u.test(
        before,
      ) ||
      (/(?:给|向)\s*[「“"']?$/u.test(before) &&
        /^[」”"']?\s*(?:发送|发消息|派发|交代)/u.test(after))
    );
  });
}
function explicitOpen(text: string, target: CopilotSession, sessions: CopilotSession[]) {
  if (/(?:不要|不许|禁止|无需|先别|别|勿).{0,16}(?:打开|进入|切换到|带我去|跳到)/u.test(text))
    return false;
  const names = [
    target.id,
    ...(sessions.filter((s) => s.title === target.title).length === 1 ? [target.title] : []),
    ...(target.room && sessions.filter((s) => s.room === target.room).length === 1
      ? [target.room]
      : []),
  ];
  return names.some((name) => {
    const i = text.indexOf(name);
    return (
      i >= 0 &&
      /(?:打开|进入|切换到|带我去|跳到)\s*(?:我的|那个|这个)?\s*[「“"']?$/u.test(text.slice(0, i))
    );
  });
}
const readName = (text: string) =>
  text.trim().toLocaleLowerCase().replace(/\s+/gu, '').replace(/绘画/gu, '会话');
const statusName = (state: string) =>
  ({
    idle: '空闲',
    queued: '排队中',
    accepted: '已接受，尚未确认执行',
    running: '执行中',
    inProgress: '执行中',
    working: '执行中',
    routing: '正在分配任务',
    blocked: '受阻',
    sending: '正在投递',
    dispatching: '正在派发',
    waiting: '等待主人处理',
    review: '等待核对',
    completed: '已完成',
    succeeded: '已完成',
    failed: '失败',
    stopped: '已停止',
    cancelled: '已取消',
    interrupted: '已中断',
    unknown: '状态待核对',
    manual: '原会话由主人操作中',
    online: '在线',
    connected: '当前连接可达',
  })[state] ?? '状态未知';
// Untargeted reads return only the categories the user asked about.
function overviewScope(text: string) {
  const workspace =
    /云舱整体|整体状态|整个云舱|云舱.{0,4}(?:状态|情况|怎么样)|工作区概况|总览|概况|overview|workspace status/i.test(
      text,
    );
  return {
    devices: workspace || /设备|主机|电脑|连接|在线|devices?|hosts?|connection/i.test(text),
    sessions: workspace || /会话|房间|项目|任务|sessions?|rooms?|tasks?/i.test(text),
    tasks: workspace || /任务|tasks?/i.test(text),
  };
}
function summarizeStates(label: string, rows: Array<{ state: string }>) {
  if (!rows.length) return label + '暂无记录';
  const counts = new Map<string, number>();
  for (const row of rows) {
    const state = statusName(row.state);
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return label + '中' + [...counts].map(([state, count]) => count + ' 项' + state).join('，');
}
function statusPreview(text: string) {
  return /invalid schema for function/i.test(text) ? '模型未能加载工具定义。' : text.slice(0, 800);
}
/** No model tools or caller-supplied URLs. Original message delivery owns execution. */
export class CopilotService {
  private db;
  private closed = false;
  private active = new Set<Promise<CopilotReply>>();
  private firstSentences = new Map<string, Promise<string>>();
  private closing?: Promise<void>;
  constructor(private options: CopilotOptions) {
    this.db = inferenceDatabase(options.directory, 'copilot-receipts.sqlite');
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS copilot_receipts(scope TEXT NOT NULL,requestId TEXT NOT NULL,fingerprint TEXT NOT NULL,state TEXT NOT NULL,result TEXT,error TEXT,at INTEGER NOT NULL,PRIMARY KEY(scope,requestId)); UPDATE copilot_receipts SET state='unknown' WHERE state='pending';",
    );
    if (
      !this.db
        .prepare('PRAGMA table_info(copilot_receipts)')
        .all()
        .some((row) => row.name === 'effect')
    )
      this.db.exec(
        "ALTER TABLE copilot_receipts ADD COLUMN effect TEXT NOT NULL DEFAULT 'unknown';",
      );
  }
  turn(raw: CopilotTurnInput, context: RemoteContext): Promise<CopilotReply> {
    const work = this.perform(raw, context);
    this.active.add(work);
    void work.finally(() => this.active.delete(work)).catch(() => {});
    return work;
  }
  private guard(context: RemoteContext) {
    if (this.closed) throw fail('小舱连接已关闭。', 503);
    context.assertAuthorized();
    context.signal.throwIfAborted();
    this.options.authorize?.(context);
  }
  private speechKey(id: string, context: RemoteContext) {
    return hash([
      context.copilotPeer ??
        context.principal ?? { mode: context.accessMode, csrf: context.csrfToken },
      id,
    ]);
  }
  async firstSentence(id: string, context: RemoteContext) {
    this.guard(context);
    const first = this.firstSentences.get(this.speechKey(id, context));
    if (!first) return '';
    const deadline = AbortSignal.any([context.signal, AbortSignal.timeout(10000)]);
    let finish!: () => void;
    const timeout = new Promise<string>((resolve) => {
      finish = () => resolve('');
    });
    deadline.addEventListener('abort', finish, { once: true });
    try {
      const text = await Promise.race([first, timeout]);
      this.guard(context);
      return text;
    } finally {
      deadline.removeEventListener('abort', finish);
    }
  }
  private async facts(context: RemoteContext, request?: CopilotSnapshotRequest) {
    this.guard(context);
    const facts = await this.options.snapshot(context, request);
    this.guard(context);
    return facts;
  }
  private links(reply: CopilotReply, facts: CopilotSnapshot): CopilotReply {
    const links = reply.links?.flatMap((link) => {
      const s = facts.sessions.find((s) => s.id === link.sessionId);
      return s ? [{ label: s.title.slice(0, 200) || '打开会话', sessionId: s.id }] : [];
    });
    return {
      text: reply.text,
      ...(links?.length ? { links } : {}),
      ...(reply.openSessionId && facts.sessions.some((s) => s.id === reply.openSessionId)
        ? { openSessionId: reply.openSessionId }
        : {}),
    };
  }
  private async perform(raw: CopilotTurnInput, context: RemoteContext): Promise<CopilotReply> {
    this.guard(context);
    const input = copilotTurnSchema.parse(raw),
      scope = hash(
        context.principal ?? { accessMode: context.accessMode, csrfToken: context.csrfToken },
      ),
      fingerprint = hash(input);
    const now = (this.options.now ?? Date.now)(),
      cutoff = now - 7 * 24 * 60 * 60 * 1000;
    // Finished ordinary chat/reads have no external effects. Writes retain compact
    // durable fences; their expired result bodies do not consume the active quota.
    this.db
      .prepare(
        "DELETE FROM copilot_receipts WHERE effect IN ('chat','read') AND state IN ('complete','failed') AND at<?",
      )
      .run(cutoff);
    this.db
      .prepare(
        "UPDATE copilot_receipts SET state='expired',result=NULL,error=NULL WHERE effect='write' AND state IN ('complete','failed') AND at<?",
      )
      .run(cutoff);
    const prior = this.db
      .prepare(
        'SELECT fingerprint,state,result,error FROM copilot_receipts WHERE scope=? AND requestId=?',
      )
      .get(scope, input.requestId) as Receipt | undefined;
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw fail('请求编号已绑定其他内容；原消息未重新发送。');
      if (prior.state === 'complete' && prior.result) {
        const reply = copilotReplySchema.parse(JSON.parse(prior.result));
        return reply.links?.length || reply.openSessionId
          ? this.links(reply, await this.facts(context))
          : reply;
      }
      if (prior.state === 'failed')
        throw Object.assign(fail(prior.error ?? '这次没有收到回答。'), {
          code: 'COPILOT_NOT_DISPATCHED',
        });
      throw fail(prior.state === 'expired' ? '原投递记录已过期。' : '尚未收到原请求的最终结果。');
    }
    if (
      Number(
        this.db
          .prepare("SELECT COUNT(*) AS n FROM copilot_receipts WHERE scope=? AND state!='expired'")
          .get(scope)!.n,
      ) >= 10000
    )
      throw fail('这段时间的请求较多，请稍后再试。', 503);
    this.db
      .prepare(
        "INSERT INTO copilot_receipts(scope,requestId,fingerprint,state,result,error,at,effect) VALUES(?,?,?,'pending',NULL,NULL,?,'unknown')",
      )
      .run(scope, input.requestId, fingerprint, now);
    const speechKey = this.speechKey(input.requestId, context);
    let first!: (text: string) => void;
    this.firstSentences.set(
      speechKey,
      new Promise((resolve) => {
        first = resolve;
      }),
    );
    let delivering = false;
    try {
      // Ordinary chat never depends on the workspace or sends its catalog to inference.
      const value = await this.options.model(
        { ...input, scope, facts: { complete: false, sessions: [], tasks: [], devices: [] } },
        () => this.guard(context),
        context.signal,
        first,
      );
      this.guard(context);
      const decision = decisionSchema.parse(value);
      const effect =
        decision.action === 'reply' ? 'chat' : decision.intent === 'send' ? 'write' : 'read';
      let reply: CopilotReply;
      if (decision.action === 'reply') reply = { text: decision.text };
      else if (
        decision.intent === 'status' &&
        !decision.target &&
        !(
          input.sessionId &&
          /(?:当前|这个|这条|本|该)\s*(?:会话|房间)|(?:this|current) (?:session|room)/i.test(
            input.text,
          )
        )
      ) {
        const scope = overviewScope(input.text);
        if (!scope.devices && !scope.sessions && !scope.tasks) {
          reply = { text: '你想让我检测什么？' };
        } else {
          const facts = await this.facts(context, { intent: 'status', includeTasks: scope.tasks });
          const parts: string[] = [];
          if (scope.devices)
            parts.push(
              ...facts.devices.map((d) =>
                d.state === 'connected' ? '当前主机已连接' : statusName(d.state),
              ),
            );
          if (scope.sessions) parts.push(summarizeStates('会话', facts.sessions));
          if (scope.tasks) parts.push(summarizeStates('任务', facts.tasks));
          reply = {
            text:
              (parts.join('；') || '暂无设备记录') +
              '。' +
              (!facts.complete && (scope.sessions || scope.tasks) ? '目录仍在同步。' : ''),
          };
        }
      } else {
        const normalize =
            decision.intent === 'send' ? (s: string) => s.trim().toLocaleLowerCase() : readName,
          query = decision.target ? normalize(decision.target) : '';
        const previousUser = input.history.findLast((m) => m.role === 'user')?.text ?? '';
        const readFollowUp =
          decision.intent === 'status' &&
          query &&
          /刚才|它|那个|这个|检测|检查|再查|再看|进度呢|that|again/i.test(input.text) &&
          normalize(previousUser).includes(query);
        if (query && !normalize(input.text).includes(query) && !readFollowUp)
          throw fail('目标不来自本轮明确要求；尚未投递。');
        let facts = await this.facts(context, { intent: decision.intent });
        if (input.sessionId && !facts.sessions.some((s) => s.id === input.sessionId))
          throw fail('当前目标会话不存在或无权访问。', 404);
        const exact = facts.sessions.filter(
          (s) =>
            query &&
            (normalize(s.title) === query || normalize(s.room ?? '') === query || s.id === query),
        );
        let matches = query
          ? exact.length
            ? exact
            : facts.sessions.filter(
                (s) =>
                  query.length >= 2 &&
                  (normalize(s.title).includes(query) || normalize(s.room ?? '').includes(query)),
              )
          : input.sessionId
            ? facts.sessions.filter((s) => s.id === input.sessionId)
            : facts.sessions;
        if (
          matches.length === 1 &&
          (query || input.sessionId) &&
          (decision.intent === 'status' || decision.intent === 'send')
        ) {
          const original = matches[0];
          const selected = await this.facts(context, {
            intent: decision.intent,
            sessionId: original.id,
            details: true,
          });
          const target = selected.sessions.find((s) => s.id === original.id);
          if (!target || target.binding !== original.binding)
            throw fail('目标会话的原执行绑定已变化，请重新查询。');
          facts = selected;
          matches = [target];
        } else if (decision.intent === 'status' && query && matches.length === 0) {
          facts = await this.facts(context, { intent: 'status', includeTasks: true });
        }
        const links = matches
          .slice(0, 8)
          .map((s) => ({ label: s.title.slice(0, 200) || '打开会话', sessionId: s.id }));
        if (decision.intent === 'send') {
          const target = matches.length === 1 ? matches[0] : undefined;
          if (!target) throw fail('请明确指定唯一目标会话；尚未投递。');
          if (!explicitDispatch(input, target, facts.sessions))
            throw fail('请明确指定要发送消息的会话与要求；尚未投递。');
          if (!target.canSend || target.pending > 0)
            throw fail('目标会话不可发送或正在等待主人处理审批；尚未投递。');
          this.guard(context);
          this.db
            .prepare("UPDATE copilot_receipts SET effect='write' WHERE scope=? AND requestId=?")
            .run(scope, input.requestId);
          delivering = true;
          const result = await this.options.deliver(
            target.id,
            input.text,
            input.requestId,
            context,
            target.binding,
          );
          this.guard(context);
          const text = {
            accepted: '已接受消息，未确认执行完成。',
            running: '消息已送达，目标会话正在执行，尚未完成。',
            completed: '目标会话已确认完成。',
            failed: '目标会话报告执行失败。',
            unknown: '尚未收到目标会话的投递结果。',
          }[result.status];
          if (!text) throw fail('原接口没有返回可核验的投递回执。');
          reply = { text, links };
        } else {
          const lines = matches
            .slice(0, 8)
            .map(
              (s) =>
                `${s.room ? s.room.slice(0, 200) + ' / ' : ''}${s.title.slice(0, 200)}：${statusName(s.state)}${s.pending > 0 ? '，等待主人处理审批或问题' : ''}${decision.intent === 'status' && s.preview ? '。' + statusPreview(s.preview) : ''}`,
            );
          if (decision.intent === 'status') {
            const tasks = facts.tasks.filter((t) =>
              matches.length === 1
                ? t.sessionId === matches[0].id
                : query && normalize(t.title).includes(query),
            );
            lines.push(
              ...tasks.slice(0, 4).map((t) => t.title.slice(0, 200) + '：' + statusName(t.state)),
            );
          }
          const target = matches.length === 1 ? matches[0] : undefined,
            open =
              decision.intent === 'open' &&
              target &&
              explicitOpen(
                readName(input.text),
                {
                  ...target,
                  title: readName(target.title),
                  room: target.room ? readName(target.room) : undefined,
                },
                facts.sessions.map((s) => ({
                  ...s,
                  title: readName(s.title),
                  room: s.room ? readName(s.room) : undefined,
                })),
              )
                ? target.id
                : undefined;
          reply = {
            text: lines.length
              ? lines.join('\n') +
                (facts.complete ? '' : '\n目录或状态尚未完整同步，以上仅为已核对资料。')
              : '当前授权电脑没有找到匹配记录，请补充会话或房间名称。',
            ...(links.length ? { links } : {}),
            ...(open ? { openSessionId: open } : {}),
          };
        }
      }
      reply = copilotReplySchema.parse(reply);
      if (Buffer.byteLength(JSON.stringify(reply)) > 96 * 1024)
        throw fail('本次回答超过显示容量。');
      this.guard(context);
      this.db
        .prepare(
          "UPDATE copilot_receipts SET state='complete',result=?,effect=?,at=? WHERE scope=? AND requestId=?",
        )
        .run(
          JSON.stringify(reply),
          effect,
          (this.options.now ?? Date.now)(),
          scope,
          input.requestId,
        );
      return reply;
    } catch (error) {
      this.db
        .prepare(
          "UPDATE copilot_receipts SET state=?,error=?,at=?,effect=CASE WHEN effect='unknown' THEN 'read' ELSE effect END WHERE scope=? AND requestId=?",
        )
        .run(
          delivering ? 'unknown' : 'failed',
          redactError(error).slice(0, 1000),
          (this.options.now ?? Date.now)(),
          scope,
          input.requestId,
        );
      if (!delivering && error instanceof Error)
        throw Object.assign(error, { code: 'COPILOT_NOT_DISPATCHED' });
      throw error;
    } finally {
      first('');
      this.firstSentences.delete(speechKey);
    }
  }

  close() {
    return (this.closing ??= (async () => {
      this.closed = true;
      await Promise.allSettled([...this.active]);
      this.db.close();
    })());
  }
}
