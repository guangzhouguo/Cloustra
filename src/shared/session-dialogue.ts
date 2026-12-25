/** Text-only projection of the main Agent stream, separate from UW discussion. */
export interface DialogueMessage {
  id:string;
  role:'user'|'assistant';
  text:string;
  timestamp:string|null;
  phase?:'commentary'|'final';
  sourceItemId?:string;
  turnId?:string;
  revision?:number;
  attachmentsUnread?:boolean;
  contentUnavailable?:'unreadable'|'truncated';
}

export interface SessionDialogueSnapshot {
  sessionId:string;
  messages:DialogueMessage[];
  /** All readable visible text was covered at observedAt; not a live-state claim. */
  complete:boolean;
  note:string;
  revision:string;
  observedAt:string;
}
