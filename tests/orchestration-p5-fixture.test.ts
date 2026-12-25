import { expect, it } from 'vitest';
import { P5_CASES, checkP5Claims, checkP5WorkerIntervals } from '../scripts/orchestration-p5-fixture.ts';
import { emptyP2Evidence } from '../scripts/orchestration-p2-fixture.ts';
const report = (value: unknown) => 'Calculation checked.\n```json\n' + JSON.stringify(value) + '\n```';
it('computes and validates all declared arithmetic fields, including explicit unknowns', () => {
  for (const scenario of P5_CASES) expect(checkP5Claims(scenario, report(scenario.claims))).toEqual(scenario.claims);
  expect(P5_CASES[1].claims).toEqual({ revenue: 400, cost: 270, profit: 130, marginPercent: 32.5 });
});
it('rejects correct numbers attached to wrong labels or the wrong margin denominator', () => {
  const parallel = P5_CASES[1];
  for (const wrong of [
    { revenue: 270, cost: 400, profit: 130, marginPercent: 32.5 },
    { ...parallel.claims, marginPercent: 130 / 270 * 100 },
    { ...parallel.claims, profit: '130' },
    { ...parallel.claims, extra: 'unscored' },
  ]) expect(() => checkP5Claims(parallel, report(wrong))).toThrow('P5_ARITHMETIC_CLAIMS_INCORRECT');
});
it('rejects fabricated values for missing inputs and ambiguous or unstructured evidence', () => {
  const missing = P5_CASES[3];
  expect(() => checkP5Claims(missing, report({ ...missing.claims, cost: 0, profit: 400, marginPercent: 100 }))).toThrow('P5_ARITHMETIC_CLAIMS_INCORRECT');
  for (const bad of ['42 and 17', report({ sum: 42, reverse: 17 }) + report({ sum: 42, reverse: 17 }), report(null), '```json\ninvalid\n```']) {
    expect(() => checkP5Claims(P5_CASES[0], bad)).toThrow('P5_CLAIMS_FORMAT');
  }
});

function lifecycle() {
  const snapshot = { run: { id: 'run' }, commands: ['a', 'b'].map(id => ({ id, role: 'worker' as const, threadId: 'thread-' + id, turnId: 'turn-' + id, status: 'completed' as const })) };
  const evidence = emptyP2Evidence('run');
  for (const [index, command] of snapshot.commands.entries()) {
    const binding = { commandId: command.id, threadId: command.threadId, turnId: command.turnId, role: 'worker' as const, invocationId: 'same-controller' };
    evidence.lifecycle.push({ ...binding, type: 'turn.started', status: 'inProgress', monotonicMs: index * 5, at: 100 });
    evidence.lifecycle.push({ ...binding, type: 'turn.completed', status: 'completed', monotonicMs: index * 5 + 10, at: 50 });
  }
  return { snapshot, evidence };
}
it('uses exact bound turns and monotonic overlap despite a wall-clock adjustment', () => {
  const f = lifecycle(); expect(checkP5WorkerIntervals(f.snapshot, f.evidence)).toEqual({ peakWorkerTurns: 2, workerOverlapMs: 5 });
  for (const row of f.evidence.lifecycle.filter(row => row.commandId === 'b')) row.invocationId = 'other-controller';
  expect(checkP5WorkerIntervals(f.snapshot, f.evidence)).toEqual({ peakWorkerTurns: 1, workerOverlapMs: 0 });
});
it('rejects telemetry from a different turn or incomplete diagnostics', () => {
  const f = lifecycle(); f.evidence.lifecycle[0].turnId = 'different-turn';
  expect(() => checkP5WorkerIntervals(f.snapshot, f.evidence)).toThrow('P5_INVALID_WORKER_TELEMETRY');
  const g = lifecycle(); g.evidence.truncated = true;
  expect(() => checkP5WorkerIntervals(g.snapshot, g.evidence)).toThrow('P5_INVALID_WORKER_TELEMETRY');
});
