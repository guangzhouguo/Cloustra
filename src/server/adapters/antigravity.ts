import { sessionAgents } from '../../shared/agent-workspace.js';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { SessionItem } from '../../shared/types.js';
import type { DesktopHistory } from '../desktop-runtime.js';

type Session = { id: string; title: string; cwd: string };
type Row = Record<string, unknown>;
type CatalogQuery = { kind: 'list' | 'probe' | 'ids' } | { kind: 'exists'; id: string }
  | { kind: 'session'; id: string; allowAgentApi: boolean };
type DesktopTurn = { snapshot: string; active: boolean; lastStep: number; finalReplyStep?: number; items: SessionItem[] };
type ReadMode = 'snapshot' | 'turn' | 'history';
const uuid = sessionAgents.antigravity.sourceId;
const maxTranscript = 8 * 1024 * 1024;
const maxText = 32768;

function canonicalDirectory(path: string) {
  try {
    return isAbsolute(path) && realpathSync(path) === path && lstatSync(path).isDirectory();
  } catch { return false; }
}

function regularFile(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || realpathSync(path) !== path) throw Error('Invalid desktop file');
  return stat;
}

// A Sidecar project can also include the user's home. Never infer a grant
// from the first URI. Unscoped discovery still requires a single folder.
export function selectLocalWorkspace(uris:unknown, cwd?:string, platform:NodeJS.Platform=process.platform) {
  if (!Array.isArray(uris) || !uris.length || (cwd===undefined && uris.length!==1)) return null;
  const windows=platform==='win32', seen=new Set<string>();
  let match:{uri:string;path:string}|null=null;
  let remaining=16384;
  try {
    for(const uri of uris){
      if(typeof uri!=='string'||(remaining-=uri.length)<0||uri!==uri.trim())return null;
      // Reject authorities, UNC, traversal and URL normalization before inspecting the filesystem.
      if(!/^file:\/\/\/[^/]/i.test(uri)||/[\\?#\x00-\x1f\x7f]|%(?:2f|5c)|\/(?:\.|%2e){1,2}(?:$|\/)/i.test(uri))return null;
      if(windows!==/^file:\/\/\/[a-z]:\//i.test(uri))return null;
      const path=fileURLToPath(uri,{windows});
      if(/[\x00-\x1f\x7f]/.test(path)||windows&&(path.slice(2).includes(':')||path.startsWith('\\\\')))return null;
      const key=windows?path.toLowerCase():path;
      if(seen.has(key)||uris.length>1&&!canonicalDirectory(path))return null;
      seen.add(key);
      if(cwd===undefined||path===cwd)match={uri,path};
    }
    return match;
  } catch { return null; }
}

export function localWorkspacePath(value: unknown, platform:NodeJS.Platform=process.platform, cwd?:string): string | null {
  if(typeof value!=='string'||value.length>16384)return null;
  try{return selectLocalWorkspace(JSON.parse(value),cwd,platform)?.path??null;}catch{return null;}
}

function readCatalog(path: string, query: CatalogQuery = { kind: 'list' }) {
  regularFile(path);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) regularFile(path + suffix);
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    if (!db.prepare("SELECT 1 FROM pragma_table_list WHERE schema='main' AND type='table' AND name='conversation_summaries'").get()) {
      throw Error('Missing conversation catalog');
    }
    const columns = new Set(db.prepare('PRAGMA table_info(conversation_summaries)').all().map(column => column.name));
    const id = query.kind === 'session' ? query.id : undefined;
    // Only a host-verified sidecar receipt permits a lookup by exact ID and
    // workspace. Never offer API-originated rows for discovery or import.
    const apiSources = query.kind === 'session' && query.allowAgentApi === true
      ? ",'CORTEX_TRAJECTORY_SOURCE_AGENT_API','AGENT_API'" : '';
    const filters = [
      "COALESCE(parent_conversation_id,'')=''", 'nesting_depth=0', 'killed=0',
      "typeof(step_count)='integer' AND step_count>0",
      "source IN ('','CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT','CASCADE_CLIENT','desktop','app','local'" + apiSources + ')',
      "upper(status) IN ('IDLE','RUNNING','ACTIVE','COMPLETED','CASCADE_RUN_STATUS_IDLE','CASCADE_RUN_STATUS_RUNNING')",
    ];
    for (const flag of ['archived', 'is_archived', 'deleted', 'is_deleted', 'is_internal', 'hidden']) {
      if (columns.has(flag)) filters.push('COALESCE(' + flag + ',0)=0');
    }
    for (const field of ['archived_at', 'deleted_at']) if (columns.has(field)) filters.push(field + ' IS NULL');
    if (columns.has('app_data_dir')) filters.push("app_data_dir IN ('antigravity',?)");
    if (id) filters.push('conversation_id=? COLLATE BINARY');
    // CLI conversations may also be mirrored in the desktop summaries. Never
    // inherit a parent's folder or read any encrypted trajectory or raw blob.
    const stmt = db.prepare('SELECT conversation_id AS id, title, workspace_uris, source, status, last_modified_time, step_count ' +
      'FROM conversation_summaries WHERE ' + filters.join(' AND ') +
      ' ORDER BY last_modified_time DESC, conversation_id' + (query.kind === 'probe' ? ' LIMIT 0' : id ? ' LIMIT 2' : ''));
    // Validate the same desktop schema first, then check for collisions even
    // with archived, foreign, or otherwise unlistable records.
    if (query.kind === 'ids') return db.prepare('SELECT conversation_id AS id FROM conversation_summaries').all();
    if (query.kind === 'exists') return db.prepare(
      'SELECT 1 FROM conversation_summaries WHERE conversation_id=? COLLATE NOCASE LIMIT 1'
    ).all(query.id);
    const args = columns.has('app_data_dir') ? [dirname(path)] : [];
    return stmt.all(...args, ...(id ? [id] : []));
  } finally { db.close(); }
}

const toolLabels = { commandExecution: '运行命令', webSearch: '网页搜索', dynamicToolCall: '工具调用' };
type ToolKind = keyof typeof toolLabels;
type ToolBatch = { kinds: ToolKind[]; timestamp: string | null };
type ToolStatus = 'completed' | 'failed' | 'inProgress';

// Keep only known display categories. Never emit native tool names, arguments,
// results, arbitrary error text or model-private fields, even as a fallback.
function toolKinds(calls: unknown): ToolKind[] | undefined {
  if (!Array.isArray(calls) || !calls.length || calls.length > 64) return;
  const kinds: ToolKind[] = [];
  for (const call of calls) {
    if (typeof call?.name !== 'string' || !call.name.trim()) return;
    kinds.push(call.name === 'run_command' ? 'commandExecution' : call.name === 'search_web' ? 'webSearch' : 'dynamicToolCall');
  }
  return kinds;
}

// A compact transcript places the GENERIC steps immediately after the tool
// batch. Do not associate orphan rows or guess which of several different
// parallel tools failed when no per-call identifier is available.
function projectTools(id: string, index: number, batch: ToolBatch, results: Map<number, ToolStatus>,
  activeTail: number | null, items: SessionItem[]) {
  const { kinds, timestamp } = batch;
  const outcomes: ToolStatus[] = [];
  for (let i = 1; i <= kinds.length; i++) {
    const result = results.get(index + i);
    if (!result) break;
    outcomes.push(result);
  }
  const live = activeTail === index + outcomes.length &&
    (outcomes.length < kinds.length || outcomes.includes('inProgress'));
  const unambiguous = !results.has(index + kinds.length + 1) &&
    (kinds.every(kind => kind === kinds[0]) ||
      outcomes.length === kinds.length && outcomes.every(status => status === outcomes[0]));
  kinds.forEach((kind, position) => {
    const result = outcomes[position];
    const activityStatus = unambiguous && (result === 'completed' || result === 'failed') ? result :
      live && (unambiguous || !outcomes.length) ? 'inProgress' : undefined;
    items.push({ id: id + ':' + index + ':tool:' + position, role: 'tool', kind, text: toolLabels[kind], timestamp,
      ...(activityStatus ? { activityStatus } : {}) });
  });
  return live;
}

function parseTranscript(bytes: Buffer, id: string, cropped: boolean, display?: { active: boolean; settled: boolean; observedAt: string }) {
  const steps = new Map<number, SessionItem>();
  const calls = new Map<number, ToolBatch>(), results = new Map<number, ToolStatus>();
  // An incomplete line or cropped prefix may hide a later step. Such a
  // transcript still provides history but cannot establish a turn boundary.
  let lastStep: number | null = cropped ? null : -1;
  let lastInput = -1, tailCanFinish = false;
  let partial = false;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let offset = cropped ? bytes.indexOf(10) + 1 : 0;
  if (cropped && !offset) return null;
  while (offset < bytes.length) {
    const start = offset, end = bytes.indexOf(10, start);
    offset = end < 0 ? bytes.length : end + 1;
    const line = bytes.subarray(start, end < 0 ? bytes.length : end);
    if (!line.length) continue;
    if (line.length > 1024 * 1024) { lastStep = null; continue; }
    let row: Row;
    try { row = JSON.parse(decoder.decode(line)); } catch { lastStep = null; continue; }
    const index = row?.step_index;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) { lastStep = null; continue; }
    if (lastStep !== null) lastStep = Math.max(lastStep, index);
    // Track the raw steps before dropping edits and tool metadata. A cleared
    // prompt or a pending tool call must not resurrect a previous reply.
    if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') lastInput = Math.max(lastInput, index);
    if (index === lastStep) {
      tailCanFinish = row.error == null &&
        (row.tool_calls == null || Array.isArray(row.tool_calls) && row.tool_calls.length === 0) &&
        (row.truncated_fields == null || Array.isArray(row.truncated_fields) && !row.truncated_fields.includes('tool_calls'));
    }
    for (const ref of [row.conversation_id, row.conversationId, row.rootConversationId, row.root_conversation_id]) {
      if (ref !== undefined && ref !== id) return null;
    }
    // Updates can arrive out of order. A cleared/replaced step must not leave
    // its earlier visible text in the history.
    steps.delete(index);
    calls.delete(index);
    results.delete(index);
    if (display && row.type === 'GENERIC' && row.source === 'MODEL') {
      if (row.status === 'DONE') results.set(index, 'completed');
      if (row.status === 'ERROR') results.set(index, 'failed');
      if (row.status === 'RUNNING' || row.status === 'ACTIVE') results.set(index, 'inProgress');
      continue;
    }
    if (row.status !== 'DONE') continue;
    const user = row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT';
    if (!user && !(row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL')) continue;
    const ms = typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN;
    const timestamp = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    const kinds = display && !user ? toolKinds(row.tool_calls) : undefined;
    if (kinds) {
      calls.set(index, { kinds, timestamp });
      if (row.content == null) continue;
    }
    if (typeof row.content !== 'string') { partial = true; continue; }
    let text = row.content;
    if (user && /<\/?USER_REQUEST>|<ADDITIONAL_METADATA>/.test(text)) {
      const match = /^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(text);
      if (!match) { partial = true; continue; }
      text = match[1].trim();
    }
    if (!text.trim()) continue;
    const item: SessionItem = {
      id: id + ':' + index, role: user ? 'user' : 'assistant', kind: 'text',
      text: text.slice(0, maxText), timestamp,
    };
    if (text.length > maxText || (Array.isArray(row.truncated_fields) && row.truncated_fields.includes('content'))) {
      item.readWarning = 'truncated';
      partial = true;
    }
    steps.set(index, item);
  }
  const items: SessionItem[] = [];
  const desktopActivity: DesktopHistory['desktopActivity'] = display?.active
    ? { phase: 'working', observedAt: display.observedAt } : undefined;
  const ordered = calls.size ? [...new Set([...steps.keys(), ...calls.keys()])] : [...steps.keys()];
  for (const index of ordered.sort((a, b) => a - b)) {
    const item = steps.get(index);
    if (item) items.push(item);
    const batch = calls.get(index);
    if (!batch) continue;
    const executing = projectTools(id, index, batch, results, desktopActivity ? lastStep : null, items);
    if (desktopActivity && executing) desktopActivity.phase = 'executing';
  }
  if (!items.some(item => item.role === 'user')) return null;
  let latestTurn: DesktopHistory['latestTurn'];
  const input = steps.get(lastInput);
  const tail = lastStep === null ? undefined : steps.get(lastStep);
  // A shortened reply still has a known final step. A cropped transcript
  // or malformed step does not, because another step may be missing.
  const finalReplyStep = lastStep !== null && input?.role === 'user' && tail?.role === 'assistant' && tailCanFinish
    ? lastStep : undefined;
  if (display && lastStep !== null && input?.role === 'user' && !input.readWarning) {
    if (display.active) latestTurn = { id: input.id, ordinal: lastInput, status: 'inProgress' };
    else if (display.settled && finalReplyStep !== undefined && tail) {
      // A client that observed the run can mark the reply unread by ordinal.
      // Never substitute polling time for missing native notification time.
      latestTurn = { id: tail.id, ordinal: finalReplyStep, status: 'completed',
        ...(tail.timestamp ? { completedAt: tail.timestamp } : {}) };
    }
  }
  return { items, partial: partial || lastStep === null, lastStep, finalReplyStep, desktopActivity, latestTurn };
}

// Google documents this path in https://antigravity.google/docs/hooks/.
// Only explicit dialogue and categorized tool activity are projected. Its
// presence proves readable history, never a running or writable connection.
export class AntigravityAdapter {
  private readonly root: string;
  private readonly catalog: string;
  private readonly verified = new Map<string, { snapshot: string; observedAt: string }>();

  constructor(home = homedir()) {
    this.root = join(home, '.gemini', 'antigravity');
    this.catalog = join(this.root, 'conversation_summaries.db');
  }

  desktopCatalogAvailable(): boolean {
    try { readCatalog(this.catalog, { kind: 'probe' }); return true; } catch { return false; }
  }

  desktopIdExists(id: string): boolean {
    if (typeof id !== 'string' || !uuid.test(id)) return true;
    try { return readCatalog(this.catalog, { kind: 'exists', id }).length > 0; } catch { return true; }
  }

  // Host-only preflight for newConversation. Never use this set as an import list.
  desktopIds(): Set<string> | null {
    try {
      const ids = new Set<string>();
      for (const { id } of readCatalog(this.catalog, { kind: 'ids' })) {
        if (typeof id !== 'string' || !id) return null;
        ids.add(id.toLowerCase());
      }
      return ids;
    } catch { return null; }
  }

  private inspect(row: Row, cwd?: string, read: ReadMode = 'snapshot') {
    const id = row.id;
    if (typeof id !== 'string' || !uuid.test(id)) return null;
    const directory = localWorkspacePath(row.workspace_uris,process.platform,cwd);
    if (!directory || (cwd !== undefined && directory !== cwd) || !canonicalDirectory(directory)) return null;
    const path = join(this.root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    const stat = regularFile(path);
    if (!stat.size || stat.size > Number.MAX_SAFE_INTEGER) return null;
    const snapshot = createHash('sha256').update(JSON.stringify(row))
      .update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')).digest('hex');
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const session = { id, title: title.slice(0, 200) || 'Antigravity', cwd: directory };
    const prior = this.verified.get(id);
    if (read === 'snapshot' && prior?.snapshot === snapshot) return { session, snapshot, history:undefined, active:undefined, antigravityTitle:undefined };
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd, { bigint: true });
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.ctimeNs !== stat.ctimeNs) return null;
      const size = Number(stat.size);
      const bytes = Buffer.alloc(Math.min(size, maxTranscript));
      if (readSync(fd, bytes, 0, bytes.length, size - bytes.length) !== bytes.length) return null;
      if (fstatSync(fd, { bigint: true }).ctimeNs !== stat.ctimeNs) return null;
      const status = String(row.status).toUpperCase();
      const active = ['RUNNING', 'ACTIVE', 'CASCADE_RUN_STATUS_RUNNING'].includes(status);
      const settled = ['IDLE', 'COMPLETED', 'CASCADE_RUN_STATUS_IDLE'].includes(status);
      // Activity is display-only. Receipt matching and completion still use
      // the original indexed user and assistant messages, even during a run.
      // A fresh timestamp on each poll would invalidate unchanged sync cursors.
      const observedAt = prior?.snapshot === snapshot ? prior.observedAt : new Date().toISOString();
      const history = parseTranscript(bytes, id, size > bytes.length, read === 'history' ? { active, settled, observedAt } : undefined);
      if (!history) return null;
      if (this.verified.size >= 2048) this.verified.clear();
      this.verified.set(id, { snapshot, observedAt });
      return { session, snapshot, history, active,
        ...(title && title.length <= 200 && !/[\u0000-\u001f\u007f]/u.test(title) ? { antigravityTitle: title } : {}) };
    } finally { closeSync(fd); }
  }

  private sessions(cwd?: string): Session[] {
    if (cwd !== undefined && !canonicalDirectory(cwd)) return [];
    try {
      return readCatalog(this.catalog).flatMap(row => {
        try {
          const result = this.inspect(row, cwd);
          return result ? [result.session] : [];
        } catch { return []; }
      });
    } catch { return []; }
  }

  hasDesktopHistory(): boolean {
    try {
      return readCatalog(this.catalog).some(row => {
        try { return !!this.inspect(row); } catch { return false; }
      });
    } catch { return false; }
  }

  importSessions() { return this.sessions(); }

  localSessions(cwd: string) {
    return this.sessions(cwd).map(({ id, title }) => ({ id, title }));
  }

  private lookup(id: string, cwd: string, read: ReadMode, allowAgentApi = false) {
    if (typeof id !== 'string' || !uuid.test(id) || !canonicalDirectory(cwd)) return null;
    try {
      const rows = readCatalog(this.catalog, { kind: 'session', id, allowAgentApi });
      return rows.length === 1 && rows[0].id === id ? this.inspect(rows[0], cwd, read) : null;
    } catch { return null; }
  }

  desktopSnapshot(id: string, cwd: string, allowAgentApi = false): string | null {
    return this.lookup(id, cwd, 'snapshot', allowAgentApi)?.snapshot ?? null;
  }

  desktopTurn(id: string, cwd: string, allowAgentApi = false): DesktopTurn | null {
    const data = this.lookup(id, cwd, 'turn', allowAgentApi);
    if (!data?.history || data.history.lastStep === null) return null;
    return { snapshot: data.snapshot, active: data.active, lastStep: data.history.lastStep, items: data.history.items,
      ...(!data.active && data.history.finalReplyStep !== undefined ? { finalReplyStep: data.history.finalReplyStep } : {}) };
  }

  history(id: string, cwd: string, limit: number, allowAgentApi = false): DesktopHistory {
    const verified = this.lookup(id, cwd, 'history', allowAgentApi);
    const data = verified?.history;
    if (!data) return { items: [], totalItems: null, coverage: 'unknown', coverageNote: '无法核实此目录中的 Antigravity 桌面会话记录。' };
    const count = Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), 200)) : 150;
    const items = data.items.slice(-count);
    const partial = data.partial || data.items.length > count;
    return { items, ...(verified?.antigravityTitle ? {antigravityTitle:verified.antigravityTitle} : {}),
      totalItems: data.partial ? null : data.items.length, coverage: partial ? 'partial' : 'visible',
      ...(data.desktopActivity ? { desktopActivity: data.desktopActivity } : {}),
      ...(data.latestTurn ? { latestTurn: data.latestTurn } : {}),
      coverageNote: partial ? '仅显示部分可读取的 Antigravity 桌面消息。' : '仅显示 Antigravity 桌面记录中的用户消息、助手回复和工具活动。' };
  }
}
