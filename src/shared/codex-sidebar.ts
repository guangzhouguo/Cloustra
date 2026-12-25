import type { SessionSummary } from './types.js';

export interface CodexSidebarProject {
  id: string;
  /** App-server identity when known; `id` may remain a legacy desktop sidebar key. */
  nativeProjectId?: string;
  name: string;
  rootPaths: string[];
  threads: SessionSummary[];
  count: number;
  source: 'codex-project' | 'workspace-fallback';
}

export interface CodexSidebarSection {
  id: string;
  name: string;
  kind: 'pinned' | 'custom' | 'projects' | 'threads';
  projects: CodexSidebarProject[];
  threads: SessionSummary[];
}

export interface CodexSidebar {
  sections: CodexSidebarSection[];
  nextCursor?:string|null;
  preferences: {
    grouping: 'project' | 'list' | 'connection';
    chatSort: 'updated_at' | 'manual';
    projectSort: 'updated_at' | 'manual';
    pinnedSort: 'updated_at' | 'manual';
  };
  /** Filtered total unless the reader cap is reached; then raw-index total, explained in note. */
  total: number;
  loaded: number;
  partial: boolean;
  observedAt: string;
  source: 'codex-local-state' | 'workspace-fallback';
  note: string;
}

export interface CodexSidebarOptions {
  search?: string;
  /** Omit for unarchived chats; pass 'all' to include archived chats. */
  archived?: boolean | 'all';
}
