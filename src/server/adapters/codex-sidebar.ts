import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CodexSidebar, CodexSidebarOptions, CodexSidebarProject, CodexSidebarSection } from '../../shared/codex-sidebar.js';
import type { SessionSummary } from '../../shared/types.js';
import { readCodexTurnSummaries } from './codex-turns.js';

type Row = Record<string, unknown>;
type Thread = { session: SessionSummary; projectId: string; pinned: boolean; sectionId: string; position: number };
type Project = CodexSidebarProject & { order: number };
// Desktop grouping may put a thread directly in a section. Keep its project
// identities on the host, scoped to this read and outside serialized records.
const threadProjects = new WeakMap<SessionSummary, readonly string[]>();
export function codexSidebarProjectIds(session: SessionSummary) { return threadProjects.get(session); }

const MAX_THREADS = 10000;
const MAX_PROJECTS = 1000;
const object = (value: unknown): Row => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const string = (value: unknown, max = 2048): string => typeof value === 'string' ? value.slice(0, max) : '';
const strings = (value: unknown, max = MAX_THREADS): string[] => Array.isArray(value) ? value.slice(0, max).flatMap(item => typeof item === 'string' ? [item.slice(0, 2048)] : []) : [];
const number = (value: unknown, fallback = 0): number => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const date = (value: number): string => Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : '';
const recent = (a: SessionSummary, b: SessionSummary) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

function readGlobal(home: string): { state: Row; available: boolean } {
  try {
    const path = join(home, '.codex-global-state.json');
    if (statSync(path).size > 4 * 1024 * 1024) return { state: {}, available: false };
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const state = object(parsed);
    return { state, available: state === parsed };
  } catch { return { state: {}, available: false }; }
}

function readIndex(home: string) {
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(row => row.name));
    if (!columns.has('id')) throw new Error('No thread index');
    const fields = ['id', 'title', 'name', 'cwd', 'model', 'updated_at_ms', 'updated_at', 'archived', 'is_pinned', 'thread_section_id', 'section_position', 'project_id', 'source', 'thread_source'];
    const selection = fields.map(key => columns.has(key) ? key === 'source' ? 'substr(source,1,8192) AS source' : `"${key}"` : `NULL AS "${key}"`).join(',');
    const total = number(db.prepare('SELECT count(*) AS count FROM threads').get()?.count);
    const threads = db.prepare(`SELECT * FROM (SELECT ${selection} FROM threads) ORDER BY COALESCE(updated_at_ms,updated_at*1000,0) DESC,id LIMIT ?`).all(MAX_THREADS);
    const projects = tables.has('projects') ? db.prepare('SELECT id,name,position FROM projects LIMIT ?').all(MAX_PROJECTS) : [];
    const roots = tables.has('project_roots') ? db.prepare('SELECT project_id,path,position FROM project_roots ORDER BY position LIMIT ?').all(MAX_PROJECTS * 10) : [];
    const sections = tables.has('thread_sections') ? db.prepare('SELECT id,name FROM thread_sections LIMIT 1000').all() : [];
    return { threads, projects, roots, sections, total };
  } finally { db.close(); }
}

function itemId(value: string, kind: 'project' | 'thread'): string | null {
  const prefix = kind === 'project' ? 'codex:project:' : 'codex:thread:local:';
  if (value.startsWith(prefix)) return value.slice(prefix.length) || null;
  // Remote and ChatGPT items must never be confused with local Codex IDs.
  if (value.includes(':')) return null;
  return value || null;
}

function isSidebarThread(row: Row): boolean {
  if (row.thread_source === 'subagent' || row.thread_source === 'pull_request_fix_automation') return false;
  const source = string(row.source, 8192);
  if (!source.startsWith('{')) return true;
  try {
    const parsed = object(JSON.parse(source));
    // SQLite persists snake_case; the desktop API exposes this key as subAgent.
    return !Object.hasOwn(parsed, 'subagent') && !Object.hasOwn(parsed, 'subAgent');
  } catch { return true; }
}

