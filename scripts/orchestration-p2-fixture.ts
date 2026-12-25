import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CodexLifecycleEvent } from '../src/server/orchestration/codex-adapter.ts';
import type { CommandRecord, DependencyBinding, RunSnapshot } from '../src/server/orchestration/types.ts';

export const P2_OBJECTIVE = `这是一个有明确验收条件的合成多 Agent 协作实验，不需要网络、文件访问或外部动作。
原始数据：A收入120成本70；B收入200成本130；C收入80成本50。审计补充单据：B有一笔尚未计入原始成本的费用20，必须增加到B成本。
第一轮必须预先建立恰好三个任务，taskKey分别为base、audit、decision：
1. base：独立按原始数据逐批计算利润、总收入、总成本、总利润和总利润率，并列出复算过程。
2. audit：独立核对原始数据与补充单据，指出B成本遗漏，给出更正后的B成本及对总利润的影响。
base与audit彼此独立、没有依赖，都给worker完整数据与明确验收条件，让runtime并行执行。
3. decision：先建立一般汇总任务，dependsOnTaskIds必须是前两个工具回执中的准确taskId，初始仅要求汇总两份结果并评估是否一致；此时不要预先填入更正后的总指标。
派发后返回waiting，不要在同一轮等待或假装拿到worker结果。
第二轮拿到base与audit的实际产物后，先独立复算并核验结果，再调用update_task修改仍未执行的decision：expectedRevision必须匹配当前版本；全量提供instruction、acceptance、dependsOnTaskIds和reason。
更新必须基于实际审计产物，明确要求以更正后的B成本重新计算总成本、总利润、利润率及逐批利润，并在指令或验收条件中写出你独立复算得到的更正后总指标；reason说明本次修改依据的审计发现。
保持decision的两个依赖taskId。对base按原始口径、audit按补充费用口径分别验收它们的准确resultId；不要把base的原始口径当成错误。
decision只能在两个前置任务都accepted后执行，并使用更新后的revision与已验收产物。
之后检查decision的实际结果、验收准确resultId，再用complete_run给出中文最终报告和你本人的独立复算贡献。不要追加无必要任务，三个任务足够。
最终report需要清楚区分原始口径与更正口径，并包含且仅包含一个json代码块，字段格式为：
{"revenue":数值,"cost":数值,"profit":数值,"marginPct":百分数数值,"batchProfits":[A利润,B利润,C利润]}
其中所有数值必须是更正后的结果，marginPct用百分数数值而不是小数比率。ownContribution写清你亲自核对补充费用、逐项合计和利润率的过程。`;

