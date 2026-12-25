import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OrchestrationService } from '../src/server/orchestration/service.js';
import { finalReportDigest, OrchestrationStore } from '../src/server/orchestration/store.js';
import type { CommandUsageRead } from '../src/server/orchestration/types.js';

it('serves persistent measurements offline without exposing native identities or invalidating an accepted report', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'p10-service-')), dataDir = join(directory, 'service');
  let service = new OrchestrationService({ dataDir });
  const store = new OrchestrationStore(join(dataDir, 'orchestration.sqlite'));
  try {
    expect(service.capabilities()).toMatchObject({ available: false, measurements: { version: 1 } });
    const run = service.create({ requestId: 'create-measurement', objective: 'Check the number 4.', parallelWorkers: 1 });
    expect(run.measurements).toMatchObject({ counts: { commands: 0, knownTurns: 0 }, usage: { tokens: null } });
    const lease = store.acquireLease(run.run.id, 'synthetic-controller', 30000);
    const command = store.schedule(lease, [], [{ role: 'main', dedupeKey: 'main', input: 'private frozen command prompt' }])[0];
    store.claimCommand(lease, command.id); store.bindThread(lease, command.id, 'private-native-thread');
    store.beginSubmission(lease, command.id); store.ackCommand(lease, command.id, 'private-native-turn');
    const scope = { runId: run.run.id, owner: lease.owner, epoch: lease.epoch, commandId: command.id };
    store.planRun(scope, { requestId: 'plan', mode: 'direct', reason: 'Single supplied calculation.', acceptance: 'Verify 2+2.', ownWork: 'Compute and reverse-check.' });
    store.complete(scope, { requestId: 'complete', report: '2+2=4.', ownContribution: '4-2=2.', acceptedResultIds: [] });
    store.finishCommand(lease, command.id, { status: 'completed', text: '{"status":"completed","summary":"Verified."}' });
    store.releaseLease(lease);
    const digest = finalReportDigest(store.snapshot(run.run.id))!;
    service.accept(run.run.id, { requestId: 'accept', expectedRevision: 0, reportDigest: digest, decision: 'accept', reason: 'Synthetic arithmetic accepted.' });
    const before = JSON.stringify(store.snapshot(run.run.id)), acceptance = service.detail(run.run.id).run.acceptance;
    const read: CommandUsageRead = { threadId: 'private-native-thread', turnId: 'private-native-turn', source: 'codex-rollout-response-v1', sourceVersion: '0.163.0-alpha.10.2', status: 'observed', reasonCode: null,
      responses: [{ responseId: 'private-response', usage: { inputTokens: 80, cachedInputTokens: 40, outputTokens: 20, reasoningOutputTokens: 10, totalTokens: 100 } }] };
    store.recordCommandUsage(command.id, read);
    const after = service.detail(run.run.id), encoded = JSON.stringify(after.measurements);
    expect(after.measurements?.usage.tokens?.totalTokens).toBe(100);
    expect(encoded).not.toMatch(/private-native|private-response|private frozen/);
    expect(after.reportDigest).toBe(digest); expect(after.run.acceptance).toEqual(acceptance);
    expect(JSON.stringify(store.snapshot(run.run.id))).toBe(before);
    await service.close(); service = new OrchestrationService({ dataDir });
    expect(service.detail(run.run.id).measurements).toEqual(after.measurements);
    expect(service.detail(run.run.id).run.acceptance).toEqual(acceptance);
    expect(service.capabilities().available).toBe(false);
    expect(JSON.stringify(store.snapshot(run.run.id))).toBe(before);
  } finally { await service.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});