function ordered<T>(items: T[], ids: string[], key: (item: T) => string, fallback: (a: T, b: T) => number): T[] {
  const positions = new Map([...new Set(ids)].map((id, index) => [id, index]));
  return [...items].sort((a, b) => (positions.get(key(a)) ?? Number.MAX_SAFE_INTEGER) - (positions.get(key(b)) ?? Number.MAX_SAFE_INTEGER) || fallback(a, b));
}

function statePreferences(atoms: Row): CodexSidebar['preferences'] {
  const prefs = object(atoms['flat-project-sidebar-preferences-v1']);
  const validManual = prefs.manualSortVersion === 1 && atoms['codex-sidebar-sort-mode-v1'] == null;
  return {
    grouping: prefs.mode === 'list' || prefs.mode === 'connection' ? prefs.mode : 'project',
    chatSort: validManual && prefs.chatSortMode === 'manual' ? 'manual' : 'updated_at',
    projectSort: validManual && prefs.projectSortMode === 'manual' ? 'manual' : 'updated_at',
    pinnedSort: atoms['pinned-sidebar-sort-mode-v1'] === 'updated_at' ? 'updated_at' : 'manual',
  };
}

function customState(atoms: Row): { state: Row; ambiguous: boolean } {
  const source = object(atoms['sidebar-custom-sections-v3']);
  const accounts = Object.values(source).map(object).filter(value => Array.isArray(value.sections));
  // This file can retain several accounts. Do not merge their private classifications.
  return accounts.length === 1 ? { state: accounts[0]!, ambiguous: false } : { state: {}, ambiguous: accounts.length > 1 };
}

export class CodexSidebarReader {
  private readonly home: string;
  constructor({ codexHome = join(homedir(), '.codex') }: { codexHome?: string } = {}) { this.home = resolve(codexHome); }

