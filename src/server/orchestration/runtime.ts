import { randomUUID } from 'node:crypto';
import type {SessionGuidanceInput} from '../../shared/agent-session.js';
import { z } from 'zod';
import { OrchestrationStore, clarificationBindingsFor, awaitingUserInput, pendingUserInputs, unresolvedClarifications,
  pendingPeerConsultations, unreviewedPeerReplies } from './store.js';
import { MAIN_SCHEMA, WORKER_SCHEMA, CLARIFYING_WORKER_SCHEMA, CONSULTATION_SCHEMA, mainInput, workerInput, consultationInput } from './prompts.js';
import type { AgentAdapter, CommandRecord, CommandUsageRead, DependencyBinding, Lease, RunSnapshot, ScheduleInput, TurnResult, ReconciledTurn } from './types.js';

export type AdapterFactory = ((command: CommandRecord, lease: Lease, snapshot: RunSnapshot) => AgentAdapter) & {
  /** Verify and clean only provably owned orphan processes before taking a lease. */
  prepareRecovery?: () => Promise<void>;
};
export interface RuntimeProgress {
  type: string;
  commandId?: string;
  role?: string;
  status?: string;
  at: number;
}
export interface RuntimeOptions {
  beforeSubmission?:(command:CommandRecord,snapshot:RunSnapshot,input:string,fileContextLength:number)=>void;
  submissionInput?:(command:CommandRecord,snapshot:RunSnapshot)=>string;
  afterMeasurement?:()=>void;
  owner?: string;
  leaseMs?: number;
  /** A bounded batch can stop at a durable boundary; later drain resumes it. */
  maxCommands?: number;
  /** Stop after whole main/worker batches; never split an active worker batch. */
  maxBatches?: number;
  /** Query durable operator intent only at scheduling boundaries. */
  shouldPause?: () => boolean;
  /** Reconcile all existing commands without scheduling new model work. */
  reconcileOnly?: boolean;
  onProgress?: (event: RuntimeProgress) => void;
}
const workerResult = z.object({
  taskId: z.string().min(1), attempt: z.number().int().positive(),
  answer: z.string().trim().min(1).max(20000), evidence: z.string().trim().min(1).max(8000),
}).strict();
const clarifyingWorkerResult = z.discriminatedUnion('kind', [
  workerResult.extend({ kind: z.literal('result'), question: z.null() }).strict(),
  z.object({ kind: z.literal('question'), taskId: z.string().min(1), attempt: z.number().int().positive(),
    question: z.string().trim().min(1).max(4000).refine(value => !value.includes('\0')), answer: z.null(), evidence: z.null() }).strict(),
]);
const mainResult = z.object({
  status: z.enum(['waiting', 'completed']), summary: z.string().trim().min(1).max(8000),
}).strict();
const consultationResult = z.object({
  consultationId: z.string().min(1), decision: z.enum(['answer', 'unable']),
  text: z.string().trim().min(1).max(8000).refine(value => !value.includes('\0')),
  evidence: z.string().trim().min(1).max(8000).refine(value => !value.includes('\0')),
}).strict();
const active = (command: CommandRecord) => ['dispatching', 'acked', 'unknown'].includes(command.status);
const fault = (code: string) => Object.assign(new Error(code), { code });
export function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error
      && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)) return error.code;
  return 'ORCHESTRATION_ERROR';
}

/**
 * One fenced controller per run. Event consumption and new commands commit
 * together. No timer polls a model: each wakeup has durable state/event evidence.
 */
export class OrchestrationRuntime {
  private readonly activeAdapters = new Map<string, AgentAdapter>();
  private readonly liveTurns = new Set<string>();
  private readonly closingAdapters = new WeakMap<AgentAdapter, Promise<void>>();
  private readonly interruptedTurns = new WeakMap<AgentAdapter, Set<string>>();
  private stopped = false;
  private draining = false;
  private currentRunId?: string;
  private cancellationRequested = false;
  private cancelling?: Promise<void>;
  private cancellationFence?: () => void;

  constructor(
    private readonly store: OrchestrationStore,
    private readonly adapters: AdapterFactory,
    private readonly options: RuntimeOptions = {},
  ) {}

