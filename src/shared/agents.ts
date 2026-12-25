import type { ModelId } from './types.js';
export type AgentActor = 'local' | `device:${string}`;
export type RunState = 'queued' | 'running' | 'completed' | 'cancelled' | 'interrupted' | 'failed';
export type HandoffState = 'pending_approval' | 'cancel_requested' | 'delivering' | 'delivered' | 'completed' | 'rejected' | 'cancelled' | 'failed' | 'unknown';
export interface AgentSession { id: string; requestId: string; owner: AgentActor; title: string; model: ModelId; createdAt: string }
export interface AgentReplySource { handoffId: string; correlationId: string; threadId: string; turnId: string; messageId: string }
export interface AgentReply { id: string; sessionId: string; source: AgentReplySource; revision: string; text: string; status: 'pending_approval' | 'forwarded' | 'rejected' | 'invalid'; createdAt: string; deadline: number; runId?: string; approvedBy?: AgentActor; error?: string }
export interface AgentRun { source?: AgentReplySource; id: string; requestId: string; sessionId: string; actor: AgentActor; text: string; status: RunState; createdAt: string; deadline: number; error?: string }
export interface AgentMessage { source?: AgentReplySource; id: string; sessionId: string; runId: string; role: 'user' | 'assistant'; text: string; final: boolean; createdAt: string }
export interface AgentEnvelope {
  v: 1; id: string; requestId: string; correlationId: string; parentId?: string;
  from: { agent: 'harness'; sessionId: string; messageId: string };
  to: { agent: 'codex'; sessionId: string };
  kind: 'handoff'; intent: 'ask' | 'delegate' | 'review' | 'summarize' | 'continue';
  text: string; attachments: string[]; sourceRefs: string[];
  budget: { maxHops: number; deadlineMs: number }; requiresApproval: true; createdAt: string;
}
export interface AgentHandoff { id: string; sessionId: string; actor: AgentActor; envelope: AgentEnvelope; status: HandoffState; hop: number; fingerprint: string; deadline: number; replyCheck?: 'waiting' | 'ready' | 'unavailable'; replyDeadline?: number; replyError?: string; dispatchStarted?: boolean; notSent?: boolean; interruptRequested?: boolean; cancelledBy?: AgentActor; approvedBy?: AgentActor; deliveryId?: string; turnId?: string; error?: string }
export interface AgentEvent { cursor: number; sessionId: string; type: string; payload: Record<string, unknown>; createdAt: string }
export interface AgentView { session: AgentSession; runs: AgentRun[]; messages: AgentMessage[]; handoffs: AgentHandoff[]; replies: AgentReply[]; cursor: number }
export interface AgentCapabilities { version: 1; enabled: boolean; experimental: true; canRead: boolean; canWrite: boolean; canApprove: boolean; configured: boolean; model: ModelId; streamMode: 'assistant-message'; automaticRouting: false; replyRouting: 'manual'; attachments: false; maxText: number; maxSteps: number; runTimeoutMs: number; maxQueued: number; codex: { canSend: boolean; reason: string; state: string } }
