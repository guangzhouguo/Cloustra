import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { workerInput } from '../src/server/orchestration/prompts.js';
import { clarificationDigest } from '../src/server/orchestration/store.js';
import type { ArtifactRecord, ClarificationRecord, DependencyBinding, RunSnapshot, TaskRecord } from '../src/server/orchestration/types.js';

const INPUT_LIMIT = 262144;
function fixture(instructionLength = 8000, acceptanceLength = 2000) {
  const task: TaskRecord = {
    id: 'target', runId: 'run', taskKey: 'target', capability: 'analysis',
    instruction: 'i'.repeat(instructionLength), acceptance: 'a'.repeat(acceptanceLength),
    status: 'queued', attempt: 1, feedback: null, resultId: null, revision: 1,
    dependsOnTaskIds: ['a', 'b', 'c'], workerRound: 2,
  };
  const artifacts: ArtifactRecord[] = ['a', 'b', 'c'].map(id => {
    const content = JSON.stringify({ kind: 'result', taskId: id, attempt: 1,
      answer: id.repeat(20000), evidence: id.toUpperCase().repeat(8000), question: null });
    return { id: `artifact-${id}`, runId: 'run', taskId: id, attempt: 1, taskRevision: 1,
      dependencyBindings: [], commandId: `command-${id}`, content,
      sha256: createHash('sha256').update(content).digest('hex'), createdAt: 1,
      workerRound: 0, clarificationBindings: [] };
  });
  const bindings: DependencyBinding[] = artifacts.map(artifact => ({ taskId: artifact.taskId, taskRevision: 1,
    attempt: 1, resultId: artifact.id, sha256: artifact.sha256 }));
  const clarifications: ClarificationRecord[] = [0, 1].map(workerRound => ({
    id: `question-${workerRound}`, runId: 'run', taskId: task.id, taskRevision: 1,
    attempt: 1, workerRound, sourceCommandId: `question-command-${workerRound}`,
    question: 'q'.repeat(4000), status: 'answered', createdAt: workerRound + 1,
    reply: { commandId: `main-${workerRound}`, decision: 'answer', text: 'r'.repeat(8000),
      evidenceBindings: bindings, createdAt: workerRound + 2 }, sha256: null,
  }));
  clarifications.forEach(question => { question.sha256 = clarificationDigest(question); });
  const snapshot: RunSnapshot = {
    run: { id: 'run', objective: 'Use the accepted facts and the two precise clarifications.', status: 'running',
      limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 8, maxParallelWorkers: 2 },
      mainThreadId: 'main', mainTurns: 5, finalReport: null, ownContribution: null,
      blockedReason: null, createdAt: 1, updatedAt: 1, interaction: { version: 1, maxQuestionsPerTask: 2 } },
    tasks: [...artifacts.map(artifact => ({ ...task, id: artifact.taskId, taskKey: artifact.taskId,
      status: 'accepted' as const, dependsOnTaskIds: [], resultId: artifact.id, workerRound: 0 })), task],
    artifacts, clarifications, commands: [], events: [],
  };
  return { task, artifacts, bindings, clarifications, snapshot };
}
function data(prompt: string) {
  return JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1));
}

describe('P6 complete bounded worker context', () => {
  it.each([
    // MCP delegate/update are narrower than the Store's direct API limits.
    ['MCP', 8000, 2000], ['Store', 16000, 8000],
  ] as const)('deduplicates legal %s maximum evidence without truncating a field', (_source, instructionLength, acceptanceLength) => {
    const f = fixture(instructionLength, acceptanceLength);
    const expanded = { instruction: f.task.instruction, acceptance: f.task.acceptance,
      dependencies: f.artifacts.map(artifact => ({ ...f.bindings.find(binding => binding.resultId === artifact.id), content: artifact.content })),
      clarifications: f.clarifications.map(question => ({ ...question,
        evidence: f.artifacts.map(artifact => ({ ...f.bindings.find(binding => binding.resultId === artifact.id), content: artifact.content })) })),
    };
    // The former dependency + per-reply copies exceed the actual Store cap
    // even using the narrower MCP inputs and only four tasks in the whole run.
    expect(JSON.stringify(expanded).length).toBeGreaterThan(INPUT_LIMIT);
    const prompt = workerInput(f.task, f.artifacts, f.snapshot), input = data(prompt);
    expect(prompt.length).toBeLessThan(INPUT_LIMIT);
    expect(input.instruction).toBe(f.task.instruction); expect(input.acceptance).toBe(f.task.acceptance);
    expect(input.dependencies).toEqual(f.bindings); expect(input.clarifications).toEqual(f.clarifications);
    expect(Object.keys(input.acceptedArtifacts)).toEqual(f.artifacts.map(artifact => artifact.id));
    for (const artifact of f.artifacts) {
      expect(input.acceptedArtifacts[artifact.id]).toEqual(artifact);
      expect(prompt.split(JSON.stringify(artifact.content))).toHaveLength(2);
      expect(createHash('sha256').update(input.acceptedArtifacts[artifact.id].content).digest('hex')).toBe(artifact.sha256);
    }
    for (const binding of [...input.dependencies, ...input.clarifications.flatMap((question: ClarificationRecord) => question.reply!.evidenceBindings)]) {
      expect(input.acceptedArtifacts[binding.resultId]).toMatchObject({ id: binding.resultId, taskId: binding.taskId,
        taskRevision: binding.taskRevision, attempt: binding.attempt, sha256: binding.sha256 });
    }
  });

  it('retains reply-only evidence while excluding unrelated artifacts', () => {
    const f = fixture();
    f.task.dependsOnTaskIds = [];
    f.clarifications.forEach(question => {
      question.reply!.evidenceBindings = [f.bindings[1]];
      question.sha256 = clarificationDigest(question);
    });
    const input = data(workerInput(f.task, [], f.snapshot));
    expect(input.dependencies).toEqual([]);
    expect(input.acceptedArtifacts).toEqual({ [f.artifacts[1].id]: f.artifacts[1] });
    expect(input.clarifications).toEqual(f.clarifications);
  });

  it.each(['missing', 'mismatched'] as const)('fails closed for %s reply evidence instead of silently supplying null', kind => {
    const f = fixture();
    if (kind === 'missing') f.snapshot.artifacts = f.artifacts.slice(1);
    else f.clarifications[0].reply!.evidenceBindings[0] = { ...f.bindings[0], sha256: 'f'.repeat(64) };
    // Keep the reply itself authentic so this case reaches artifact-binding
    // validation, rather than failing earlier at the clarification digest.
    f.clarifications.forEach(question => { question.sha256 = clarificationDigest(question); });
    expect(() => workerInput(f.task, f.artifacts, f.snapshot)).toThrow(expect.objectContaining({ code: 'CLARIFICATION_EVIDENCE_MISMATCH' }));
  });
});
