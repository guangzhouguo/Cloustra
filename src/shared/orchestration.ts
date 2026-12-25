/** Browser contract: no provider credentials, executable paths or controller scopes. */
export type OrchestrationPhase = 'idle' | 'running' | 'pausing' | 'paused' | 'waiting-input' | 'needs-recovery' | 'blocked' | 'completed' | 'cancelling' | 'cancelled';
export type OrchestrationRunStatus = 'running' | 'completed' | 'blocked' | 'cancelled';
export type OrchestrationTaskStatus = 'queued' | 'running' | 'submitted' | 'accepted' | 'failed' | 'cancelled';
export type OrchestrationCommandStatus = 'queued' | 'dispatching' | 'acked' | 'unknown' | 'completed' | 'failed';
export type OrchestrationExecutionMode = 'continuous' | 'step' | 'reconcile';
export interface OrchestrationLeadPolicy {
  id: 'multi-agent-lead';
  version: 1 | 2 | 3 | 4;
  sha256: string;
}
export interface OrchestrationStrategy {
  mode: 'direct' | 'delegated';
  reason: string;
  acceptance: string;
  ownWork: string;
  commandId: string;
  createdAt: number;
}
export interface OrchestrationCapabilities {
  supported: true;
  enabled: boolean;
  available: boolean;
  localOnly: boolean;
  pairedRemote?: true;
  smartTasks?:1;
  reason: string | null;
  limits: { maxTasks: number; maxParallelWorkers: number };
  recovery?: { retry: true };
  cancellation?: { supported: true; interrupt: true };
  measurements?: { version: 1 };
  coordination?: { strategy: true; skill: OrchestrationLeadPolicy };
  clarifications?: { supported: true; maxQuestionsPerTask: 2 };
  userInput?: { supported: true; maxSubmissionsPerQuestion: 2 };
  peer?: { supported: true; maxConsultationsPerRun: 2; maxConsultationsPerQuestion: 1; maxAttemptsPerConsultation: 2 };
}
export interface OrchestrationAcceptance {
  revision: number;
  decision: 'accept' | 'request_changes';
  reason: string;
  reportDigest: string;
  createdAt: number;
}
export interface OrchestrationControl {
  phase: OrchestrationPhase;
  active: boolean;
  pauseRequested: boolean;
  settled: boolean;
  canResume: boolean;
  canPause: boolean;
  canReconcile: boolean;
  canAccept: boolean;
  canCancel?: boolean;
  lastError: string | null;
}
export interface OrchestrationRunSummary {
  id: string;
  objective: string;
  status: OrchestrationRunStatus;
  createdAt: number;
  updatedAt: number;
  taskCount: number;
  acceptedTasks: number;
  maxParallelWorkers: number;
  control: OrchestrationControl;
  acceptance: OrchestrationAcceptance | null;
  cancellation?: { requestedAt: number; reason: string };
  gateway?: {version:1|2;mainProvider:'codex-owned';workerProvider:'deepseek-chat'|'deepseek-code';workerModel:string;workerCancellation:'transport-abort-only';workerRemoteHistory:false;workerUnknownRecovery:'local-receipt-only';workerTools:false|'host-code-proposal'};
  leadPolicy?: OrchestrationLeadPolicy;
  strategy?: OrchestrationStrategy;
  interaction?: { version: 1; maxQuestionsPerTask: 2 };
  userInputPolicy?: { version: 1; maxSubmissionsPerQuestion: 2 };
  peerPolicy?: { version: 1; maxConsultationsPerRun: 2; maxConsultationsPerQuestion: 1; maxAttemptsPerConsultation: 2 };
}
export interface OrchestrationDependency {
  taskId: string;
  taskRevision: number;
  attempt: number;
  resultId: string;
  sha256: string;
}
export interface OrchestrationTask {
  id: string;
  taskKey: string;
  capability: 'analysis' | 'verification';
  instruction: string;
  acceptance: string;
  status: OrchestrationTaskStatus;
  attempt: number;
  revision: number;
  feedback: string | null;
  resultId: string | null;
  dependsOnTaskIds: string[];
  workerRound?: number;
}
export interface OrchestrationArtifact {
  id: string;
  taskId: string;
  attempt: number;
  taskRevision: number;
  content: string;
  sha256: string;
  createdAt: number;
  dependencyBindings: OrchestrationDependency[];
  workerRound?: number;
  clarificationBindings?: {questionId:string;sha256:string}[];
}
export interface OrchestrationCommand {
  id: string;
  role: 'main' | 'worker';
  taskId: string | null;
  attempt: number | null;
  taskRevision: number | null;
  status: OrchestrationCommandStatus;
  errorCode: string | null;
  createdAt: number;
  recovery?: OrchestrationCommandRecovery;
  workerRound?: number;
  kind?: 'consultation';
  consultationId?: string;
  consultationAttempt?: 1 | 2;
}
export interface OrchestrationCommandRecovery {
  kind: 'none' | 'unknown' | 'not_submitted' | 'interrupted' | 'failed' | 'retry_queued' | 'resolved';
  retryable: boolean;
  canResumeIntegration?: true;
  reasonCode: string | null;
  remainingAttempts: number;
  retryOf: string | null;
  supersededBy: string | null;
}
export interface OrchestrationEvent {
  sequence: number;
  type: string;
  createdAt: number;
  taskId?: string;
  resultId?: string;
  decision?: string;
  reason?: string;
  revision?: number;
  previousRevision?: number;
}
export interface OrchestrationDetail {
  measurements?: OrchestrationMeasurements;
  run: OrchestrationRunSummary & {
    limits: { maxTasks: number; maxAttempts: number; maxMainTurns: number; maxParallelWorkers: number };
    mainTurns: number;
    finalReport: string | null;
    ownContribution: string | null;
    blockedReason: string | null;
  };
  tasks: OrchestrationTask[];
  commands: OrchestrationCommand[];
  artifacts: OrchestrationArtifact[];
  events: OrchestrationEvent[];
  reportDigest: string | null;
  clarifications?: OrchestrationClarification[];
  userInputs?: OrchestrationUserInput[];
  userInputResolutions?: OrchestrationUserInputResolution[];
  userInputControls?: Record<string,OrchestrationUserInputControl>;
  peerConsultations?: OrchestrationPeerConsultation[];
  peerReplies?: OrchestrationPeerReply[];
  peerReviews?: OrchestrationPeerReview[];
}
export interface OrchestrationTokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
}
export interface OrchestrationCommandMeasurement {
  providerId?: string;
  bindingKind?: 'native-turn'|'local-request';
  usageSource?: string|null;
  commandId: string;
  submittedAt: number | null;
  recordedFinishedAt: number | null;
  /** Local ledger span, including recovery waits; never remote compute time. */
  ledgerElapsedMs: number | null;
  usageStatus: 'observed' | 'unavailable' | 'not_started' | 'pending';
  reasonCode: string | null;
  tokens: OrchestrationTokenUsage | null;
  responseCount: number;
  sourceVersion: string | null;
  lastReadAt: number | null;
}
export interface OrchestrationMeasurements {
  version: 1;
  counts: {
    commands: number;
    main: number;
    /** Ordinary task workers only; consultation is counted separately. */
    worker: number;
    consultation: number;
    retries: number;
    knownTurns: number;
    localRequestBindings?: number;
    uncertainSubmissions: number;
    neverSubmitted: number;
  };
  usage: {
    tokens: OrchestrationTokenUsage | null;
    responseCount: number;
    coverage: { observed: number; unavailable: number; pending: number; notStarted: number };
  };
  commands: OrchestrationCommandMeasurement[];
}
export interface OrchestrationPeerConsultation {
  id: string; questionId: string; sourceTaskId: string; targetTaskId: string; targetResultId: string;
  requestedByCommandId: string; reason: string; sha256: string; createdAt: number;
}
export interface OrchestrationPeerReply {
  id: string; consultationId: string; commandId: string; consultationAttempt: 1 | 2;
  decision: 'answer' | 'unable'; text: string; evidence: string; sha256: string; createdAt: number;
}
export interface OrchestrationPeerReview {
  id: string; consultationId: string; replyId: string; commandId: string;
  decision: 'adopt' | 'reject'; text: string; sha256: string; createdAt: number;
}
export interface OrchestrationUserInput {
  id:string;
  questionId:string;
  taskId:string;
  taskRevision:number;
  attempt:number;
  workerRound:number;
  sequence:1|2;
  text:string;
  sha256:string;
  createdAt:number;
}
export interface OrchestrationUserInputResolution {
  id:string;
  questionId:string;
  inputId:string;
  commandId:string;
  decision:'answer'|'unable';
  text:string;
  evidenceBindings:OrchestrationDependency[];
  createdAt:number;
  sha256:string;
}
export interface OrchestrationUserInputControl {
  canSubmit:boolean;
  remainingSubmissions:number;
  reasonCode:string|null;
}
export interface SubmitOrchestrationInputRequest {
  requestId:string;
  questionId:string;
  expectedSubmissionCount:number;
  text:string;
}
export interface OrchestrationClarification {
  id: string;
  taskId: string;
  taskRevision: number;
  attempt: number;
  workerRound: number;
  sourceCommandId: string;
  question: string;
  status: 'pending' | 'answered' | 'unresolved';
  createdAt: number;
  sha256: string | null;
  reply: null | {
    commandId: string;
    decision: 'answer' | 'unable';
    text: string;
    evidenceBindings: OrchestrationDependency[];
    peerBindings?: { consultationId: string; replyId: string; reviewId: string; sha256: string }[];
    createdAt: number;
  };
}
export interface CreateOrchestrationRequest {
  requestId: string;
  objective: string;
  parallelWorkers: number;
}
export interface ResumeOrchestrationRequest {
  requestId: string;
  mode: OrchestrationExecutionMode;
}
export interface AcceptOrchestrationRequest {
  requestId: string;
  expectedRevision: number;
  reportDigest: string;
  decision: 'accept' | 'request_changes';
  reason: string;
}
export interface RetryOrchestrationRequest {
  requestId: string;
  commandId: string;
  reason: string;
}
export interface CancelOrchestrationRequest {
  requestId: string;
  reason: string;
}
