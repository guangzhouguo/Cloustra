export type RunStatus = 'running' | 'completed' | 'blocked' | 'cancelled';
/** Host-created ownership, never accepted from a model or an HTTP request. */
export interface NativeRunOwner {kind:'text';id:string;createRequestId:string}
export type TaskStatus = 'queued' | 'running' | 'submitted' | 'accepted' | 'failed' | 'cancelled';
export type CommandStatus = 'queued' | 'dispatching' | 'acked' | 'unknown' | 'completed' | 'failed';
export type AgentRole = 'main' | 'worker';
export type SubmissionState = 'not_started' | 'may_have_started' | 'legacy_unknown';
export interface LeadPolicyRecord {
  id: 'multi-agent-lead';
  version: 1 | 2 | 3 | 4;
  sha256: string;
}
export interface RunStrategy {
  mode: 'direct' | 'delegated';
  reason: string;
  acceptance: string;
  ownWork: string;
  commandId: string;
  createdAt: number;
}
export interface PlanRunInput {
  requestId: string;
  mode: 'direct' | 'delegated';
  reason: string;
  acceptance: string;
  ownWork: string;
}

export interface RunLimits {
  maxTasks: number;
  maxAttempts: number;
  maxMainTurns: number;
  maxParallelWorkers: number;
}
export interface RunCancellationRecord {
  runId: string;
  requestId: string;
  requestedAt: number;
  reason: string;
}
/** Host-only immutable controls for opt-in paired experiments; never accepted from HTTP/tool payloads. */
export interface RunExecutionContract {
  version: 1 | 2;
  experimentId: string;
  trialId: string;
  requiredMode: 'direct' | 'delegated' | 'autonomous';
  model: string;
  effort: 'low';
  maxSubmissions: number;
}
export interface RunRecord {
  fileBundle?:string;
  id: string;
  objective: string;
  status: RunStatus;
  limits: RunLimits;
  mainThreadId: string | null;
  mainTurns: number;
  finalReport: string | null;
  ownContribution: string | null;
  blockedReason: string | null;
  blockedByCommandId?: string | null;
  leadPolicy?: LeadPolicyRecord;
  strategy?: RunStrategy;
  executionContract?: RunExecutionContract;
  gatewayContract?: import('./gateway-contract.js').GatewayContract;
  codeContract?: import('./code-contract.js').CodeContract;
  codeResult?: {contractHash:string;treeHash:string;testReceipt:string;ownFiles:string[];integrated:string[];output:Record<string,string>};
  interaction?: { version: 1; maxQuestionsPerTask: 2 };
  userInputPolicy?: { version: 1; maxSubmissionsPerQuestion: 2 };
  peerPolicy?: { version: 1; maxConsultationsPerRun: 2; maxConsultationsPerQuestion: 1; maxAttemptsPerConsultation: 2 };
  createdAt: number;
  updatedAt: number;
}
export interface TaskRecord {
  id: string;
  runId: string;
  taskKey: string;
  capability: 'analysis' | 'verification';
  instruction: string;
  acceptance: string;
  status: TaskStatus;
  attempt: number;
  feedback: string | null;
  resultId: string | null;
  revision: number;
  dependsOnTaskIds: string[];
  workerRound?: number;
}
export interface ClarificationBinding { questionId: string; sha256: string }
export interface PeerBinding { consultationId: string; replyId: string; reviewId: string; sha256: string }
export interface ClarificationRecord {
  id: string;
  runId: string;
  taskId: string;
  taskRevision: number;
  attempt: number;
  workerRound: number;
  sourceCommandId: string;
  question: string;
  status: 'pending' | 'answered' | 'unresolved';
  createdAt: number;
  reply: null | {
    commandId: string;
    decision: 'answer' | 'unable';
    text: string;
    evidenceBindings: DependencyBinding[];
    peerBindings?: PeerBinding[];
    createdAt: number;
  };
  sha256: string | null;
}
export interface AnswerQuestionInput {
  requestId: string;
  questionId: string;
  decision: 'answer' | 'unable';
  text: string;
  evidenceResultIds: string[];
}
export interface UserInputRecord {
  id: string;
  runId: string;
  questionId: string;
  taskId: string;
  taskRevision: number;
  attempt: number;
  workerRound: number;
  sequence: 1 | 2;
  text: string;
  sha256: string;
  createdAt: number;
}
export interface UserInputResolutionRecord {
  id: string;
  runId: string;
  questionId: string;
  inputId: string;
  commandId: string;
  decision: 'answer' | 'unable';
  text: string;
  evidenceBindings: DependencyBinding[];
  createdAt: number;
  sha256: string;
}
export interface EffectiveClarificationRecord extends ClarificationRecord {
  originalUnable?: ClarificationRecord['reply'];
  userInputs?: UserInputRecord[];
  userInputResolutions?: UserInputResolutionRecord[];
}
export interface ResolveQuestionInput {
  requestId: string;
  questionId: string;
  inputId: string;
  decision: 'answer' | 'unable';
  text: string;
  evidenceResultIds: string[];
}
export interface PeerConsultationRecord {
  id: string;
  runId: string;
  questionId: string;
  sourceTaskId: string;
  targetTaskId: string;
  targetResultId: string;
  requestedByCommandId: string;
  reason: string;
  context: { question: ClarificationRecord; sourceTask: TaskRecord; targetTask: TaskRecord; targetArtifact: ArtifactRecord; targetContext: string };
  sha256: string;
  createdAt: number;
}
export interface PeerReplyRecord {
  id: string;
  runId: string;
  consultationId: string;
  commandId: string;
  consultationAttempt: 1 | 2;
  decision: 'answer' | 'unable';
  text: string;
  evidence: string;
  terminalHash: string;
  sha256: string;
  createdAt: number;
}
export interface PeerReviewRecord {
  id: string;
  runId: string;
  consultationId: string;
  replyId: string;
  commandId: string;
  decision: 'adopt' | 'reject';
  text: string;
  sha256: string;
  createdAt: number;
}
export interface ConsultPeerInput { requestId: string; questionId: string; targetTaskId: string; targetResultId: string; reason: string }
export interface ReviewPeerInput { requestId: string; consultationId: string; replyId: string; decision: 'adopt' | 'reject'; text: string }
export interface DependencyBinding {
  taskId: string;
  taskRevision: number;
  attempt: number;
  resultId: string;
  sha256: string;
}
export interface ArtifactRecord {
  id: string;
  runId: string;
  taskId: string;
  attempt: number;
  commandId: string;
  content: string;
  sha256: string;
  createdAt: number;
  taskRevision: number;
  dependencyBindings: DependencyBinding[];
  workerRound?: number;
  clarificationBindings?: ClarificationBinding[];
}
export interface CommandRecord {
  id: string;
  runId: string;
  dedupeKey: string;
  role: AgentRole;
  taskId: string | null;
  attempt: number | null;
  input: string;
  status: CommandStatus;
  clientMessageId: string;
  threadId: string | null;
  turnId: string | null;
  output: string | null;
  errorCode: string | null;
  epoch: number | null;
  createdAt: number;
  taskRevision: number | null;
  dependencyBindings: DependencyBinding[];
  /** Absent historical records are read conservatively as legacy_unknown. */
  submissionState?: SubmissionState;
  previousMainThreadId?: string;
  retryOf?: string | null;
  supersededBy?: string | null;
  workerRound?: number;
  workerProtocol?: 'clarification-v1' | 'consultation-v1';
  clarificationBindings?: ClarificationBinding[];
  kind?: 'consultation';
  consultationId?: string;
  consultationAttempt?: 1 | 2;
}
export interface EventRecord {
  sequence: number;
  runId: string;
  key: string;
  type: string;
  payload: Record<string, unknown>;
  handled: boolean;
  createdAt: number;
}
export interface Lease {
  runId: string;
  owner: string;
  epoch: number;
  expiresAt: number;
}
export interface ToolScope {
  runId: string;
  commandId: string;
  owner: string;
  epoch: number;
}
export interface DelegateInput {
  requestId: string;
  taskKey: string;
  capability: 'analysis' | 'verification';
  instruction: string;
  acceptance: string;
  dependsOnTaskIds?: string[];
}
export interface UpdateTaskInput {
  requestId: string;
  taskId: string;
  expectedRevision: number;
  instruction: string;
  acceptance: string;
  dependsOnTaskIds: string[];
  reason: string;
}
export interface CancelTaskInput {
  requestId: string;
  taskId: string;
  expectedRevision: number;
  reason: string;
}
export interface ReviewInput {
  assessment?:import('../../shared/code-assessment.js').CodeAssessment;
  requestId: string;
  taskId: string;
  resultId: string;
  decision: 'accept' | 'reject';
  reason: string;
}
export interface CompleteInput {
  requestId: string;
  report: string;
  ownContribution: string;
  acceptedResultIds: string[];
}
export interface ScheduleInput {
  dedupeKey: string;
  role: AgentRole;
  taskId?: string;
  input: string;
  expectedRevision?: number;
  dependencyBindings?: DependencyBinding[];
  workerRound?: number;
  clarificationBindings?: ClarificationBinding[];
  kind?: 'consultation';
  consultationId?: string;
  consultationAttempt?: 1 | 2;
}
export interface RunSnapshot {
  run: RunRecord;
  cancellation?: RunCancellationRecord;
  tasks: TaskRecord[];
  artifacts: ArtifactRecord[];
  commands: CommandRecord[];
  events: EventRecord[];
  clarifications?: ClarificationRecord[];
  userInputs?: UserInputRecord[];
  userInputResolutions?: UserInputResolutionRecord[];
  peerConsultations?: PeerConsultationRecord[];
  peerReplies?: PeerReplyRecord[];
  peerReviews?: PeerReviewRecord[];
}

