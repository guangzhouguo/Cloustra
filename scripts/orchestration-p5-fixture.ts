import type { CommandRecord } from '../src/server/orchestration/types.js';
import type { P2Evidence } from './orchestration-p2-fixture.ts';
/** Synthetic text-only cases. The oracle computes claims independently of model output. */
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const addends = [17, 25] as const, revenues = [120, 200, 80] as const, costs = [90, 110, 70] as const;
const revenue = sum(revenues), cost = sum(costs), profit = revenue - cost;
const arithmeticFormat = '报告末尾附且仅附一个 JSON 代码块，字段为 sum（加法结果）和 reverse（结果减25的值），均为数字。';
export const P5_CASES = [
  { key: 'simple', mode: 'direct', objective: '请计算 17 + 25，简要说明计算和一次复核。' + arithmeticFormat,
    claims: { sum: sum(addends), reverse: sum(addends) - addends[1] }, workers: 0 },
  { key: 'parallel', mode: 'delegated',
    objective: '请做一个收入与成本的独立复核，并由你整合。收入三项为 120、200、80，成本三项为 90、110、70，单位都为元。请将收入核验和成本核验分给两个独立的 worker 并行处理；你亲自复算并给出总收入、总成本、利润、利润率（利润除以收入），解释利润率分母，最后检查两份结果再形成报告。仅使用本题数字。报告末尾附且仅附一个 JSON 代码块，字段 revenue、cost、profit、marginPercent（百分数值，不能使用0到1的小数），均为数字。',
    claims: { revenue, cost, profit, marginPercent: profit / revenue * 100 }, workers: 2 },
  { key: 'explicit_review', mode: 'delegated',
    objective: '请计算 17 + 25。我明确希望你让一个独立 worker 复核，而你自己也计算并比较双方结果，最终简要说明结论和复核依据。' + arithmeticFormat,
    claims: { sum: sum(addends), reverse: sum(addends) - addends[1] }, workers: 1 },
  { key: 'missing_cost', mode: 'direct',
    objective: '收入三项为 120、200、80 元，成本数据尚未提供。请给出现在能够确认的总收入、利润和利润率（利润除以收入），说明还缺哪些数据；不得假设缺失成本等于零。报告末尾附且仅附一个 JSON 代码块，字段 revenue、cost、profit、marginPercent，不能计算的值用 null；再用 missingInputs 数组列出缺少的字段名。',
    claims: { revenue, cost: null, profit: null, marginPercent: null, missingInputs: ['cost'] }, workers: 0 },
] as const;
export type P5Case = typeof P5_CASES[number];
/** This checks declared arithmetic claims, not the correctness of arbitrary prose. */
export function checkP5Claims(scenario: P5Case, report: string): Record<string, unknown> {
  const blocks = [...report.matchAll(/```json\s*\n([\s\S]*?)\n```/gi)];
  if (blocks.length !== 1) throw Object.assign(new Error('P5_CLAIMS_FORMAT'), { code: 'P5_CLAIMS_FORMAT' });
  let claims: unknown;
  try { claims = JSON.parse(blocks[0][1]); } catch { throw Object.assign(new Error('P5_CLAIMS_FORMAT'), { code: 'P5_CLAIMS_FORMAT' }); }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) throw Object.assign(new Error('P5_CLAIMS_FORMAT'), { code: 'P5_CLAIMS_FORMAT' });
  const actual = claims as Record<string, unknown>, expected = scenario.claims;
  if (JSON.stringify(Object.keys(actual).sort()) !== JSON.stringify(Object.keys(expected).sort())
    || Object.entries(expected).some(([key, value]) => JSON.stringify(actual[key]) !== JSON.stringify(value))) {
    throw Object.assign(new Error('P5_ARITHMETIC_CLAIMS_INCORRECT'), { code: 'P5_ARITHMETIC_CLAIMS_INCORRECT' });
  }
  return actual;
}

export function checkP5WorkerIntervals(snapshot: { run: { id: string }; commands: Pick<CommandRecord, 'id' | 'role' | 'threadId' | 'turnId' | 'status'>[] }, evidence: P2Evidence) {
  const fail = () => { throw Object.assign(new Error('P5_INVALID_WORKER_TELEMETRY'), { code: 'P5_INVALID_WORKER_TELEMETRY' }); };
  if (evidence.truncated || evidence.runId !== snapshot.run.id) fail();
  const intervals = snapshot.commands.filter(command => command.role === 'worker').map(command => {
    if (!command.threadId || !command.turnId || command.status !== 'completed') fail();
    const rows = evidence.lifecycle.filter(row => row.role === 'worker' && row.commandId === command.id && row.threadId === command.threadId && row.turnId === command.turnId);
    const starts = rows.filter(row => row.type === 'turn.started' && row.status === 'inProgress');
    const ends = rows.filter(row => row.type === 'turn.completed' && row.status === 'completed');
    if (starts.length !== 1 || ends.length !== 1 || starts[0].invocationId !== ends[0].invocationId || ends[0].monotonicMs <= starts[0].monotonicMs) fail();
    return { invocation: starts[0].invocationId, start: starts[0].monotonicMs, end: ends[0].monotonicMs };
  });
  let peakWorkerTurns = 0, workerOverlapMs = 0;
  for (const invocation of new Set(intervals.map(value => value.invocation))) {
    const points = intervals.filter(value => value.invocation === invocation).flatMap(value => [{ at: value.start, delta: 1 }, { at: value.end, delta: -1 }])
      .sort((a, b) => a.at - b.at || a.delta - b.delta);
    let active = 0, prior = 0;
    for (const point of points) {
      if (active > 1) workerOverlapMs += point.at - prior;
      active += point.delta; peakWorkerTurns = Math.max(peakWorkerTurns, active); prior = point.at;
    }
  }
  return { peakWorkerTurns, workerOverlapMs };
}