  async read(options: CodexSidebarOptions = {}): Promise<CodexSidebar> {
    const { state, available } = readGlobal(this.home);
    const atoms = object(state['electron-persisted-atom-state']);
    const preferences = statePreferences(atoms);
    const observedAt = new Date().toISOString();
    let index: ReturnType<typeof readIndex>;
    try { index = readIndex(this.home); }
    catch { return { sections: [], preferences, total: 0, loaded: 0, partial: true, observedAt, source: 'workspace-fallback', note: 'Codex 本机会话索引暂不可读取，目录尚未同步。' }; }

    const turnStates = readCodexTurnSummaries(this.home,index.threads.map(row=>string(row.id)).filter(Boolean));
    const projectMap = new Map<string, Project>();
    const aliases = new Map<string, string>();
    for (const [key, raw] of Object.entries(object(state['local-projects'])).slice(0, MAX_PROJECTS)) {
      const value = object(raw); const id = string(value.id) || key; const name = string(value.name, 500);
      if (!id || !name || id.startsWith('g-p-')) continue;
      const rootPaths = strings(value.rootPaths, 20).filter(path => path.startsWith('/'));
      projectMap.set(id, { id, name, rootPaths, threads: [], count: 0, source: 'codex-project', order: projectMap.size });
    }
    const hostMapping = object(object(state['app-server-project-id-by-legacy-project-id-by-host'])[`local:${this.home}`]);
    for (const [legacy, native] of Object.entries(hostMapping)) if (projectMap.has(legacy) && typeof native === 'string' && native) {
      aliases.set(native, legacy);projectMap.get(legacy)!.nativeProjectId=native;
    }
    for (const row of index.projects) {
      const nativeId = string(row.id); const id = aliases.get(nativeId) ?? nativeId; const name = string(row.name, 500);
      if (!id || !name) continue;
      if (projectMap.has(id)) {projectMap.get(id)!.nativeProjectId=nativeId;continue;}
      const rootPaths = index.roots.filter(root => root.project_id === nativeId).map(root => string(root.path)).filter(Boolean);
      // Shared ChatGPT project metadata is outside this local Codex directory.
      if (rootPaths.some(path => path.startsWith(join(this.home, '.chatgpt-projects') + '/'))) continue;
      projectMap.set(id, { id, nativeProjectId:nativeId, name, rootPaths, threads: [], count: 0, source: 'codex-project', order: number(row.position, projectMap.size) });
    }

    const hasSavedProjects = projectMap.size > 0;
    const custom = customState(atoms);
    const customSections = new Map<string, CodexSidebarSection>();
    const sectionItems = new Map<string, string[]>();
    const nativeSectionAliases = new Map<string, string>();
    for (const raw of Array.isArray(custom.state.sections) ? custom.state.sections.slice(0, 1000) : []) {
      const row = object(raw); const id = string(row.id); const name = string(row.name, 500);
      if (!id || !name || ['pinned', 'projects', 'threads', 'chats'].includes(id)) continue;
      customSections.set(id, { id, name, kind: 'custom', projects: [], threads: [] });
      sectionItems.set(id, strings(row.itemKeys));
      const localSection = string(object(row.hostSectionIds).local);
      if (localSection) nativeSectionAliases.set(localSection, id);
    }
    const pinnedSectionIds = new Set<string>();
    for (const row of index.sections) {
      const nativeId = string(row.id); const id = nativeSectionAliases.get(nativeId) ?? nativeId; const name = string(row.name, 500);
      if (!id || !name) continue;
      if (name === 'Pinned' || id === 'pinned') { pinnedSectionIds.add(nativeId); continue; }
      if (!customSections.has(id)) customSections.set(id, { id, name, kind: 'custom', projects: [], threads: [] });
    }
    const pinned = { id: 'pinned', name: '置顶', kind: 'pinned', projects: [], threads: [] } as CodexSidebarSection;
    const projectsSection = { id: 'projects', name: '项目', kind: 'projects', projects: [], threads: [] } as CodexSidebarSection;
    const threadsSection = { id: 'threads', name: preferences.grouping === 'connection' ? '本机会话' : '会话', kind: 'threads', projects: [], threads: [] } as CodexSidebarSection;
    const pinnedIds = new Set(strings(state['pinned-thread-ids']).flatMap(value => itemId(value, 'thread') ?? []));
    const pinnedProjects = new Set(strings(state['pinned-project-ids']).flatMap(value => itemId(value, 'project') ?? []));
    const projectSections = new Map<string, string>();
    const threadSections = new Map<string, string>();
    for (const [sectionId, keys] of sectionItems) for (const key of keys) {
      if (key.startsWith('codex:project:')) { const id = itemId(key, 'project'); if (id) projectSections.set(aliases.get(id) ?? id, sectionId); }
      else if (key.startsWith('codex:thread:local:')) { const id = itemId(key, 'thread'); if (id) threadSections.set(id, sectionId); }
    }
    for (const key of strings(atoms['unified-sidebar-pinned-order-v1'])) {
      if (key.startsWith('codex:project:')) { const id = itemId(key, 'project'); if (id) pinnedProjects.add(aliases.get(id) ?? id); }
    }

    const assignments = object(state['thread-project-assignments']);
    const projectless = new Set(strings(state['projectless-thread-ids']));
    const hints = object(state['thread-workspace-root-hints']);
    const records: Thread[] = [];
    let fallbackCount = 0;
    for (const row of index.threads) {
      if (!isSidebarThread(row)) continue;
      const id = string(row.id); if (!id) continue;
      const archived = row.archived === 1;
      if (options.archived !== 'all' && archived !== (options.archived ?? false)) continue;
      const cwd = string(row.cwd);
      const nativeProject = string(row.project_id);
      let projectId = '';
      if (Object.hasOwn(assignments, id)) {
        const assignment = object(assignments[id]); const assigned = string(assignment.projectId);
        if (assignment.projectKind === 'local' && projectMap.has(aliases.get(assigned) ?? assigned)) projectId = aliases.get(assigned) ?? assigned;
      } else if (projectless.has(id)) {
        // A deliberately projectless task can still execute within a project's cwd.
      } else if (nativeProject) {
        const candidate = aliases.get(nativeProject) ?? nativeProject;
        if (projectMap.has(candidate)) projectId = candidate;
      } else {
        const path = string(hints[id]) || cwd;
        const matches = [...projectMap.values()].filter(project => project.source === 'codex-project')
          .flatMap(project => project.rootPaths.filter(root => path === root || path.startsWith(root.replace(/\/$/, '') + '/')).map(root => ({ id: project.id, length: root.length })))
          .sort((a, b) => b.length - a.length);
        const closestIds = new Set(matches.filter(match => match.length === matches[0]?.length).map(match => match.id));
        if (closestIds.size === 1) projectId = matches[0]!.id;
        else if (!hasSavedProjects && path && path.startsWith('/') && !matches.length) {
          projectId = `workspace:${path}`;
          if (!projectMap.has(projectId)) projectMap.set(projectId, { id: projectId, name: basename(path) || path, rootPaths: [path], threads: [], count: 0, source: 'workspace-fallback', order: projectMap.size });
          fallbackCount++;
        }
      }
      const session: SessionSummary = {
        id, provider: 'codex', title: string(row.name, 500).trim() || string(row.title, 500).trim() || '未命名会话',
        cwd, model: string(row.model, 200) || null,
        updatedAt: date(number(row.updated_at_ms, number(row.updated_at) * 1000)), archived,
        state: turnStates.get(id)?.status ?? 'unknown', stateSource: 'persisted', latestTurn: turnStates.get(id) ?? null,
        capabilities: { read: true, send: false, interrupt: false },
      };
      const owner = projectMap.get(projectId);
      const assigned = owner?.source === 'codex-project' ? owner.nativeProjectId ?? owner.id : '';
      // While desktop assignments and the native index disagree, either
      // project may restrict linking. A shared cwd is not an identity.
      if (assigned || nativeProject) threadProjects.set(session,
        assigned && nativeProject && assigned !== nativeProject ? [assigned, nativeProject] : [assigned || nativeProject]);
      records.push({ session, projectId, pinned: row.is_pinned === 1 || pinnedIds.has(id) || pinnedSectionIds.has(string(row.thread_section_id)), sectionId: threadSections.get(id) ?? nativeSectionAliases.get(string(row.thread_section_id)) ?? string(row.thread_section_id), position: number(row.section_position, Number.MAX_SAFE_INTEGER) });
    }
    const query = options.search?.trim().slice(0, 200).toLocaleLowerCase() ?? '';
    const matching = records.filter(({ session, projectId }) => !query || [session.title, session.cwd, projectMap.get(projectId)?.name ?? ''].some(value => value.toLocaleLowerCase().includes(query)));
    for (const record of matching) {
      const { session, projectId, sectionId } = record;
      if (record.pinned) pinned.threads.push(session);
      else if (customSections.has(sectionId)) customSections.get(sectionId)!.threads.push(session);
      else if (projectId && (preferences.grouping === 'project' || pinnedProjects.has(projectId) || projectSections.has(projectId))) projectMap.get(projectId)!.threads.push(session);
      else threadsSection.threads.push(session);
    }

    const chatOrder = strings(atoms['unified-sidebar-chat-order-v1']).flatMap(value => itemId(value, 'thread') ?? []);
    const projectChatOrders = object(state['sidebar-project-thread-orders']);
    const projectOrder = [...new Set([...strings(atoms['unified-sidebar-project-order-v1']).flatMap(value => itemId(value, 'project') ?? []), ...strings(state['project-order']), ...[...projectMap.values()].sort((a, b) => a.order - b.order).map(project => project.id)].map(id => aliases.get(id) ?? id))];
    for (const project of projectMap.values()) {
      project.count = project.threads.length;
      project.threads = preferences.chatSort === 'manual' ? ordered(project.threads, strings(projectChatOrders[project.id]).map(value => itemId(value, 'thread')).filter((id): id is string => id !== null), session => session.id, recent) : project.threads.sort(recent);
      if (query && !project.threads.length) continue;
      if (project.source === 'workspace-fallback' && !project.threads.length) continue;
      const target = pinnedProjects.has(project.id) ? pinned : customSections.get(projectSections.get(project.id) ?? '') ?? projectsSection;
      if (preferences.grouping === 'project' || target !== projectsSection) target.projects.push(project);
    }
    const pinnedOrder = [...strings(atoms['unified-sidebar-pinned-order-v1']), ...strings(atoms['app-server-pinned-thread-order-v1']), ...strings(state['pinned-thread-ids'])];
    const recordPositions = new Map(records.map(record => [record.session.id, record.position]));
    const sections = [pinned, ...customSections.values(), projectsSection, threadsSection];
    for (const section of sections) {
      const keys = section.kind === 'pinned' ? pinnedOrder : section.kind === 'custom' ? sectionItems.get(section.id) ?? [] : chatOrder;
      const manual = section.kind === 'pinned' ? preferences.pinnedSort === 'manual' : section.kind === 'custom' || preferences.chatSort === 'manual';
      const nativeOrder = (a: SessionSummary, b: SessionSummary) => (recordPositions.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (recordPositions.get(b.id) ?? Number.MAX_SAFE_INTEGER) || recent(a, b);
      section.threads = manual ? ordered(section.threads, keys.flatMap(value => itemId(value, 'thread') ?? []), session => session.id, nativeOrder) : section.threads.sort(recent);
      const projectKeys = section.kind === 'pinned' || section.kind === 'custom' ? keys.flatMap(value => itemId(value, 'project') ?? []) : projectOrder;
      const byProjectRecency = (a: CodexSidebarProject, b: CodexSidebarProject) => {
        const timestamp = (project: CodexSidebarProject) => project.threads.reduce((max, session) => session.updatedAt > max ? session.updatedAt : max, '');
        return timestamp(b).localeCompare(timestamp(a)) || projectOrder.indexOf(a.id) - projectOrder.indexOf(b.id) || a.name.localeCompare(b.name);
      };
      section.projects = preferences.projectSort === 'manual' || section.kind === 'custom' || section.kind === 'pinned'
        ? ordered(section.projects, projectKeys, project => project.id, byProjectRecency)
        : section.projects.sort(byProjectRecency);
    }
    const sorted = ordered(sections.filter(section => section.projects.length || section.threads.length || section.kind === 'custom'), strings(custom.state.sectionOrder).map(id => id === 'chats' ? 'threads' : id), section => section.id, () => 0);
    // Project.order is internal; return an explicit metadata-only projection.
    for (const section of sorted) section.projects = section.projects.map(({ id, nativeProjectId, name, rootPaths, threads, count, source }) => ({ id, ...(nativeProjectId?{nativeProjectId}:{}), name, rootPaths, threads, count, source }));
    const localSource = hasSavedProjects && (available || index.projects.length > 0);
    const partial = index.total > MAX_THREADS || custom.ambiguous;
    const note = [localSource ? '读取 Codex 本机保存的项目、分类和会话归属。' : '原应用分类暂不可读，按完整工作目录显示备用分组。',
      fallbackCount && !localSource ? '备用分组不会改动原应用的项目归属。' : '',
      custom.ambiguous ? '存在多个账号的分类配置，无法确认当前账号；未合并这些自定义分类。' : '',
      index.total > MAX_THREADS ? `原始索引总数为 ${index.total} 条（含归档及子代理，尚未应用筛选）；只检查最近 ${MAX_THREADS} 条元数据，当前筛选结果 ${matching.length} 条。` : '',
    ].filter(Boolean).join(' ');
    return { sections: sorted, preferences, total: index.total > MAX_THREADS ? index.total : matching.length, loaded: matching.length, partial, observedAt, source: localSource ? 'codex-local-state' : 'workspace-fallback', note };
  }
}