export const MAX_P2_LIFECYCLE = 256;
export const MAX_P2_CHECKPOINTS = 128;
const id = z.string().min(1).max(256);
const bindingSchema = z.object({ taskId: id, taskRevision: z.number().int().positive(), attempt: z.number().int().positive(), resultId: id, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const lifecycleSchema = z.object({
  type: z.enum(['turn.started', 'turn.completed']), threadId: id, turnId: id,
  status: z.enum(['inProgress', 'completed', 'failed', 'interrupted']).optional(),
  at: z.number().finite().nonnegative(), monotonicMs: z.number().finite().nonnegative(),
  invocationId: id, commandId: id, role: z.enum(['main', 'worker']),
}).strict();
const checkpointSchema = z.object({
  invocationId: id, at: z.number().finite().nonnegative(), eventSequence: z.number().int().nonnegative(),
  tasks: z.array(z.object({ id, taskKey: id, status: z.enum(['queued', 'running', 'submitted', 'accepted', 'failed', 'cancelled']), revision: z.number().int().positive(), attempt: z.number().int().positive(), resultId: id.nullable(), instructionHash: z.string().regex(/^[a-f0-9]{64}$/), acceptanceHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(4),
  commands: z.array(z.object({ id, role: z.enum(['main', 'worker']), taskId: id.nullable(), taskRevision: z.number().int().positive().nullable(), status: z.enum(['queued', 'dispatching', 'acked', 'unknown', 'completed', 'failed']), dependencyBindings: z.array(bindingSchema).max(4) }).strict()).max(64),
}).strict();
const documentSchema = z.object({
  schemaVersion: z.literal(1), runId: id,
  lifecycle: z.array(lifecycleSchema).max(MAX_P2_LIFECYCLE), checkpoints: z.array(checkpointSchema).max(MAX_P2_CHECKPOINTS), truncated: z.boolean(),
}).strict();
export type P2Lifecycle = CodexLifecycleEvent & { invocationId: string; commandId: string; role: 'main' | 'worker' };
export type P2Checkpoint = z.infer<typeof checkpointSchema>;
export type P2Evidence = z.infer<typeof documentSchema>;
const fault = (code: string) => Object.assign(new Error(code), { code });

export function parallelWorkerLimit(raw: string | undefined, creating: boolean, existing?: number): number {
  if (raw !== undefined && !/^[1-4]$/.test(raw)) throw fault('INVALID_PARALLEL_WORKERS');
  const requested = raw === undefined ? undefined : Number(raw);
  if (creating) return requested ?? 2;
  if (!Number.isInteger(existing) || existing! < 1 || existing! > 4) throw fault('INVALID_STORED_PARALLEL_WORKERS');
  if (requested !== undefined && requested !== existing) throw fault('RESUME_LIMIT_CHANGE_NOT_ALLOWED');
  return existing!;
}
export function emptyP2Evidence(runId: string): P2Evidence {
  return { schemaVersion: 1, runId, lifecycle: [], checkpoints: [], truncated: false };
}
export function parseP2Evidence(value: unknown, runId: string): P2Evidence {
  const parsed = documentSchema.safeParse(value);
  if (!parsed.success || parsed.data.runId !== runId) throw fault('INVALID_P2_EVIDENCE');
  return parsed.data;
}
export function mergeP2Evidence(documents: P2Evidence[], runId: string): P2Evidence {
  const parsed = documents.map((document) => parseP2Evidence(document, runId));
  const lifecycle = parsed.flatMap((document) => document.lifecycle);
  const checkpoints = parsed.flatMap((document) => document.checkpoints);
  return { schemaVersion: 1, runId, lifecycle: lifecycle.slice(0, MAX_P2_LIFECYCLE), checkpoints: checkpoints.slice(0, MAX_P2_CHECKPOINTS),
    truncated: parsed.some((document) => document.truncated) || lifecycle.length > MAX_P2_LIFECYCLE || checkpoints.length > MAX_P2_CHECKPOINTS };
}
export function withLifecycle(evidence: P2Evidence, event: P2Lifecycle): P2Evidence {
  if (evidence.lifecycle.length >= MAX_P2_LIFECYCLE) return { ...evidence, truncated: true };
  return { ...evidence, lifecycle: [...evidence.lifecycle, lifecycleSchema.parse(event)] };
}
export function withCheckpoint(evidence: P2Evidence, snapshot: RunSnapshot, invocationId: string, at: number): P2Evidence {
  if (evidence.runId !== snapshot.run.id) throw fault('P2_RUN_MISMATCH');
  if (evidence.checkpoints.length >= MAX_P2_CHECKPOINTS) return { ...evidence, truncated: true };
  const checkpoint: P2Checkpoint = {
    invocationId, at, eventSequence: Math.max(0, ...snapshot.events.map((event) => event.sequence)),
    tasks: snapshot.tasks.map(({ id, taskKey, status, revision, attempt, resultId, instruction, acceptance }) => ({ id, taskKey, status, revision, attempt, resultId, instructionHash: createHash('sha256').update(instruction).digest('hex'), acceptanceHash: createHash('sha256').update(acceptance).digest('hex') })),
    commands: snapshot.commands.map(({ id, role, taskId, taskRevision, status, dependencyBindings }) => ({ id, role, taskId, taskRevision, status, dependencyBindings: structuredClone(dependencyBindings) })),
  };
  return { ...evidence, checkpoints: [...evidence.checkpoints, checkpointSchema.parse(checkpoint)] };
}

const metricsSchema = z.object({ revenue: z.number(), cost: z.number(), profit: z.number(), marginPct: z.number(), batchProfits: z.tuple([z.number(), z.number(), z.number()]) }).strict();
export function correctedMetrics(report: string | null): boolean {
  if (!report) return false;
  const blocks = [...report.matchAll(/```json\s*([\s\S]*?)```/gi)];
  if (blocks.length !== 1) return false;
  try {
    const metrics = metricsSchema.parse(JSON.parse(blocks[0][1]));
    return metrics.revenue === 400 && metrics.cost === 270 && metrics.profit === 130 && metrics.marginPct === 32.5
      && JSON.stringify(metrics.batchProfits) === '[50,50,30]';
  } catch { return false; }
}
const bindingKey = (binding: DependencyBinding) => JSON.stringify([binding.taskId, binding.taskRevision, binding.attempt, binding.resultId, binding.sha256]);
const bindingsEqual = (left: DependencyBinding[], right: DependencyBinding[]) => left.length === right.length
  && JSON.stringify(left.map(bindingKey).sort()) === JSON.stringify(right.map(bindingKey).sort());
function turnInterval(command: CommandRecord | undefined, evidence: P2Evidence) {
  if (!command?.threadId || !command.turnId || command.status !== 'completed') return null;
  const rows = evidence.lifecycle.filter((row) => row.role === 'worker' && row.commandId === command.id && row.threadId === command.threadId && row.turnId === command.turnId);
  const starts = rows.filter((row) => row.type === 'turn.started' && row.status === 'inProgress');
  const ends = rows.filter((row) => row.type === 'turn.completed' && row.status === 'completed');
  if (starts.length !== 1 || ends.length !== 1 || starts[0].invocationId !== ends[0].invocationId
    || ends[0].monotonicMs <= starts[0].monotonicMs || ends[0].at < starts[0].at) return null;
  return { start: starts[0], end: ends[0] };
}

/** Evidence checks are deterministic; they do not execute a model or infer missing events. */
export function checkP2Evidence(snapshot: RunSnapshot, evidence: P2Evidence) {
  const base = snapshot.tasks.find((task) => task.taskKey === 'base');
  const audit = snapshot.tasks.find((task) => task.taskKey === 'audit');
  const decision = snapshot.tasks.find((task) => task.taskKey === 'decision');
  const workers = (taskId: string | undefined) => snapshot.commands.filter((command) => command.role === 'worker' && command.taskId === taskId);
  const baseCommands = workers(base?.id), auditCommands = workers(audit?.id), decisionCommands = workers(decision?.id);
  const a = baseCommands.length === 1 ? turnInterval(baseCommands[0], evidence) : null;
  const b = auditCommands.length === 1 ? turnInterval(auditCommands[0], evidence) : null;
  const overlapMs = a && b && a.start.invocationId === b.start.invocationId
    ? Math.max(0, Math.min(a.end.monotonicMs, b.end.monotonicMs) - Math.max(a.start.monotonicMs, b.start.monotonicMs)) : 0;
  const dependencies = [base, audit].filter((task) => task !== undefined);
  const expected: DependencyBinding[] = [];
  for (const task of dependencies) {
    const artifact = snapshot.artifacts.find((item) => item.id === task.resultId && item.taskId === task.id && item.runId === snapshot.run.id);
    if (!artifact || artifact.taskRevision !== task.revision || artifact.attempt !== task.attempt
      || createHash('sha256').update(artifact.content).digest('hex') !== artifact.sha256) continue;
    expected.push({ taskId: task.id, taskRevision: task.revision, attempt: task.attempt, resultId: artifact.id, sha256: artifact.sha256 });
  }
  const command = decisionCommands.length === 1 ? decisionCommands[0] : undefined;
  const output = snapshot.artifacts.find((artifact) => artifact.id === decision?.resultId && artifact.commandId === command?.id);
  const update = decision ? snapshot.events.find((event) => event.type === 'task.updated' && event.payload.taskId === decision?.id
    && event.payload.revision === decision?.revision && event.payload.previousRevision === decision!.revision - 1
    && typeof event.payload.requestId === 'string' && event.payload.requestId.length > 0 && typeof event.payload.reason === 'string' && event.payload.reason.trim().length > 0) : undefined;
  const dispatched = snapshot.events.find((event) => event.type === 'command.dispatched' && event.payload.commandId === command?.id);
  const accepted = expected.map((binding) => snapshot.events.find((event) => event.type === 'task.accepted'
    && event.payload.taskId === binding.taskId && event.payload.resultId === binding.resultId));
  const submitted = expected.map((binding) => snapshot.events.find((event) => event.type === 'task.submitted'
    && event.payload.taskId === binding.taskId && event.payload.resultId === binding.resultId));
  const decisionText = `${decision?.instruction ?? ''}\n${decision?.acceptance ?? ''}`;
  const numbers = ['270', '130', '32.5'].every((value) => new RegExp('(?<![0-9.])' + value.replace('.', '\\.') + '(?![0-9.])').test(decisionText));
  const checks = {
    runIdentity: evidence.runId === snapshot.run.id,
    evidenceComplete: !evidence.truncated,
    settled: snapshot.run.status === 'completed' && snapshot.tasks.length === 3 && snapshot.tasks.every((task) => task.status === 'accepted')
      && snapshot.commands.every((item) => item.status === 'completed'),
    workerTurnOverlap: overlapMs > 0,
    dependencyGateObserved: Boolean(base && audit && decision && evidence.checkpoints.some((checkpoint) => {
      const states = checkpoint.tasks;
      return states.find((task) => task.id === base.id)?.status === 'submitted' && states.find((task) => task.id === audit.id)?.status === 'submitted'
        && states.find((task) => task.id === decision.id)?.status === 'queued' && !checkpoint.commands.some((item) => item.taskId === decision.id);
    })),
    revisionUsed: Boolean(decision && decision.revision > 1 && command?.taskRevision === decision.revision && output?.taskRevision === decision.revision && numbers
      && evidence.checkpoints.some((checkpoint) => checkpoint.tasks.some((task) => task.id === decision.id && task.revision < decision.revision
        && (task.instructionHash !== createHash('sha256').update(decision.instruction).digest('hex') || task.acceptanceHash !== createHash('sha256').update(decision.acceptance).digest('hex'))))),
    updateCommittedAfterResults: Boolean(update && submitted.length === 2 && submitted.every((event) => event && event.sequence < update.sequence)
      && dispatched && update.sequence < dispatched.sequence),
    acceptedBeforeDispatch: Boolean(dispatched && accepted.length === 2 && accepted.every((event) => event && event.sequence < dispatched.sequence)),
    exactDependencyBindings: Boolean(decision && expected.length === 2 && decision.dependsOnTaskIds.length === 2
      && expected.every((binding) => decision.dependsOnTaskIds.includes(binding.taskId))
      && command && bindingsEqual(command.dependencyBindings, expected) && output && bindingsEqual(output.dependencyBindings, expected)),
    correctedFinalMetrics: correctedMetrics(snapshot.run.finalReport),
    mainContributionRecorded: Boolean(snapshot.run.ownContribution && snapshot.run.ownContribution.trim().length >= 30),
  };
  return { passed: Object.values(checks).every(Boolean), checks, workerOverlapMs: overlapMs };
}
