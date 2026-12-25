import type { ModelId } from "./types.js";

export interface BrowserElement {
  id: string;
  kind: "link" | "button" | "input" | "select";
  label: string;
  inputType?: string;
  group?: string;
  href?: string;
  required?: boolean;
  options?: Array<{ value: string; label: string }>;
}
export interface BrowserSnapshot {
  id: string;
  url: string;
  title: string;
  text: string;
  elements: BrowserElement[];
  observedAt: string;
  truncated: boolean;
}
export interface BrowserSource {
  id: string;
  title: string;
  url: string;
  observedAt: string;
}
export type BrowserSearchProvider = "google" | "bing";
export interface BrowserSearchResult {
  title: string;
  url: string;
  providers: BrowserSearchProvider[];
}
export interface BrowserSearchRound {
  query: string;
  createdAt: string;
  attempts: Array<{
    provider: BrowserSearchProvider;
    status: "read" | "unavailable" | "verification";
    message: string;
    sourceId?: string;
  }>;
  results: BrowserSearchResult[];
}
interface CardBase {
  id: string;
  title: string;
}
export type BrowserCard =
  | (CardBase & { kind: "facts"; items: string[] })
  | (CardBase & { kind: "table"; columns: string[]; rows: string[][] })
  | (CardBase & {
      kind: "choice";
      options: Array<{ id: string; label: string; prompt: string }>;
    })
  | (CardBase & {
      kind: "form";
      description: string;
      snapshotId: string;
      fields: BrowserElement[];
      submitId?: string;
      submitLabel?: string;
    })
  | (CardBase & { kind: "links"; items: Array<{ label: string; url: string }> })
  | (CardBase & {
      kind: "download";
      snapshotId: string;
      elementId: string;
      label: string;
    });
export interface BrowserView {
  title: string;
  summary: string;
  cards: BrowserCard[];
}
export type BrowserStatus =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";
export interface BrowserArtifact {
  id: string;
  name: string;
  size: number;
  url: string;
}
export interface BrowserActivity {
  id: string;
  kind: 'plan' | 'search' | 'read' | 'error';
  text: string;
  createdAt: string;
}
export interface BrowserMessage {
  id: string;
  turnId: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  view?: BrowserView;
  sources?: BrowserSource[];
  searches?: BrowserSearchRound[];
  artifacts?: BrowserArtifact[];
  activity?: BrowserActivity[];
  displayLimited?:boolean; sequence?:number;
}
export interface BrowserMessageInput extends BrowserStart {
  expectedTurnId: string;
}
export interface BrowserJob {
  id: string;
  requestId: string;
  request: string;
  model: ModelId;
  status: BrowserStatus;
  step: number;
  progress: string;
  view: BrowserView | null;
  sources: BrowserSource[];
  searches?: BrowserSearchRound[];
  verification?: BrowserVerification;
  artifacts: BrowserArtifact[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  lastInteractedAt?: string;
  currentTurnId?: string;
  messages?: BrowserMessage[];
  activity?: BrowserActivity[];
  plan?: string[];
  messagePage?:{before:string|null;hasMore:boolean}; messageReceipt?:{id:string;text:string};
  displayLimited?:boolean; recordUrl?:string;
}
export interface BrowserVerification {
  id: string;
  provider: "google";
  origin: string;
}
export interface BrowserVerificationFrame {
  pageKind?: 'challenge' | 'results';
  id: string;
  verificationId: string;
  width: number;
  height: number;
  image: string;
}
export interface BrowserVerificationInput {
  requestId: string;
  verificationId: string;
  frameId: string;
  action:
    | { kind: "click"; x: number; y: number }
    | { kind: "scroll"; deltaY: number }
    | {
        kind: "key";
        key:
          | "Tab"
          | "Shift+Tab"
          | "Enter"
          | "Space"
          | "Backspace"
          | "ArrowUp"
          | "ArrowDown"
          | "ArrowLeft"
          | "ArrowRight"
          | "Escape";
      }
    | { kind: "text"; text: string };
}
export interface BrowserVerificationContinue {
  requestId: string;
  verificationId: string;
  action: "continue" | "skip";
}
export interface BrowserJobsView {
  jobs: BrowserJob[];
  configured: boolean;
  total?: number;
}
export interface BrowserStart {
  requestId: string;
  text: string;
  model: ModelId;
}
export type BrowserRespond = {
  requestId: string;
  cardId: string;
  optionId?: string;
  values?: Record<string, string>;
  action?: "download";
};
export type BrowserCardDraft =
  | { kind: "facts"; title: string; items: string[] }
  | { kind: "table"; title: string; columns: string[]; rows: string[][] }
  | {
      kind: "choice";
      title: string;
      options: Array<{ label: string; prompt: string }>;
    }
  | {
      kind: "form";
      title: string;
      description: string;
      fieldIds: string[];
      submitId?: string;
    }
  | { kind: "links"; title: string; elementIds: string[] }
  | { kind: "download"; title: string; elementId: string };
export type BrowserDecision =
  | { kind: 'plan'; steps: string[] }
  | { kind: "search"; query: string }
  | { kind: "navigate"; url: string }
  | { kind: "follow"; elementId: string }
  | {
      kind: "present";
      title: string;
      summary: string;
      cards: BrowserCardDraft[];
      intent?: 'answer' | 'clarify';
    };
export interface BrowserDecisionInput {
  request: string;
  history: Array<{ role: "user" | "assistant"; text: string }>;
  observations: BrowserSnapshot[];
  searches?: BrowserSearchRound[];
  step: number;
  conversationRequest?: string;
  activity?: BrowserActivity[];
  plan?: string[];
}
export interface BrowserDriver {
  decide(input: BrowserDecisionInput): Promise<BrowserDecision>;
  close(): Promise<void>;
}
export type BrowserDriverFactory = (options: {
  connection?: import('./model-service.js').ModelConnection;
  projectRoot: string;
  dataDir: string;
  model: ModelId;
  sessionId?: string;
}) => Promise<BrowserDriver>;