  async stop(): Promise<void> {
    this.stopped = true;
    await this.closeAll();
  }

  canGuide(commandId:string):boolean {
    if(!this.currentRunId||this.stopped||this.cancellationRequested||!this.liveTurns.has(commandId)||!this.activeAdapters.get(commandId)?.steer)return false;
    const s=this.store.snapshot(this.currentRunId),c=s.commands.find(c=>c.id===commandId);
    return s.run.status==='running'&&c?.status==='acked'&&!!c.threadId&&!!c.turnId;
  }
  async guide(runId:string,input:SessionGuidanceInput){
    const prior=this.store.priorSessionGuidance(runId,input);if(prior)return prior;
    if(runId!==this.currentRunId||!this.canGuide(input.commandId)||!this.cancellationFence)throw fault('GUIDANCE_TURN_UNAVAILABLE');
    this.cancellationFence();
    const command=this.store.snapshot(runId).commands.find(c=>c.id===input.commandId)!,adapter=this.activeAdapters.get(command.id)!;
    this.store.beginSessionGuidance(runId,input);
    try{
      await adapter.steer!(command.threadId!,command.turnId!,input.text,input.requestId);
      return this.store.finishSessionGuidance(runId,input.requestId,'delivered');
    }catch(error){
      // Dispatch may have succeeded even when its ACK was lost. Never replay automatically.
      return this.store.finishSessionGuidance(runId,input.requestId,'unknown',safeErrorCode(error));
    }
  }