export interface TurnRequest {
  commandId: string;
  clientMessageId: string;
  threadId: string;
  input: string;
  outputSchema?: Record<string, unknown>;
}
export interface TurnResult {
  threadId: string;
  turnId: string;
  status: 'completed' | 'interrupted' | 'failed';
  text: string | null;
}
export type ReconciledTurn =
  | { kind: 'terminal'; result: TurnResult }
  | { kind: 'running'; turnId: string }
  | { kind: 'not_found' | 'ambiguous' };

/** Native response counts; cache/reasoning are subsets, never extra tokens. */
export interface TokenUsageCounts {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
}
export interface ResponseUsageRecord { responseId: string; usage: TokenUsageCounts }
export interface CommandUsageRead {
  threadId: string;
  turnId: string;
  source: 'codex-rollout-response-v1' | 'deepseek-chat-response-v1';
  sourceVersion: string | null;
  /** Observed is always potentially partial; it never means billed or complete. */
  status: 'observed' | 'unavailable';
  reasonCode: string | null;
  responses: ResponseUsageRecord[];
}
export interface CommandUsageObservation {
  sequence: number;
  recordedAt: number;
  source: CommandUsageRead['source'];
  sourceVersion: string | null;
  status: CommandUsageRead['status'];
  reasonCode: string | null;
  responseCount: number;
}
/** Internal ledger view only; public projections omit native identities. */
export interface StoredCommandUsage {
  commandId: string;
  threadId: string;
  turnId: string;
  responses: ResponseUsageRecord[];
  reads: CommandUsageObservation[];
}

export interface AgentAdapter {
  observeSession?(listener:(activity:import('../../shared/agent-session.js').AgentActivity)=>void):void;
  steer?(threadId:string,turnId:string,text:string,requestId:string):Promise<void>;
  start(): Promise<void>;
  prepareSubmission?(): Promise<void>;
  usageSource?: CommandUsageRead['source'];
  createThread(): Promise<string>;
  resumeThread(threadId: string): Promise<void>;
  runTurn(request: TurnRequest, onAccepted: (turnId: string) => void | Promise<void>): Promise<TurnResult>;
  reconcile(threadId: string, clientMessageId: string, turnId: string | null): Promise<ReconciledTurn>;
  /** Read a durably acknowledged unsuccessful turn while another native process holds its thread. */
  readFailedTurn?(threadId:string,turnId:string):Promise<TurnResult|null>;
  interrupt(threadId: string, turnId: string): Promise<void>;
  close(): Promise<void>;
  /** Offline read of the exact owned turn, available even after close(). */
  readUsage?(threadId: string, turnId: string): Promise<CommandUsageRead>;
}
