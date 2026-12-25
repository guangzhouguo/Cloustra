import type {ZCodeTurnSettings} from './agent-connection.js';

export interface StopReceipt {
  threadId:string;
  turnId:string;
  requestId:string;
  status:'unknown'|'accepted'|'declined';
}

export interface CodexBridgeStatus {
  state: 'ready' | 'unavailable' | 'restart-required';
  canSend: boolean;
  interruptCurrentTurn?:boolean;
  resumeInterruptedTurn?:boolean;
  reason: string;
  reasonCode?: 'connected' | 'desktop-without-shared-listener' | 'shared-connection-not-installed' | 'relay-not-started' | 'runtime-identity-stale' | 'runtime-probe-unavailable' | 'connection-validation-failed';
  action?: 'repair-codex-connection' | 'quit-codex-and-relaunch-from-butler';
}
export type DeliveryStatus = 'submitting' | 'queued' | 'accepted' | 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled' | 'delivery_unknown';
export interface CodexDelivery {
  model?:string;
  zcodeSettings?:ZCodeTurnSettings;
  steerTarget?:string;
  id: string;
  requestId: string;
  threadId: string;
  text: string;
  attachmentIds?: string[];
  status: DeliveryStatus;
  turnId: string | null;
  queueId?: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}
export interface CodexSendRequest {
  agent?:import('./agent-workspace.js').ManagedSessionAgent;
  model?:string;
  zcodeSettings?:ZCodeTurnSettings;
  steerTarget?:string;
  documentSource?: {threadId:string;documentId:string;kind?:'file'};
  requestId: string;
  text: string;
  attachmentIds?: string[];
}

export function canRetryCodexDelivery(delivery:CodexDelivery):boolean {
  return delivery.status==='failed'&&delivery.turnId===null&&!delivery.queueId&&typeof delivery.id==='string'&&!delivery.id.startsWith('cloud:');
}