  /** The durable operator decision must precede all remote cancellation work. */
  async requestCancellation(runId = this.currentRunId): Promise<void> {
    if (!runId || this.currentRunId && this.currentRunId !== runId) throw fault('CANCELLATION_RUN_MISMATCH');
    if (this.store.snapshot(runId).run.status !== 'cancelled') throw fault('CANCELLATION_NOT_COMMITTED');
    // Bind before drain starts too: service.resume() and cancel() can happen in
    // the same tick, before the asynchronous controller has taken its lease.
    this.currentRunId = runId;
    this.cancellationRequested = true;
    return this.cancelling ??= (async () => {
      const results = await Promise.allSettled([...this.activeAdapters].map(async ([id, adapter]) => {
        try { await this.interruptCancelled(runId, id, adapter); }
        finally { await this.closeOne(id, adapter); }
      }));
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failed) throw failed.reason;
    })();
  }

  private assertDispatchAllowed(runId: string): void {
    if (this.cancellationRequested || this.store.snapshot(runId).run.status === 'cancelled') throw fault('RUN_CANCELLED');
  }

  private async interruptCancelled(runId: string, commandId: string, adapter: AgentAdapter): Promise<void> {
    const snapshot = this.store.snapshot(runId);
    if (snapshot.run.status !== 'cancelled') return;
    const command = snapshot.commands.find(value => value.id === commandId);
    if (!command || !active(command) || !command.threadId || !command.turnId) return;
    const key = JSON.stringify([command.threadId, command.turnId]);
    const seen = this.interruptedTurns.get(adapter) ?? new Set<string>();
    if (seen.has(key)) return;
    seen.add(key); this.interruptedTurns.set(adapter, seen);
    try {
      // A lost lease never grants this controller a new remote operation.
      if (!this.cancellationFence) throw fault('LEASE_LOST');
      this.cancellationFence();
      await adapter.interrupt(command.threadId, command.turnId);
      this.emit({ type: 'command.interrupt_requested', commandId, role: command.role });
    } catch (error) {
      this.emit({ type: 'command.interrupt_failed', commandId, role: command.role, status: safeErrorCode(error) });
    }
    // Neither an interrupt ACK nor closing the owned process is a terminal.
  }

  /** Usage is independent evidence: it never changes delivery or business state. */
  private async closeAndMeasure(runId: string, commandId: string, adapter: AgentAdapter): Promise<void> {
    try { await this.closeOne(commandId, adapter); }
    finally { await this.measureCommand(runId, commandId, adapter); }
  }

  private async measureCommand(runId: string, commandId: string, adapter: AgentAdapter): Promise<void> {
    // Closing our native child first allows its final local records to flush.
    // readUsage is an offline operation and must not restart a provider turn.
    try {
      const command = this.store.snapshot(runId).commands.find(value => value.id === commandId);
      if (!command?.threadId || !command.turnId || command.submissionState === 'not_started') return;
      const unavailable = (reasonCode: string) => ({
        threadId: command.threadId!, turnId: command.turnId!, source: adapter.usageSource ?? 'codex-rollout-response-v1',
        sourceVersion: null, status: 'unavailable' as const, reasonCode, responses: [],
      });
      try {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          // Optional telemetry has an end-to-end deadline, including provider
          // binary checks and filesystem waits. Late completion cannot persist.
          const usage = adapter.readUsage ? await Promise.race([
            adapter.readUsage(command.threadId, command.turnId),
            new Promise<CommandUsageRead>((_resolve, reject) => { timer = setTimeout(() => reject(fault('USAGE_READ_TIMEOUT')), 5000); }),
          ]) : unavailable('USAGE_UNSUPPORTED');
          this.store.recordCommandUsage(commandId, usage);
        } finally { if (timer) clearTimeout(timer); }
      } catch (error) {
        // A malformed or conflicting observation cannot replace earlier counts.
        const code = safeErrorCode(error);
        this.store.recordCommandUsage(commandId, unavailable(code.startsWith('USAGE_') ? code : 'USAGE_READ_FAILED'));
      }
      this.emit({ type: 'command.usage_recorded', commandId, role: command.role });
    } catch {
      // Even storage failure here must not turn a completed command into unknown.
      this.emit({ type: 'command.usage_unavailable', commandId, status: 'USAGE_PERSIST_FAILED' });
    } finally { this.options.afterMeasurement?.(); }
  }

  async drain(runId: string): Promise<RunSnapshot> {
    if (this.stopped) throw fault('RUNTIME_STOPPED');
    if (this.draining) throw fault('DRAIN_ALREADY_ACTIVE');
    if (this.currentRunId && this.currentRunId !== runId) throw fault('RUNTIME_RUN_MISMATCH');
    this.currentRunId = runId;
    this.draining = true;
    try { return await this.drainOwned(runId); }
    finally { this.draining = false; }
  }

  private async drainOwned(runId: string): Promise<RunSnapshot> {
    const leaseMs = this.options.leaseMs ?? 30000;
    if (!Number.isInteger(leaseMs) || leaseMs < 1000 || leaseMs > 300000) throw fault('INVALID_LEASE');
    const maxCommands = this.options.maxCommands ?? 64;
    const maxBatches = this.options.maxBatches ?? 64;
    if (!Number.isInteger(maxBatches) || maxBatches < 1 || maxBatches > 64) throw fault('INVALID_BATCH_LIMIT');
    if (!Number.isInteger(maxCommands) || maxCommands < 1 || maxCommands > 64) throw fault('INVALID_BATCH_LIMIT');
    if (!this.options.reconcileOnly && this.store.snapshot(runId).run.status === 'cancelled') return this.store.snapshot(runId);
    await this.adapters.prepareRecovery?.();
    if (this.stopped) throw fault('RUNTIME_STOPPED');
    if (!this.options.reconcileOnly && this.store.snapshot(runId).run.status === 'cancelled') return this.store.snapshot(runId);
    let lease = this.store.acquireLease(runId, this.options.owner ?? randomUUID(), leaseMs);
    let leaseLost = false;
    const renew = () => {
      if (leaseLost) throw fault('LEASE_LOST');
      if (this.stopped) throw fault('RUNTIME_STOPPED');
      lease = this.store.renewLease(lease, leaseMs);
    };
    this.cancellationFence = renew;
    const heartbeat = setInterval(() => {
      try { renew(); }
      catch {
        leaseLost = true;
        void this.closeAll().catch(() => {});
      }
    }, Math.max(250, Math.floor(leaseMs / 3)));
    heartbeat.unref();
    const reconcile = async (command: CommandRecord) => {
      let adapter: AgentAdapter | undefined;
      try {
        renew();
        if (command.submissionState === 'not_started') {
          this.store.recoverNotSubmitted(lease, command.id);
          this.emit({ type: 'command.not_submitted', commandId: command.id, role: command.role });
          return;
        }
        if (!command.threadId) {
          this.store.markUnknown(lease, command.id, 'THREAD_BINDING_UNKNOWN');
          return;
        }
        adapter = this.adapters(command, lease, this.store.snapshot(runId));
        this.activeAdapters.set(command.id, adapter);
        await adapter.start();
        renew();
        let found:ReconciledTurn;
        try{
          await adapter.resumeThread(command.threadId);
          found=await adapter.reconcile(command.threadId,command.clientMessageId,command.turnId);
        }catch(error){
          if(safeErrorCode(error)!=='CODEX_THREAD_WRITER_BUSY'||!adapter.readFailedTurn||!command.turnId)throw error;
          const terminal=await adapter.readFailedTurn(command.threadId,command.turnId);
          if(!terminal||terminal.status==='completed')throw error;
          found={kind:'terminal',result:terminal};
        }
        renew();
        if (found.kind !== 'terminal') {
          if (found.kind === 'running') {
            if (command.turnId !== null && found.turnId !== command.turnId) throw fault('RESULT_BINDING_MISMATCH');
            if (!command.turnId) this.store.ackCommand(lease, command.id, found.turnId);
          }
          this.store.markUnknown(lease, command.id, `RECONCILIATION_${found.kind.toUpperCase()}`);
          return;
        }
        if (found.result.threadId !== command.threadId
            || command.turnId !== null && found.result.turnId !== command.turnId) throw fault('RESULT_BINDING_MISMATCH');
        if (!command.turnId) this.store.ackCommand(lease, command.id, found.result.turnId);
        this.finish(lease, command, found.result);
        this.emit({ type: 'command.reconciled', commandId: command.id, role: command.role, status: found.result.status });
      } catch (error) {
        if (!leaseLost && !this.stopped) this.store.markUnknown(lease, command.id, safeErrorCode(error));
      } finally {
        if (adapter) await this.closeAndMeasure(runId, command.id, adapter);
      }
    };
    const execute = async (command: CommandRecord) => {
      let adapter: AgentAdapter | undefined;
      let submissionStarted = false;
      try {
        renew();
        this.assertDispatchAllowed(runId);
        this.emit({ type: 'command.started', commandId: command.id, role: command.role });
        this.assertDispatchAllowed(runId);
        const snapshot = this.store.snapshot(runId);
        adapter = this.adapters(command, lease, snapshot);
        this.activeAdapters.set(command.id, adapter);
        adapter.observeSession?.(activity=>{try{this.store.recordSessionActivity(runId,command.id,activity);}catch{/* Observation failure cannot alter execution. */}});
        this.assertDispatchAllowed(runId);
        await adapter.start();
        renew();
        this.assertDispatchAllowed(runId);
        let threadId = command.threadId ?? (command.role === 'main' ? snapshot.run.mainThreadId : null);
        if (threadId) {
          try { await adapter.resumeThread(threadId); }
          catch (error) {
            if (safeErrorCode(error)!=='CODEX_THREAD_WRITER_BUSY') throw error;
            renew();
            this.assertDispatchAllowed(runId);
            const replacement=this.store.prepareIntegrationRebind(lease,command.id,threadId);
            if (!replacement) throw error;
            command=replacement;
            threadId=await adapter.createThread();
          }
        } else threadId=await adapter.createThread();
        renew();
        this.assertDispatchAllowed(runId);
        command=this.store.bindThread(lease, command.id, threadId);
        this.assertDispatchAllowed(runId);
        await adapter.prepareSubmission?.();
        renew();this.assertDispatchAllowed(runId);
        const submissionSnapshot=this.options.beforeSubmission||this.options.submissionInput?this.store.snapshot(runId):snapshot;
        const fileContext=this.store.taskFileSubmissionContext(submissionSnapshot.run,command);
        const input=(this.options.submissionInput?.(command,submissionSnapshot)??command.input)+fileContext;
        this.options.beforeSubmission?.(command,submissionSnapshot,input,fileContext.length);
        this.store.beginSubmission(lease, command.id);
        submissionStarted = true;
        this.assertDispatchAllowed(runId);
        const result = await adapter.runTurn({
          commandId: command.id, clientMessageId: command.clientMessageId,
          threadId, input,
          outputSchema: command.role === 'main' ? MAIN_SCHEMA : command.kind === 'consultation' ? CONSULTATION_SCHEMA
            : command.workerProtocol === 'clarification-v1' ? CLARIFYING_WORKER_SCHEMA : WORKER_SCHEMA,
        }, async turnId => {
          renew();
          this.store.ackCommand(lease, command.id, turnId);
          this.liveTurns.add(command.id);
          // A previously unknown ACK can arrive after cancellation captured its
          // adapter list. Persist it first, then interrupt this exact new binding.
          await this.interruptCancelled(runId, command.id, adapter!);
        });
        renew();
        this.finish(lease, command, result);
        this.emit({ type: 'command.finished', commandId: command.id, role: command.role, status: result.status });
      } catch (error) {
        if (leaseLost || this.stopped) return;
        const code = safeErrorCode(error);
        if (submissionStarted) this.store.markUnknown(lease, command.id, code);
        else this.store.failBeforeSubmission(lease, command.id, code);
        this.emit({ type: 'command.blocked', commandId: command.id, role: command.role, status: code });
      } finally {
        this.liveTurns.delete(command.id);
        if (adapter) await this.closeAndMeasure(runId, command.id, adapter);
      }
    };
    // allSettled is deliberate: an uncertain or failed sibling must never
    // prevent recording the other worker's terminal result or cleaning it up.
    const settle = async (work: Promise<void>[]) => {
      const outcomes = await Promise.allSettled(work);
      const failure = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      if (failure) throw failure.reason;
    };
    let launched = 0, batches = 0;
    try {
      await settle(this.store.snapshot(runId).commands.filter(active).map(reconcile));
      if(this.options.reconcileOnly){
        const measured=this.store.measurements(runId);
        for(const command of this.store.snapshot(runId).commands){
          if(!['completed','failed'].includes(command.status)||!command.threadId||!command.turnId||command.submissionState==='not_started')continue;
          const usage=measured.commands.find(c=>c.commandId===command.id);
          if(usage?.usageStatus==='observed'&&usage.reasonCode===null)continue;
          renew();
          const adapter=this.adapters(command,lease,this.store.snapshot(runId));
          if(!adapter.readUsage)continue;
          this.activeAdapters.set(command.id,adapter);
          try{await adapter.start();renew();await adapter.resumeThread(command.threadId);}
          catch{this.emit({type:'command.usage_unavailable',commandId:command.id,status:'USAGE_RECOVERY_FAILED'});}
          finally{await this.closeAndMeasure(runId,command.id,adapter);}
        }
      }
      while (!this.stopped && !leaseLost && !this.cancellationRequested && !this.options.reconcileOnly
          && launched < maxCommands && batches < maxBatches && !this.options.shouldPause?.()) {
        renew();
        let snapshot = this.store.snapshot(runId);
        if (snapshot.run.status !== 'running' || snapshot.commands.some(active)) break;
        // A completed unable reply in a P7 run is a durable external-input
        // boundary, not a model failure or an invitation to poll the main agent.
        let queued = snapshot.commands.filter(command => command.status === 'queued');
        // An explicit retry of a failed main turn must still settle its known
        // command before the input form can be enabled again.
        if (awaitingUserInput(snapshot) && !queued.some(command => command.role === 'main')) break;
        if (!queued.length) {
          const pending = snapshot.events.filter(event => !event.handled);
          try {
            const inputs = this.nextCommands(snapshot, maxCommands - launched);
            if (!inputs.length) {
              this.store.blockRun(lease, 'NO_PROGRESS');
              break;
            }
            this.store.schedule(lease, pending.map(event => event.sequence), inputs);
          } catch (error) {
            this.store.blockRun(lease, safeErrorCode(error));
            break;
          }
          snapshot = this.store.snapshot(runId);
          queued = snapshot.commands.filter(command => command.status === 'queued');
        }
        const main = queued.find(command => command.role === 'main');
        const consultation = queued.some(command => command.kind === 'consultation');
        const batch = main ? [main] : queued.filter(command => command.role === 'worker' && (command.kind === 'consultation') === consultation)
          .slice(0, Math.min(snapshot.run.limits.maxParallelWorkers, maxCommands - launched));
        if (!batch.length) throw fault('COMMAND_CLAIM_FAILED');
        const claimed: CommandRecord[] = [];
        try {
          for (const command of batch) {
            const current = this.store.claimCommand(lease, command.id);
            if (!current) throw fault('COMMAND_CLAIM_FAILED');
            claimed.push(current);
          }
        } catch (error) {
          // No remote operation has started for this batch yet.
          for (const command of claimed) {
            this.store.failBeforeSubmission(lease, command.id, safeErrorCode(error));
          }
          this.store.blockRun(lease, safeErrorCode(error));
          break;
        }
        launched += claimed.length;
        batches++;
        await settle(claimed.map(execute));
      }
      const final = this.store.snapshot(runId);
      if (!this.stopped && !leaseLost && final.run.status === 'completed' && !final.commands.some(active)) {
        this.store.schedule(lease, final.events.filter(event => !event.handled).map(event => event.sequence), []);
      }
      return this.store.snapshot(runId);
    } finally {
      clearInterval(heartbeat);
      try {
        await this.closeAll();
      } finally {
        try { this.store.releaseLease(lease); } catch { /* A newer epoch owns the run. */ }
        this.cancellationFence = undefined;
      }
    }
  }

  private finish(lease: Lease, command: CommandRecord, result: TurnResult): void {
    const snapshot = this.store.snapshot(lease.runId);
    const current = snapshot.commands.find(item => item.id === command.id);
    if (!current || result.threadId !== current.threadId || result.turnId !== current.turnId) throw fault('RESULT_BINDING_MISMATCH');
    if (snapshot.run.status === 'cancelled') {
      this.store.finishCommand(lease, command.id, { status: result.status, text: result.text });
      return;
    }
    let question: string | undefined;
    let peerReply: { decision: 'answer' | 'unable'; text: string; evidence: string } | undefined;
    if (result.status === 'completed') {
      try {
        if (command.kind === 'consultation') {
          const parsed = consultationResult.parse(JSON.parse(result.text ?? 'null'));
          if (command.role !== 'worker' || parsed.consultationId !== command.consultationId) throw fault('PEER_RESULT_BINDING_MISMATCH');
          peerReply = { decision: parsed.decision, text: parsed.text, evidence: parsed.evidence };
        } else if (command.role === 'worker') {
          const parsed = command.workerProtocol === 'clarification-v1'
            ? clarifyingWorkerResult.parse(JSON.parse(result.text ?? 'null')) : workerResult.parse(JSON.parse(result.text ?? 'null'));
          if (parsed.taskId !== command.taskId || parsed.attempt !== command.attempt) throw fault('WORKER_RESULT_VERSION_MISMATCH');
          if ('kind' in parsed && parsed.kind === 'question') question = parsed.question;
        } else {
          const parsed = mainResult.parse(JSON.parse(result.text ?? 'null'));
          const snapshot = this.store.snapshot(lease.runId);
          if (snapshot.run.leadPolicy) {
            if (!snapshot.run.strategy) throw fault('MAIN_STRATEGY_REQUIRED');
            if ((parsed.status === 'completed') !== (snapshot.run.status === 'completed')) throw fault('MAIN_COMPLETION_UNCOMMITTED');
          }
        }
      } catch (error) {
        const code = safeErrorCode(error);
        const validationError = ['MAIN_STRATEGY_REQUIRED', 'MAIN_COMPLETION_UNCOMMITTED'].includes(code) ? code : 'INVALID_AGENT_RESULT';
        this.store.finishCommand(lease, command.id, { status: result.status, text: result.text },
          { validationError });
        return;
      }
    }
    this.store.finishCommand(lease, command.id, { status: result.status, text: result.text }, peerReply ? { peerReply } : question === undefined ? {} : { question });
  }

  private nextCommands(snapshot: RunSnapshot, remaining: number): ScheduleInput[] {
    const main = (): ScheduleInput[] => [{
      dedupeKey: `main:${snapshot.run.mainTurns + 1}`, role: 'main', input: mainInput(snapshot),
    }];
    // Review submitted artifacts before claiming the next batch, so the main
    // can change unscheduled tasks in response to actual evidence.
    const unresolved = unresolvedClarifications(snapshot);
    const pendingQuestions = unresolved.filter(question => question.status === 'pending');
    if (unreviewedPeerReplies(snapshot).length || pendingUserInputs(snapshot).length) return main();
    const consultations = pendingPeerConsultations(snapshot);
    if (consultations.length) return consultations.slice(0, Math.min(snapshot.run.limits.maxParallelWorkers, remaining)).map(request => {
      const { targetTask: task, targetArtifact: artifact } = request.context;
      return { dedupeKey: `consultation:${request.id}:1`, role: 'worker', kind: 'consultation', consultationId: request.id,
        consultationAttempt: 1, taskId: task.id, expectedRevision: task.revision, workerRound: task.workerRound ?? 0,
        dependencyBindings: [{ taskId: artifact.taskId, taskRevision: artifact.taskRevision, attempt: artifact.attempt, resultId: artifact.id, sha256: artifact.sha256 }],
        clarificationBindings: artifact.clarificationBindings ?? [], input: consultationInput(request) };
    });
    if (pendingUserInputs(snapshot).length || pendingQuestions.length || snapshot.tasks.some(task => task.status === 'submitted')) return main();
    const ready = snapshot.tasks.filter(task => task.status === 'queued' && !unresolved.some(question => question.taskId === task.id) && task.dependsOnTaskIds.every(id =>
      snapshot.tasks.some(dependency => dependency.id === id && dependency.status === 'accepted')));
    if (ready.length) return ready.slice(0, Math.min(snapshot.run.limits.maxParallelWorkers, remaining)).map(task => {
      const dependencies = task.dependsOnTaskIds.map(id => {
        const dependency = snapshot.tasks.find(item => item.id === id)!;
        const artifact = snapshot.artifacts.find(item => item.id === dependency.resultId);
        if (!artifact) throw fault('DEPENDENCY_ARTIFACT_MISSING');
        return artifact;
      });
      const dependencyBindings: DependencyBinding[] = dependencies.map(artifact => ({
        taskId: artifact.taskId, taskRevision: artifact.taskRevision, attempt: artifact.attempt,
        resultId: artifact.id, sha256: artifact.sha256,
      }));
      return {
        dedupeKey: `worker:${task.id}:${task.attempt}${snapshot.run.interaction ? ':' + (task.workerRound ?? 0) : ''}`, role: 'worker', taskId: task.id,
        expectedRevision: task.revision, dependencyBindings, input: workerInput(task, dependencies, snapshot),
        ...(snapshot.run.interaction ? { workerRound: task.workerRound ?? 0, clarificationBindings: clarificationBindingsFor(snapshot, task) } : {}),
      };
    });
    if (snapshot.tasks.some(task => ['failed', 'running', 'queued'].includes(task.status))) return [];
    return snapshot.events.some(event => !event.handled) ? main() : [];
  }

  private async closeOne(commandId: string, adapter: AgentAdapter): Promise<void> {
    let closing = this.closingAdapters.get(adapter);
    if (!closing) {
      closing = Promise.resolve().then(() => adapter.close());
      this.closingAdapters.set(adapter, closing);
    }
    try {
      await closing;
      if (this.activeAdapters.get(commandId) === adapter) this.activeAdapters.delete(commandId);
    } catch (error) {
      // Concurrent cleanup shares one attempt; a later explicit cleanup may
      // retry a rejected attempt. Successful owned teardown stays idempotent.
      if (this.closingAdapters.get(adapter) === closing) this.closingAdapters.delete(adapter);
      throw error;
    }
  }

  private async closeAll(): Promise<void> {
    const results = await Promise.allSettled([...this.activeAdapters].map(([id, adapter]) => this.closeOne(id, adapter)));
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  private emit(event: Omit<RuntimeProgress, 'at'>): void {
    try { this.options.onProgress?.({ ...event, at: Date.now() }); } catch { /* Observers are not control state. */ }
  }
}
