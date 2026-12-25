import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { listenSidecar } from '../src/server/antigravity-sidecar';
import { HostAntigravity } from '../src/server/antigravity-runtime';
import { AppWorkspaceService } from '../src/server/app-workspace-service';
import { WorkspaceStore } from '../src/server/agent-workspace';
import { CodexImages } from '../src/server/codex-images';
import { Store } from '../src/server/store';
import { UwDocuments } from '../src/server/uw/documents';
import { SessionFileInputs } from '../src/server/uw/session-file-inputs';
import { SessionFileStore } from '../src/server/uw/session-files';
import { AntigravityAdapter, localWorkspacePath } from '../src/server/adapters/antigravity';
import { activitySummary, conversationDisplayEntries } from '../src/shared/conversation';
import { applyWorkspaceDirectoryUpdate } from '../src/shared/workspace-directory-live';
import { SessionAttentionStore } from '../src/client/session-attention';

const cleanup: Array<() => void> = [];
afterEach(() => { for (const fn of cleanup.splice(0)) fn(); });

const prompt = {
  step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE',
  created_at: '2026-11-20T12:00:00Z', content: '<USER_REQUEST>Hello</USER_REQUEST>\n<ADDITIONAL_METADATA>private</ADDITIONAL_METADATA>',
};
const reply = {
  step_index: 2, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE',
  created_at: '2026-11-20T12:00:01Z', content: '你好', thinking: 'private', tool_calls: [{ args: 'private' }],
};
const finalReply = { ...reply, tool_calls: [] };
const lines = (...rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

function fixture() {
  const home = realpathSync(mkdtempSync(join(process.platform === 'darwin' ? '/private/tmp' : tmpdir(), 'cloustra-anti-')));
  const root = join(home, '.gemini', 'antigravity');
  const cwd = join(home, '中文 workspace #1');
  mkdirSync(root, { recursive: true });
  mkdirSync(cwd);
  const uri = pathToFileURL(cwd).href;
  const path = join(root, 'conversation_summaries.db');
  const db = new DatabaseSync(path);
  cleanup.push(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY,title TEXT,workspace_uris TEXT,' +
    'source TEXT,status TEXT,last_modified_time DATETIME,step_count INTEGER,parent_conversation_id TEXT,nesting_depth INTEGER,killed NUMERIC)');
  const transcript = (id: string) => join(root, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  function add(text = lines(prompt, reply), workspace = JSON.stringify([uri])) {
    const id = randomUUID();
    db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, '原始标题', workspace, '', 'CASCADE_RUN_STATUS_IDLE', '2026-11-20 12:00:01', 3, '', 0, 0);
    mkdirSync(dirname(transcript(id)), { recursive: true });
    writeFileSync(transcript(id), text);
    return id;
  }
  return { adapter: new AntigravityAdapter(home), add, db, path, home, cwd, root, uri, transcript };
}

it('opens only the existing desktop catalog and never creates a database or loads a CLI fallback', () => {
  const { adapter, db, home } = fixture();
  expect(adapter.desktopCatalogAvailable()).toBe(true);
  expect(adapter.importSessions()).toEqual([]);
  db.exec('ALTER TABLE conversation_summaries DROP COLUMN parent_conversation_id');
  expect(adapter.desktopCatalogAvailable()).toBe(false);
  const missing = join(home, 'missing');
  expect(new AntigravityAdapter(missing).importSessions()).toEqual([]);
  expect(existsSync(missing)).toBe(false);
});

it('reserves every existing ID even for filtered rows and rejects uncertain catalog probes', () => {
  const { adapter, db, add, home } = fixture();
  const fresh = randomUUID();
  const before = adapter.desktopIds();
  expect(before).toEqual(new Set());
  expect(adapter.desktopIdExists(fresh)).toBe(false);
  expect(adapter.desktopIdExists('')).toBe(true);
  expect(adapter.desktopIdExists('../invalid')).toBe(true);
  const old = add();
  expect(before?.has(old)).toBe(false);
  expect(adapter.desktopIdExists(old)).toBe(true);
  db.prepare("UPDATE conversation_summaries SET source='CLI',killed=1,conversation_id=upper(?)").run(old);
  expect(adapter.importSessions()).toEqual([]);
  expect(adapter.desktopIdExists(old)).toBe(true);
  expect(adapter.desktopIds()).toEqual(new Set([old]));
  expect(new AntigravityAdapter(join(home, 'missing')).desktopIdExists(fresh)).toBe(true);
  expect(new AntigravityAdapter(join(home, 'missing')).desktopIds()).toBeNull();
  db.exec('ALTER TABLE conversation_summaries DROP COLUMN workspace_uris');
  expect(adapter.desktopIdExists(fresh)).toBe(true);
  expect(adapter.desktopIds()).toBeNull();
});

it('tracks the highest raw step and desktop activity, retaining only ordered, final dialogue', () => {
  const { adapter, db, add, cwd, home, transcript } = fixture();
  const id = add(lines(prompt, { ...reply, step_index: 9, type: 'TOOL', content: 'private' }, reply,
    { ...reply, step_index: 7, status: 'ACTIVE', content: 'private' }));
  const turn = () => adapter.desktopTurn(id, cwd);
  expect(turn()).toEqual({
    snapshot: adapter.desktopSnapshot(id, cwd), active: false, lastStep: 9,
    items: [
      expect.objectContaining({ id: id + ':0', role: 'user', text: 'Hello' }),
      expect.objectContaining({ id: id + ':2', role: 'assistant', text: '你好' }),
    ],
  });
  expect(JSON.stringify(turn())).not.toContain('private');
  expect(adapter.desktopTurn(randomUUID(), cwd)).toBeNull();
  expect(adapter.desktopTurn('', cwd)).toBeNull();
  expect(adapter.desktopTurn(id, home)).toBeNull();
  for (const status of ['RUNNING', 'active', 'CASCADE_RUN_STATUS_RUNNING', 'COMPLETED']) {
    db.prepare('UPDATE conversation_summaries SET status=?').run(status);
    expect(turn()?.active).toBe(status !== 'COMPLETED');
  }
  appendFileSync(transcript(id), lines({ ...reply, step_index: 13, status: 'ACTIVE' }, { ...reply, status: 'CLEARED' }));
  expect(turn()).toMatchObject({ lastStep: 13, items: [{ role: 'user' }] });
  db.exec("UPDATE conversation_summaries SET status='ARCHIVED'");
  expect(turn()).toBeNull();
});

it.each(['CORTEX_TRAJECTORY_SOURCE_AGENT_API', 'AGENT_API'])('requires a prior verified binding for %s', source => {
  const { adapter, db, add, cwd, home } = fixture();
  const id = add();
  db.prepare('UPDATE conversation_summaries SET source=?').run(source);
  expect(adapter.desktopIdExists(id)).toBe(true);
  expect(adapter.desktopIds()).toEqual(new Set([id]));
  expect(adapter.desktopTurn(id, cwd)).toBeNull();
  expect(adapter.desktopTurn(id, home, true)).toBeNull();
  expect(adapter.desktopTurn(randomUUID(), cwd, true)).toBeNull();
  const turn = adapter.desktopTurn(id, cwd, true);
  expect(turn).toMatchObject({ lastStep: 2, active: false });
  expect(adapter.desktopSnapshot(id, cwd, true)).toEqual(turn?.snapshot);
  expect(adapter.history(id, cwd, 10, true).items).toEqual(turn?.items);
  expect(adapter.desktopSnapshot(id, cwd)).toBeNull();
  expect(adapter.history(id, cwd, 10).items).toEqual([]);
  expect(adapter.hasDesktopHistory()).toBe(false);
  expect(adapter.importSessions()).toEqual([]);
  expect(adapter.localSessions(cwd)).toEqual([]);
  db.exec("UPDATE conversation_summaries SET parent_conversation_id='another'");
  expect(adapter.desktopTurn(id, cwd, true)).toBeNull();
  db.exec("UPDATE conversation_summaries SET parent_conversation_id='',source='CORTEX_TRAJECTORY_SOURCE_CLI'");
  expect(adapter.desktopTurn(id, cwd, true)).toBeNull();
});

it('keeps partial history readable without trusting ambiguous step numbers for delivery', () => {
  const { adapter, add, cwd } = fixture();
  for (const text of [
    lines(prompt, finalReply, { ...reply, step_index: Number.MAX_SAFE_INTEGER + 1 }),
    'x'.repeat(8 * 1024 * 1024) + '\n' + lines(prompt, finalReply),
    lines(prompt, finalReply, { ...reply, step_index: 5, content: 'x'.repeat(1024 * 1024) }),
    lines(prompt, finalReply) + '{"step_index":3',
  ]) {
    const id = add(text);
    expect(adapter.history(id, cwd, 20)).toMatchObject({ coverage: 'partial', items: [{ role: 'user' }, { role: 'assistant' }] });
    expect(adapter.history(id, cwd, 20)).not.toHaveProperty('latestTurn');
    expect(adapter.desktopTurn(id, cwd)).toBeNull();
  }
  const id = add(lines(prompt, { ...finalReply, content: 'x'.repeat(33000) }));
  expect(adapter.desktopTurn(id, cwd)?.items[1]).toMatchObject({ readWarning: 'truncated', text: 'x'.repeat(32768) });
  expect(adapter.desktopTurn(id, cwd)?.finalReplyStep).toBe(2);
  expect(adapter.history(id, cwd, 20)).toMatchObject({coverage:'partial',latestTurn:{id:id+':2',ordinal:2,status:'completed'}});
});

it('projects the native user and final reply step, independent of page size and tool progress', () => {
  const { adapter, add, db, cwd, transcript } = fixture();
  const id = add(lines(prompt, finalReply, { ...prompt, step_index: 5 },
    { ...reply, step_index: 6, tool_calls: [{ name: 'run_command' }] }, { ...prompt, step_index: 4 }));
  const history = () => adapter.history(id, cwd, 1);
  for (const status of ['RUNNING', 'active', 'CASCADE_RUN_STATUS_RUNNING']) {
    db.prepare('UPDATE conversation_summaries SET status=?').run(status);
    expect(history().latestTurn).toEqual({ id: id + ':5', ordinal: 5, status: 'inProgress' });
  }
  appendFileSync(transcript(id), lines({ ...finalReply, step_index: 7, type: 'GENERIC' }, { ...finalReply, step_index: 8 }));
  expect(history().latestTurn?.status).toBe('inProgress');
  expect(adapter.desktopTurn(id, cwd)?.finalReplyStep).toBeUndefined();
  for (const status of ['IDLE', 'completed', 'CASCADE_RUN_STATUS_IDLE']) {
    db.prepare('UPDATE conversation_summaries SET status=?').run(status);
    expect(history().latestTurn).toEqual({ id: id + ':8', ordinal: 8, status: 'completed', completedAt: '2026-11-20T12:00:01.000Z' });
  }
  appendFileSync(transcript(id), lines({ ...finalReply, step_index: 8, status: 'CLEARED' }));
  expect(history()).not.toHaveProperty('latestTurn');
  expect(adapter.desktopTurn(id, cwd)?.finalReplyStep).toBeUndefined();
});

it('does not report a completed reply when the last raw step cannot confirm one', () => {
  const { adapter, add, cwd } = fixture();
  for (const text of [
    lines(finalReply), lines(prompt), lines(prompt, finalReply, { ...prompt, step_index: 3 }),
    lines(prompt, finalReply, { ...reply, step_index: 3, type: 'GENERIC' }),
    lines(prompt, finalReply, { ...finalReply, status: 'CLEARED' }),
    lines(prompt, { ...finalReply, status: 'ACTIVE' }), lines(prompt, { ...finalReply, status: 'ERROR' }),
    lines(prompt, { ...finalReply, error: { code: 'failed' } }),
    lines(prompt, { ...reply, tool_calls: [{ name: 'search_web' }] }), lines(prompt, reply),
    lines(prompt, { ...finalReply, truncated_fields: ['content','tool_calls'] }),
  ]) expect(adapter.history(add(text), cwd, 1)).not.toHaveProperty('latestTurn');
});

it('does not reuse a previous user ID when an active prompt is cleared, truncated or ambiguous', () => {
  const { adapter, add, cwd, db } = fixture();
  for (const text of [
    lines(finalReply), lines(prompt, finalReply, { ...prompt, step_index: 3, status: 'CLEARED' }),
    lines(prompt, finalReply, { ...prompt, step_index: 3, truncated_fields: ['content'] }),
    lines(prompt, finalReply) + 'bad\n',
  ]) {
    const id = add(text);
    db.prepare("UPDATE conversation_summaries SET status='RUNNING' WHERE conversation_id=?").run(id);
    expect(adapter.history(id, cwd, 1)).not.toHaveProperty('latestTurn');
  }
});

it('distinguishes a readable empty catalog from a missing host without enabling writes', async () => {
  const {home, add} = fixture();
  const host = new HostAntigravity(home);
  expect(await new HostAntigravity(join(home, 'missing')).connection()).toEqual({state:'unavailable',models:[]});
  expect(await host.connection()).toMatchObject({state:'unavailable',desktop:'history',hasHistory:false});
  expect(host.writable()).toBe(false);
  add(lines(prompt, reply));
  expect(await host.connection()).toMatchObject({state:'unavailable',desktop:'history',hasHistory:true});
  expect(host.writable()).toBe(false);
});

it('keeps native IDs and returns only final visible user and model text in step order', () => {
  const { adapter, add, cwd, path, transcript } = fixture();
  const id = add(lines(prompt, { ...prompt, step_index: 1, source: 'USER_IMPLICIT', content: 'private' }, reply,
    { ...reply, step_index: 3, type: 'GENERIC', content: 'private' },
    { ...reply, step_index: 4, type: 'SYSTEM_MESSAGE', content: 'private' },
    { ...reply, step_index: 5, status: 'ACTIVE', content: 'private' }));
  const before = [readFileSync(path), readFileSync(transcript(id))];
  expect(adapter.importSessions()).toEqual([{ id, title: '原始标题', cwd }]);
  expect(adapter.localSessions(cwd)).toEqual([{ id, title: '原始标题' }]);
  const history = adapter.history(id, cwd, 200);
  expect(history).toMatchObject({ totalItems: 2, coverage: 'visible', items: [
    { role: 'user', kind: 'text', text: 'Hello', timestamp: '2026-11-20T12:00:00.000Z' },
    { role: 'assistant', kind: 'text', text: '你好', timestamp: '2026-11-20T12:00:01.000Z' },
  ] });
  expect(JSON.stringify(history)).not.toContain('private');
  expect(adapter.history(id, cwd, 1)).toMatchObject({ totalItems: 2, coverage: 'partial', items: [history.items[1]] });
  expect([readFileSync(path), readFileSync(transcript(id))]).toEqual(before);
});

it('folds verified tool calls without exposing private fields or counting tools as replies', () => {
  const { adapter, add, cwd } = fixture();
  const action = { ...reply, content: undefined, tool_calls: [
    { name: 'run_command', args: 'private' }, { name: 'run_command', args: 'private' },
  ] };
  const result = { ...reply, type: 'GENERIC', content: 'private' };
  const id = add(lines(
    prompt, action, { ...result, step_index: 4 }, { ...result, step_index: 3 },
    { ...action, step_index: 5 }, { ...result, step_index: 6, status: 'ERROR' },
    { ...result, step_index: 7, status: 'ERROR' }, { ...reply, step_index: 8 },
  ));
  const history = adapter.history(id, cwd, 100);
  expect(history).toMatchObject({ coverage: 'visible', totalItems: 6 });
  const entries = conversationDisplayEntries(history.items);
  expect(entries.map(entry => entry.type)).toEqual(['message', 'activity', 'message']);
  const calls = history.items.filter(item => item.role === 'tool');
  expect(activitySummary(calls)).toMatchObject({ count: 4, failed: 2, running: false });
  expect(calls.map(item => item.kind)).toEqual(Array(4).fill('commandExecution'));
  expect(calls.map(item => item.activityStatus)).toEqual(['completed', 'completed', 'failed', 'failed']);
  expect(new Set(history.items.map(item => item.id)).size).toBe(6);
  expect(JSON.stringify(history)).not.toContain('private');
  expect(adapter.history(id, cwd, 2).items).toEqual(history.items.slice(-2));
  expect(adapter.desktopTurn(id, cwd)).toMatchObject({ lastStep: 8, items: [{ text: 'Hello' }, { text: '你好' }] });
});

it('never displays orphan results or carries uncertain tool outcomes across edits and turns', () => {
  const { adapter, add, cwd, transcript } = fixture();
  const action = { ...reply, content: '', tool_calls: [{ name: 'search_web' }, { name: 'private' }] };
  const result = { ...reply, type: 'GENERIC', content: 'private', status: 'ERROR' };
  const id = add(lines(prompt, { ...result, step_index: 1 }, action,
    { ...result, step_index: 3 }, { ...result, step_index: 4, status: 'DONE' },
    { ...reply, step_index: 5, status: 'ACTIVE', content: 'private' }));
  const history = () => adapter.history(id, cwd, 100);
  const calls = history().items.slice(1);
  expect(calls.map(item => item.kind)).toEqual(['webSearch', 'dynamicToolCall']);
  expect(calls.every(item => !item.activityStatus)).toBe(true);
  expect(JSON.stringify(history())).not.toContain('private');
  appendFileSync(transcript(id), lines({ ...action, status: 'CLEARED' }));
  expect(history().items).toMatchObject([{ role: 'user' }]);
});

it('requires one canonical local file URI, a top-level live desktop record and a real transcript', () => {
  const { adapter, add, db, uri, home, cwd, transcript } = fixture();
  const good = add();
  for (const invalid of ['[]', 'bad', JSON.stringify([uri, uri]), JSON.stringify([uri, 'ssh://host/other']),
    JSON.stringify(['file://host/share']), JSON.stringify(['vscode-remote://ssh-remote/other']),
    JSON.stringify([uri + '?other']), JSON.stringify([uri + '/child/..']), JSON.stringify([uri + '/missing'])]) {
    add(undefined, invalid);
  }
  for (const change of ["parent_conversation_id='parent'", 'nesting_depth=1', 'killed=1',
    "source='CORTEX_TRAJECTORY_SOURCE_CLI'", "source='REMOTE'", "status='ARCHIVED'", "status='DELETED'",
    'step_count=0', "conversation_id='../escape'"]) {
    db.prepare('UPDATE conversation_summaries SET ' + change + ' WHERE conversation_id=?').run(add());
  }
  rmSync(transcript(add()));
  add('not-json\n');
  add(lines(reply));
  add(lines({ ...prompt, status: 'CLEARED' }));
  add(lines({ ...prompt, type: 'GENERIC' }));
  expect(adapter.importSessions().map(row => row.id)).toEqual([good]);
  expect(adapter.localSessions(home)).toEqual([]);
  expect(adapter.desktopSnapshot(good, home)).toBeNull();
  expect(adapter.history(good, home, 100)).toMatchObject({ items: [], totalItems: null, coverage: 'unknown' });
  expect(adapter.history('../escape', cwd, 100).items).toEqual([]);
});

it('matches a multi-folder desktop conversation only by an exact authorized directory, never by position or global import',()=>{
 const {adapter,add,home,cwd,uri,root,db}=fixture();
 const parent=pathToFileURL(home).href;
 const id=add(undefined,JSON.stringify([parent,uri]));
 expect(adapter.importSessions()).toEqual([]);
 expect(adapter.hasDesktopHistory()).toBe(false);
 expect(adapter.localSessions(cwd)).toEqual([{id,title:'原始标题'}]);
 expect(adapter.localSessions(root)).toEqual([]);
 expect(adapter.desktopTurn(id,root)).toBeNull();
 expect(adapter.desktopTurn(id,cwd)).toMatchObject({lastStep:2});
 expect(adapter.history(id,cwd,20)).toMatchObject({coverage:'visible',totalItems:2});
 const original=adapter.desktopSnapshot(id,cwd);
 expect(original).toBeTruthy();
 db.prepare('UPDATE conversation_summaries SET workspace_uris=?').run(JSON.stringify([uri,parent]));
 expect(adapter.desktopSnapshot(id,cwd)).toBeTruthy();
 expect(adapter.desktopSnapshot(id,cwd)).not.toBe(original);
 expect(adapter.importSessions()).toEqual([]);
});

it('refuses malformed, duplicate, remote, unavailable and aliased companion folders, even with a valid match',()=>{
 const {adapter,add,home,cwd,uri,db}=fixture();
 const parent=pathToFileURL(home).href;
 const id=add();
 const invalid:unknown[][]=[[uri,uri],[uri,uri.replace('workspace','%77orkspace')],[parent,uri,parent],
  [null,uri],[uri,'ssh://remote/project'],[uri,'file://example/share'],[uri,uri+'/%2e%2e'],[uri,parent+'/%0A'],
  [uri,parent+'/missing'],[uri,parent+'?query'],[uri,parent+'%2Fother'],[uri,uri+'/']];
 if(process.platform!=='win32'){
  const alias=join(home,'alias');
  symlinkSync(cwd,alias);
  invalid.push([uri,pathToFileURL(alias).href]);
 }
 for(const uris of invalid){
  db.prepare('UPDATE conversation_summaries SET workspace_uris=?').run(JSON.stringify(uris));
  expect(adapter.desktopTurn(id,cwd,true)).toBeNull();
  expect(adapter.history(id,cwd,20,true).items).toEqual([]);
  expect(adapter.localSessions(cwd)).toEqual([]);
 }
});

it('rechecks ownership, ignores other sessions and invalidates the snapshot when only the transcript changes', () => {
  const { adapter, add, db, cwd, home, transcript } = fixture();
  const id = add();
  const snapshot = () => adapter.desktopSnapshot(id, cwd);
  const initial = snapshot();
  expect(initial).toMatch(/^[a-f0-9]{64}$/);
  add();
  expect(snapshot()).toBe(initial);
  appendFileSync(transcript(id), lines({ ...prompt, step_index: 3, content: 'Another message' }));
  expect(snapshot()).not.toBe(initial);
  expect(adapter.history(id, cwd, 1).items[0]?.text).toBe('Another message');
  db.prepare('UPDATE conversation_summaries SET workspace_uris=? WHERE conversation_id=?')
    .run(JSON.stringify([pathToFileURL(home).href]), id);
  expect(snapshot()).toBeNull();
  expect(adapter.history(id, cwd, 10).items).toEqual([]);
});

it('skips unsupported text and interrupted writes, and never resurrects cleared steps', () => {
  const { adapter, add, cwd } = fixture();
  const id = add(lines(prompt, reply, { ...reply, status: 'CLEARED', content: 'private' },
    { ...prompt, step_index: 3, content: '<USER_REQUEST>private' },
    { ...reply, step_index: 4, content: ['private'] }) + '{"type":');
  const result = adapter.history(id, cwd, 50);
  expect(result).toMatchObject({ coverage: 'partial', items: [{ role: 'user', text: 'Hello' }] });
  expect(JSON.stringify(result)).not.toContain('private');
});

it.skipIf(process.platform === 'win32')('refuses symlinked workspaces, logs, ancestor directories and catalogs', () => {
  const { adapter, add, db, cwd, path, root, home, transcript } = fixture();
  const alias = join(home, 'alias');
  symlinkSync(cwd, alias);
  add(undefined, JSON.stringify([pathToFileURL(alias).href]));
  const link = add(), folder = add();
  for (const original of [transcript(link), dirname(transcript(folder))]) {
    renameSync(original, original + '.outside');
    symlinkSync(original + '.outside', original);
  }
  expect(adapter.localSessions(cwd)).toEqual([]);
  expect(adapter.importSessions()).toEqual([]);
  expect(adapter.history(link, cwd, 10).items).toEqual([]);
  db.exec('PRAGMA query_only=ON');
  const other = join(root, 'actual.db');
  renameSync(path, other);
  symlinkSync(other, path);
  expect(adapter.desktopCatalogAvailable()).toBe(false);
});

it('does not mix app, CLI, archived or foreign records with matching directories', () => {
  const { adapter, db, add, root, cwd } = fixture();
  const good = add();
  const mirrored = add();
  const archived = add();
  const badCount = add();
  db.exec("ALTER TABLE conversation_summaries ADD COLUMN app_data_dir TEXT DEFAULT 'antigravity';" +
    'ALTER TABLE conversation_summaries ADD COLUMN archived INTEGER DEFAULT 0;');
  db.prepare("UPDATE conversation_summaries SET app_data_dir=?,source='CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT' WHERE conversation_id=?")
    .run(root, good);
  db.prepare("UPDATE conversation_summaries SET app_data_dir='antigravity-cli' WHERE conversation_id=?").run(mirrored);
  db.prepare('UPDATE conversation_summaries SET archived=1 WHERE conversation_id=?').run(archived);
  db.prepare("UPDATE conversation_summaries SET step_count='invalid' WHERE conversation_id=?").run(badCount);
  expect(adapter.localSessions(cwd).map(item => item.id)).toEqual([good]);
  expect(adapter.history(mirrored, cwd, 20).items).toEqual([]);
});

it('fails closed on mismatched conversation IDs and refreshes a new complete line after a short write', () => {
  const { adapter, add, cwd, transcript } = fixture();
  const foreign = add(lines({ ...prompt, conversationId: randomUUID() }, reply));
  expect(adapter.desktopSnapshot(foreign, cwd)).toBeNull();
  expect(adapter.desktopTurn(foreign, cwd, true)).toBeNull();
  const data = lines(reply);
  const id = add(lines(prompt) + data.slice(0, 30));
  const snapshot = adapter.desktopSnapshot(id, cwd);
  expect(adapter.desktopTurn(id, cwd)).toBeNull();
  expect(adapter.history(id, cwd, 10)).toMatchObject({ coverage: 'partial', items: [{ text: 'Hello' }] });
  appendFileSync(transcript(id), data.slice(30));
  expect(adapter.desktopTurn(id, cwd)).toMatchObject({ lastStep: 2 });
  expect(adapter.desktopSnapshot(id, cwd)).not.toBe(snapshot);
  expect(adapter.history(id, cwd, 10)).toMatchObject({ coverage: 'visible', totalItems: 2 });
});

it.each([
  ['darwin', 'file:///Users/example/Work%20Files', '/Users/example/Work Files'],
  ['linux', 'file:///home/example/%E7%AC%94%E8%AE%B0', '/home/example/笔记'],
  ['win32', 'file:///C:/Users/Owner/Work%20Files', 'C:\\Users\\Owner\\Work Files'],
  ['win32', 'file://server/share/agent', null],
  ['win32', 'file:///C:/project/other%3Afile', null],
  ['linux', 'file:///C:/Users/Owner', null],
] as const)('resolves only a local %s desktop workspace from %s', (platform,uri,expected)=>{
 expect(localWorkspacePath(JSON.stringify([uri]),platform)).toBe(expected);
});

it('binds the original desktop id as history, observes updates, and rejects creation and delivery',async()=>{
 const {home,cwd,add,transcript}=fixture(),source=add();
 const host=new HostAntigravity(home),store=new WorkspaceStore(join(home,'room.db'));
 const project=store.importProject('fixture','Office',[cwd]);
 const service=new AppWorkspaceService({store,antigravity:host,roomDataDir:home,read:async()=>{throw Error('Unexpected Codex fallback');}});
 const controller=new AbortController();
 try{
  expect(await service.connection('antigravity')).toMatchObject({state:'unavailable',desktop:'history'});
  const input={projectId:project.id,title:'Imported',agent:'antigravity',requestId:randomUUID()};
  await expect(service.createSession({...input,requestId:randomUUID()})).rejects.toMatchObject({status:409});
  const {session,connected}=await service.createSession({...input,sourceSessionId:source});
  expect(connected).toBe(false);
  expect(store.desktopBinding(session.id,'antigravity').id).toBe(source);
  expect(()=>store.desktopBinding(session.id,'zcode')).toThrow();
  const detail=await service.read(session.id,100);
  expect(detail.session.capabilities).toMatchObject({read:true,send:false,interrupt:false});
  expect(detail.items.map(item=>item.text)).toEqual(['Hello','你好']);
  await expect(service.sendManaged('antigravity',session.id,{text:'do not send'})).rejects.toMatchObject({status:409});
  let changes=0;
  host.observe(source,cwd,()=>changes++,controller.signal);
  appendFileSync(transcript(source),lines({...prompt,step_index:3,content:'next'}));
  await vi.waitFor(()=>expect(changes).toBe(1),{timeout:5000,interval:100});
  controller.abort();
  expect((await service.read(session.id,100)).items.at(-1)?.text).toBe('next');
  expect(store.directory().sessions).toHaveLength(1);
 }finally{controller.abort();service.closeDeliveries();store.close();}
});

it('reports desktop tool progress on the room ID until that desktop task settles',async()=>{
 const {home,cwd,add,db,transcript}=fixture(),source=add(lines(prompt));
 const host=new HostAntigravity(home),store=new WorkspaceStore(join(home,'room.db'));
 const project=store.importProject('fixture','Office',[cwd]);
 const service:AppWorkspaceService=new AppWorkspaceService({store,antigravity:host,roomDataDir:home,onChange:()=>service.invalidateLiveDirectory(),
  read:async()=>{throw Error('Unexpected Codex fallback');}});
 try{
  const {session}=await service.createSession({projectId:project.id,title:'Imported',agent:'antigravity',requestId:randomUUID(),sourceSessionId:source});
  const read=()=>service.read(session.id,100);
  let directory=await service.list('live');
  const summary=async()=>{
   const update=await service.readDirectoryUpdate(directory.liveCursor!);
   expect(update.type).toBe('delta');
   directory=applyWorkspaceDirectoryUpdate(directory,update)!;
   const current=directory.sessions.find(row=>row.id===session.id)?.summary;
   expect(current).toEqual((await service.list()).sessions.find(row=>row.id===session.id)?.summary);
   return current;
  };
  db.exec("UPDATE conversation_summaries SET status='RUNNING'");
  const active=await read(),input={id:source+':0',ordinal:0,status:'inProgress'};
  expect(active).toMatchObject({latestTurn:input,session:{state:'running',latestTurn:input},nativeActivity:{threadId:session.id,turnId:null,phase:'working'}});
  expect(await summary()).toMatchObject({state:'running',latestTurn:input});
  appendFileSync(transcript(source),lines({...reply,content:undefined,tool_calls:[{name:'run_command',args:'private'}]}));
  const executing=await read();
  expect(executing).toMatchObject({nativeActivity:{threadId:session.id,phase:'executing'},session:{capabilities:{send:false,interrupt:false}}});
  expect(executing.session.capabilities.steerTarget).toBeUndefined();
  const tool=executing.items.at(-1)!;
  expect(tool).toMatchObject({role:'tool',kind:'commandExecution',activityStatus:'inProgress'});
  expect((await read()).items.at(-1)).toEqual(tool);
  const baseline=await service.sync(session.id,100);
  expect(await service.sync(session.id,100,baseline.cursor)).toMatchObject({type:'unchanged'});
  expect((await service.readDirectoryUpdate(directory.liveCursor!)).type).toBe('unchanged');
  expect(new AntigravityAdapter(home).desktopTurn(source,cwd)?.items).toMatchObject([{role:'user'}]);
  appendFileSync(transcript(source),lines({...reply,step_index:3,type:'GENERIC',status:'ERROR',content:'private'}));
  expect((await service.sync(session.id,100,baseline.cursor)).type).not.toBe('unchanged');
  const after=await read();
  expect(after.items.at(-1)).toMatchObject({id:tool.id,activityStatus:'failed'});
  expect(after.nativeActivity?.phase).toBe('working');
  expect(JSON.stringify([after.items,after.nativeActivity])).not.toContain('private');
  expect(after).not.toHaveProperty('desktopActivity');
  appendFileSync(transcript(source),lines({...finalReply,step_index:4}));
  db.exec("UPDATE conversation_summaries SET status='IDLE'");
  const done=await read(),completed={id:source+':4',ordinal:4,status:'completed',completedAt:'2026-11-20T12:00:01.000Z'};
  expect(done.nativeActivity).toBeFalsy();
  expect(done.session.state).not.toBe('running');
  expect(done).toMatchObject({latestTurn:completed,session:{latestTurn:completed}});
  expect(await summary()).toMatchObject({state:done.session.state,latestTurn:completed});
 }finally{service.closeDeliveries();store.close();}
});

it.each(['complete','missing time','invalid time','shortened text'])('keeps imported history quiet and reports watched desktop replies after leaving the room (%s)',async mode=>{
 const {home,cwd,add,db,transcript}=fixture(),source=add(lines(prompt,finalReply));
 const store=new WorkspaceStore(join(home,'room.db')),project=store.importProject('fixture','Office',[cwd]);
 const service=new AppWorkspaceService({store,antigravity:new HostAntigravity(home),roomDataDir:home,
  read:async()=>{throw Error('Unexpected Codex fallback');}});
 const controller=new AbortController(),attention=new SessionAttentionStore({getItem:()=>null,setItem:()=>{}});
 vi.useFakeTimers();
 try{
  vi.setSystemTime(new Date('2026-11-20T12:01:00Z'));
  attention.observe([],new Date().toISOString());
  const {session}=await service.createSession({projectId:project.id,title:'Imported',agent:'antigravity',requestId:randomUUID(),sourceSessionId:source});
  const observe=async()=>{
   const directory=await service.list(),summary=directory.sessions.find(row=>row.id===session.id)!.summary!;
   attention.observe([summary],directory.observedAt);
   return summary;
  };
  const prior=await service.read(session.id,100);
  expect(prior.latestTurn).toMatchObject({id:source+':2',completedAt:'2026-11-20T12:00:01.000Z'});
  expect(attention.hasUnread(await observe())).toBe(false);
  service.watchManaged(session.id,controller.signal);
  appendFileSync(transcript(source),lines({...prompt,step_index:3,content:'Next question'}));
  db.exec("UPDATE conversation_summaries SET status='RUNNING'");
  await vi.advanceTimersByTimeAsync(2500);
  const active=await observe();
  expect(active.lastCompletedTurn).toEqual(prior.latestTurn);
  expect(attention.indicator(active)).toBe('running');
  controller.abort(); // the user switched rooms before the final reply
  db.exec("UPDATE conversation_summaries SET status='IDLE'");
  await vi.advanceTimersByTimeAsync(2500); // the index can settle before the final text is flushed
  expect(attention.indicator(await observe())).toBe('running');
  const created_at=mode==='missing time'?undefined:mode==='invalid time'?'unknown':new Date().toISOString();
  appendFileSync(transcript(source),lines({...finalReply,step_index:4,created_at,
   ...(mode==='shortened text'?{truncated_fields:['content']}:{})}));
  await vi.advanceTimersByTimeAsync(2500);
  const done=await observe();
  expect(done.latestTurn).toMatchObject({id:source+':4',status:'completed'});
  expect(attention.indicator(done)).toBe('unread');
  if(mode==='missing time'||mode==='invalid time'){
   expect(done.latestTurn).not.toHaveProperty('completedAt');
   const fresh=new SessionAttentionStore({getItem:()=>null,setItem:()=>{}});
   fresh.observe([],new Date().toISOString());
   fresh.observe([done],new Date().toISOString());
   expect(fresh.hasUnread(done)).toBe(false);
  }else expect(done.latestTurn?.completedAt).toBe(created_at);
  const detail=await service.read(session.id,100);
  expect(detail.latestTurn).toEqual(done.latestTurn);
  attention.markViewed(detail,true);
  expect(attention.hasUnread(await observe())).toBe(false);
 }finally{controller.abort();vi.useRealTimers();service.closeDeliveries();store.close();}
});

it.each([false,true])('creates once on first delivery and continues on the same Antigravity desktop ID through the shared driver (multiple folders: %s)',async multiple=>{
 const {home,cwd,uri,add,db,transcript}=fixture();
 const host=new HostAntigravity(home),store=new WorkspaceStore(join(home,'room.db'));
 const project=store.importProject('fixture','Office',[cwd]);
 const service=new AppWorkspaceService({store,antigravity:host,roomDataDir:home,read:async()=>{throw Error('Unexpected Codex fallback');}});
 const calls:string[]=[];
 let source='';
 const close=await listenSidecar(home,uri,async (command,expectedCwd)=>{
  calls.push(command.op);
  if(command.op==='metadata'){
   expect(expectedCwd).toBe(cwd);
   return {id:command.id,workspaceUri:uri};
  }
  if(command.op==='new'){
   expect(command.model).toBe('flash');
   source=add(lines({...prompt,content:command.text},{...finalReply,content:'one'}),multiple?JSON.stringify([pathToFileURL(home).href,uri]):undefined);
   db.prepare("UPDATE conversation_summaries SET source='AGENT_API' WHERE conversation_id=?").run(source);
  }else{
   expect(command.model).toBe('pro');
   expect(command.id).toBe(source);
   appendFileSync(transcript(command.id),lines({...prompt,step_index:3,content:command.text},{...finalReply,step_index:4,content:'two'}));
  }
  return {id:source};
 },()=>true);
 try{
  expect(await service.connection('antigravity')).toMatchObject({state:'ready',desktop:'shared',canCreate:true});
  const status=await service.connection('antigravity');
  expect(status.models.map(m=>m.id)).toEqual(['flash_lite','flash','pro']);
  expect(status.antigravityModels?.find(m=>m.id==='gemini-4-neon')?.reasoningLevels).toContain('xhigh');
  expect(status.antigravityImages).toBe(true);
  expect(host.canCreateIn(home)).toBe(false);
  const {session}=await service.createSession({projectId:project.id,title:'Chat',requestId:randomUUID(),agent:'antigravity',model:'flash'});
  expect((await service.read(session.id,100)).antigravityModel).toBe('flash');
  expect(calls).toEqual([]);
  for(const message of [{requestId:randomUUID(),text:'first'},{requestId:randomUUID(),text:'second',model:'pro'}]){
   await service.sendManaged('antigravity',session.id,message);
   await vi.waitFor(()=>expect(service.managedDeliveries(session.id,[message.requestId])[0]?.status).toBe('completed'),{timeout:2500});
   // Completion must reach the directory even when no one opens the chat.
   const ordinal=message.text==='first'?2:4;
   const summary=(await service.list('live')).sessions.find(row=>row.id===session.id)?.summary;
   expect(summary?.latestTurn).toEqual({id:source+':'+ordinal,ordinal,status:'completed',completedAt:'2026-11-20T12:00:01.000Z'});
   expect(summary?.capabilities).not.toHaveProperty('steerTarget');
   await service.sendManaged('antigravity',session.id,message);
   expect(store.desktopBinding(session.id,'antigravity')).toMatchObject({linked:true,id:source});
  }
  expect(calls).toEqual(['new','metadata','send']);
  expect((await service.read(session.id,100)).items.map(item=>item.text)).toEqual(['first','one','second','two']);
 }finally{close();service.closeDeliveries();store.close();}
});

it('waits for a final reply after a tool preamble and result, even when the desktop already reports idle',async()=>{
 const {home,cwd,uri,adapter,add,transcript}=fixture(),host=new HostAntigravity(home);
 let source='';
 const close=await listenSidecar(home,uri,async command=>{
  if(command.op!=='new')throw Error('Unexpected desktop request');
  source=add(lines({...prompt,content:command.text},{...reply,content:'Going to run a command',tool_calls:[{name:'run_command'}]}));
  return {id:source};
 },()=>true);
 try{
  await host.connection();
  const id=randomUUID();
  const result=await host.send(id,cwd,'Test tools',()=>{},{requestId:randomUUID(),workspaceId:id,linked:false});
  const finished=vi.fn();
  void result.finished.then(finished);
  await new Promise<void>(resolve=>setImmediate(resolve));
  expect(finished).not.toHaveBeenCalled();
  expect(adapter.desktopTurn(source,cwd)?.finalReplyStep).toBeUndefined();
  appendFileSync(transcript(source),lines({...reply,step_index:3,type:'GENERIC'}));
  expect(adapter.desktopTurn(source,cwd)?.finalReplyStep).toBeUndefined();
  expect(adapter.history(source,cwd,1)).not.toHaveProperty('latestTurn');
  appendFileSync(transcript(source),lines({...finalReply,step_index:4,created_at:undefined}));
  expect(adapter.desktopTurn(source,cwd)?.finalReplyStep).toBe(4);
  expect(adapter.history(source,cwd,1).latestTurn).toEqual({id:source+':4',ordinal:4,status:'completed'});
  await expect(result.finished).resolves.toBe(true);
 }finally{close();}
});

it.each([
 {replyTo:'the shared requests',status:'completed'},
 {replyTo:'an intervening desktop user',status:'delivery_unknown'},
])('steers a running Antigravity conversation once and records $status for a reply to $replyTo',async({status})=>{
 const {home,cwd,uri,add,db,transcript}=fixture();
 const store=new WorkspaceStore(join(home,'room.db')),project=store.importProject('fixture','Office',[cwd]);
 const service=new AppWorkspaceService({store,antigravity:new HostAntigravity(home),roomDataDir:home,
  read:async()=>{throw Error('Unexpected Codex fallback');}});
 const sent:{op:string;id:string;text:string}[]=[];
 let source='';
 const close=await listenSidecar(home,uri,async command=>{
  if(command.op==='metadata')return {id:command.id,workspaceUri:uri};
  if(command.op==='new'){
   source=add(lines({...prompt,content:command.text}));
   db.prepare("UPDATE conversation_summaries SET source='AGENT_API', status='RUNNING' WHERE conversation_id=?").run(source);
  }else appendFileSync(transcript(command.id),lines({...prompt,step_index:3,content:command.text}));
  const id=command.op==='new'?source:command.id;
  sent.push({op:command.op,id,text:command.text});
  return {id};
 },()=>true);
 try{
  await service.connection('antigravity');
  const {session}=await service.createSession({projectId:project.id,title:'Chat',requestId:randomUUID(),agent:'antigravity'});
  const read=()=>service.read(session.id,100);
  const first={requestId:randomUUID(),text:'整理云舱 M 空间的说明'};
  expect((await read()).session.capabilities.steerTarget).toBeUndefined();
  expect(await service.sendManaged('antigravity',session.id,first)).toMatchObject({...first,status:'accepted'});
  const running=await read();
  expect(running.session).toMatchObject({state:'running',capabilities:{send:false}});
  const {steerTarget}=running.session.capabilities;
  expect(steerTarget).toMatch(/^[a-f0-9]{64}$/);
  const summary=(await service.list('live')).sessions.find(row=>row.id===session.id)?.summary;
  expect(summary?.latestTurn).toEqual({id:source+':0',ordinal:0,status:'inProgress'});
  expect(summary?.capabilities).not.toHaveProperty('steerTarget');
  expect(store.getSession(session.id)?.summary?.capabilities).not.toHaveProperty('steerTarget');
  await expect(service.sendManaged('antigravity',session.id,{requestId:randomUUID(),text:'ordinary'})).rejects.toMatchObject({status:409});
  // A native tool advancing between reading and sending does not change the user step.
  appendFileSync(transcript(source),lines({...reply,content:undefined,tool_calls:[{name:'run_command'}]}));
  expect((await read()).session.capabilities.steerTarget).toBe(steerTarget);
  const extra={requestId:randomUUID(),text:'再加一个例子',steerTarget};
  const send=()=>service.sendManaged('antigravity',session.id,extra);
  const [accepted,replay]=await Promise.all([
   send(),send(),
   expect(service.sendManaged('antigravity',session.id,{...extra,requestId:randomUUID(),text:'competing'}))
    .rejects.toMatchObject({status:409}),
  ]);
  expect(accepted).toMatchObject({...extra,status:'accepted'});
  expect(replay).toEqual(accepted);
  const next=(await read()).session.capabilities.steerTarget;
  expect(next).toMatch(/^[a-f0-9]{64}$/);
  expect(next).not.toBe(steerTarget);
  await expect(service.sendManaged('antigravity',session.id,{...extra,requestId:randomUUID()})).rejects.toMatchObject({status:409});
  await expect(service.sendManaged('antigravity',session.id,{...extra,steerTarget:next})).rejects.toMatchObject({status:409});
  const receipts=()=>service.managedDeliveries(session.id).filter(row=>row.requestId===first.requestId||row.requestId===extra.requestId);
  expect(receipts().map(row=>row.status)).toEqual(['accepted','accepted']);
  expect(receipts().find(row=>row.requestId===extra.requestId)).toMatchObject({...extra,id:accepted.id});
  // Even identical text at an unconfirmed user step must not claim the prior receipts.
  if(status==='delivery_unknown')appendFileSync(transcript(source),lines({...prompt,step_index:4,content:extra.text}));
  appendFileSync(transcript(source),lines({...finalReply,step_index:5,content:'回复'}));
  db.prepare("UPDATE conversation_summaries SET status='IDLE' WHERE conversation_id=?").run(source);
  await vi.waitFor(()=>expect(receipts().map(row=>row.status)).toEqual([status,status]),{timeout:5000});
  expect((await read()).session.capabilities.steerTarget).toBeUndefined();
  expect(await send()).toMatchObject({...extra,id:accepted.id,status});
  expect(sent).toEqual([{op:'new',id:source,text:first.text},{op:'send',id:source,text:extra.text}]);
 }finally{close();service.closeDeliveries();store.close();}
},10000);

it('rejects Antigravity targets from another conversation or an earlier user step, including after returning to idle',async()=>{
 const {home,cwd,uri,add,db,transcript}=fixture();
 const source=add(lines(prompt)),other=add(lines(prompt));
 const outside=add(lines(prompt),JSON.stringify([pathToFileURL(home).href]));
 db.exec("UPDATE conversation_summaries SET status='ACTIVE'");
 const store=new WorkspaceStore(join(home,'room.db')),project=store.importProject('fixture','Office',[cwd]);
 const outsideProject=store.importProject('outside','Other folder',[home]);
 const service=new AppWorkspaceService({store,antigravity:new HostAntigravity(home),roomDataDir:home,
  read:async()=>{throw Error('Unexpected Codex fallback');}});
 const unexpected=vi.fn();
 const close=await listenSidecar(home,uri,async command=>{
  if(command.op==='metadata')return {id:command.id,workspaceUri:uri};
  unexpected(command);
  throw Error('Unexpected dispatch');
 },()=>true);
 try{
  await service.connection('antigravity');
  const link=async(sourceSessionId:string,projectId=project.id)=>(await service.createSession({projectId,title:'Imported',
   agent:'antigravity',requestId:randomUUID(),sourceSessionId})).session.id;
  const id=await link(source),another=await link(other),unauthorized=await link(outside,outsideProject.id);
  expect((await service.read(unauthorized,100)).session.capabilities.steerTarget).toBeUndefined();
  const target=async()=>(await service.read(id,100)).session.capabilities.steerTarget;
  const original=await target();
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  const steer=(room:string,steerTarget:string|undefined)=>service.sendManaged('antigravity',room,
   {requestId:randomUUID(),text:'补充',steerTarget});
  await expect(steer(unauthorized,original)).rejects.toMatchObject({status:409});
  await expect(steer(another,original)).rejects.toMatchObject({status:409});
  appendFileSync(transcript(source),lines({...prompt,step_index:1}));
  await expect(steer(id,original)).rejects.toMatchObject({status:409});
  const current=await target();
  expect(current).toMatch(/^[a-f0-9]{64}$/);
  expect(current).not.toBe(original);
  db.exec("UPDATE conversation_summaries SET status='IDLE'");
  await expect(steer(id,current)).rejects.toMatchObject({status:409});
  expect(await target()).toBeUndefined();
  expect(unexpected).not.toHaveBeenCalled();
 }finally{close();service.closeDeliveries();store.close();}
});

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');

it('cleans up image copies without sending if the complete prompt is too long or the native workspace no longer matches',async()=>{
 const {home,cwd,uri,add}=fixture(),id=add(),host=new HostAntigravity(home);
 const store=new Store(join(home,'uploads.sqlite')),images=new CodexImages({dataDir:home,store});
 const calls:string[]=[];
 const close=await listenSidecar(home,uri,async command=>{
  calls.push(command.op);
  return {id,workspaceUri:pathToFileURL(home).href};
 },()=>true);
 try{
  await host.connection();
  const upload=await images.save(png,'photo.png');
  const paths=await images.resolve([upload.id]);
  for(const text of ['x'.repeat(32768),'']){
   await expect(host.send(id,cwd,text,()=>{},{linked:true,requestId:randomUUID(),workspaceId:randomUUID(),images:paths}))
    .rejects.toMatchObject({delivery:'not-sent'});
   expect(readdirSync(cwd)).toEqual([]);
   expect(readFileSync(paths[0])).toEqual(png);
  }
  expect(calls).toEqual(['metadata']);
 }finally{close();store.close();}
});

it.each(['existing','new'])('delivers frozen images once to the %s desktop conversation and attributes only the confirmed step',async mode=>{
 const {home,cwd,uri,add,db,transcript}=fixture();
 const linked=mode==='existing',step=linked?3:0,text=linked?'看一下这张图。\n保留原文。':'';
 const original=linked?add():undefined;
 const store=new WorkspaceStore(join(home,'room.db')),uploads=new Store(join(home,'uploads.sqlite'));
 const project=store.importProject('fixture','Office',[cwd]);
 const files=new SessionFileStore({dataDir:home,assertThread:()=>{},readContext:async sessionId=>({sessionId,cwd,projectRoots:[cwd]})});
 const images=new CodexImages({dataDir:home,store:uploads,sessionFiles:files});
 const documents=new UwDocuments({directory:join(home,'docs'),sessionFiles:files});
 const inputs=new SessionFileInputs({dataDir:home,files,images,documents});
 const workspace=()=>new AppWorkspaceService({store,antigravity:new HostAntigravity(home),roomDataDir:home,
  resolveImages:inputs.resolveImages.bind(inputs),read:async()=>{throw Error('Unexpected Codex fallback');}});
 let service=workspace(),source=original??'',wire='';
 const calls:string[]=[];
 const close=await listenSidecar(home,uri,async command=>{
  calls.push(command.op==='new'?'new':command.op+':'+command.id);
  if(command.op==='metadata')return {id:command.id,workspaceUri:uri};
  wire=command.text;
  const row={...prompt,step_index:step,content:'<USER_REQUEST>'+wire+'</USER_REQUEST>'};
  if(command.op==='new'){
   source=add(lines(row));
   db.prepare("UPDATE conversation_summaries SET source='AGENT_API' WHERE conversation_id=?").run(source);
  }else appendFileSync(transcript(command.id),lines(row));
  db.prepare("UPDATE conversation_summaries SET status='RUNNING' WHERE conversation_id=?").run(source);
  return {id:source};
 },()=>true);
 try{
  await service.connection('antigravity');
  const {session}=await service.createSession({projectId:project.id,title:'Images',agent:'antigravity',
   requestId:randomUUID(),...(original?{sourceSessionId:original}:{})});
  const upload=await images.save(png,'private-name.png',{threadId:session.id,requestId:randomUUID()});
  const requestId=randomUUID();
  const {attachmentIds}=await inputs.prepare(session.id,{requestId:randomUUID(),messageRequestId:requestId,imageIds:[upload.id],documentIds:[]});
  expect(attachmentIds).not.toEqual([upload.id]);
  const primary=uploads.getAttachment(upload.id)!.path;
  writeFileSync(primary,'edited after preparation');
  const message={requestId,text,attachmentIds};
  const send=()=>service.sendManaged('antigravity',session.id,message);
  expect(await send()).toMatchObject({...message,status:'accepted'});
  expect(store.desktopBinding(session.id,'antigravity')).toMatchObject({linked:true,id:original??source});
  expect(calls).toEqual(linked?['metadata:'+original,'send:'+original]:['new']);
  expect(wire).toContain('图片查看工具');
  expect(wire).not.toContain(home);
  expect(wire).not.toContain('private-name');
  if(text)expect(wire.startsWith(text+'\n\n')).toBe(true);
  const relative=wire.split('\n').at(-1)!;
  expect(relative).toMatch(/^\.\/\.cloustra-images-[a-f0-9-]{36}\/image-1\.png$/);
  const staged=join(cwd,relative);
  expect(readFileSync(staged)).toEqual(png);
  expect(await send()).toMatchObject({status:'accepted'});
  appendFileSync(transcript(source),lines({...finalReply,step_index:step+1}));
  db.prepare("UPDATE conversation_summaries SET status='IDLE' WHERE conversation_id=?").run(source);
  await vi.waitFor(()=>expect(service.managedDeliveries(session.id,[requestId])[0]).toMatchObject({...message,status:'completed'}),{timeout:5000});
  expect(existsSync(dirname(staged))).toBe(false);
  expect(readFileSync(primary,'utf8')).toBe('edited after preparation');
  expect(readFileSync(uploads.getAttachment(attachmentIds[0])!.path)).toEqual(png);
  service.closeDeliveries();
  service=workspace();
  expect(await send()).toMatchObject({status:'completed'});
  expect(calls).toEqual(linked?['metadata:'+original,'send:'+original]:['new']);
  // Duplicating the wire text in a different step or editing the confirmed
  // step must not confer the original room's attachment or request ID.
  appendFileSync(transcript(source),lines({...prompt,step_index:step+2,content:wire}));
  const history=async()=>(await service.read(session.id,100)).items.filter(item=>item.role==='user');
  const users=await history();
  expect(users.at(-2)).toMatchObject({id:source+':'+step,text,clientRequestId:requestId,
   images:[{id:attachmentIds[0],url:'/api/attachments/'+attachmentIds[0]}]});
  expect(users.at(-1)?.text).toBe(wire);
  expect(users.at(-1)?.images).toBeUndefined();
  expect(users.at(-1)?.clientRequestId).toBeUndefined();
  appendFileSync(transcript(source),lines({...prompt,step_index:step,content:'edited '+wire}));
  expect((await history()).some(item=>item.images||item.clientRequestId)).toBe(false);
 }finally{close();service.closeDeliveries();store.close();await documents.close();files.close();uploads.close();}
},15000);

it('selects only the current authorized folder for a new chat without moving its room or rebinding on replay',async()=>{
 const {home,cwd,uri,add}=fixture();
 const host=new HostAntigravity(home),store=new WorkspaceStore(join(home,'room.db'));
 const room=store.importProject('room','Office',[home]),same=store.importProject('same','Same',[cwd]);
 const other=store.importProject('other','Other',[home]);
 const service=new AppWorkspaceService({store,antigravity:host,roomDataDir:home,read:async()=>{throw Error('Unexpected Codex fallback');}});
 const input={projectId:room.id,title:'Chat',requestId:randomUUID(),agent:'antigravity',model:'pro'};
 const pick=()=>{
  const options=service.linkOptions('antigravity',room.id,true);
  expect(options).toMatchObject({available:true,scope:'all',canCreateHere:false});
  if(!options.antigravityWorkspace)throw Error('Missing grant');
  return options.antigravityWorkspace;
 };
 let source='';
 let close=await listenSidecar(home,uri,async command=>{
  if(command.op!=='new'||source)throw Error('Unexpected desktop request');
  source=add(lines({...prompt,content:command.text},finalReply));
  return {id:source};
 },()=>true);
 try{
  await service.connection('antigravity');
  const choice=pick();
  expect(choice).toEqual({id:expect.stringMatching(/^[a-f0-9]{64}$/),folder:'中文 workspace #1'});
  expect(service.linkOptions('antigravity',room.id)).not.toHaveProperty('antigravityWorkspace');
  expect(service.linkOptions('antigravity',same.id,true)).toMatchObject({canCreateHere:true});
  expect(service.linkOptions('antigravity',same.id,true)).not.toHaveProperty('antigravityWorkspace');
  const request={...input,antigravityWorkspace:choice.id};
  await expect(service.createSession(request)).rejects.toMatchObject({status:403});
  await expect(service.createSession({...input,requestId:randomUUID()},undefined,true)).rejects.toMatchObject({status:409});
  for(const patch of [{projectId:other.id},{antigravityWorkspace:'a'.repeat(64)}])
   await expect(service.createSession({...request,...patch},undefined,true)).rejects.toMatchObject({status:409});
  for(const patch of [{antigravityWorkspace:cwd},{sourceSessionId:randomUUID()},{agent:'zcode'}])
   await expect(service.createSession({...request,...patch},undefined,true)).rejects.toThrow();
  const {session}=await service.createSession(request,undefined,true);
  expect(session).toMatchObject({projectId:room.id,cwd});
  expect(store.getProject(room.id)?.roots).toEqual([home]);
  expect((await service.createSession(request,undefined,true)).session.id).toBe(session.id);
  expect(source).toBe('');
  await service.sendManaged('antigravity',session.id,{requestId:randomUUID(),text:'first'});
  expect(store.desktopBinding(session.id,'antigravity')).toMatchObject({linked:true,id:source});
  close();
  const replacement=join(home,'other');
  mkdirSync(replacement);
  const unexpected=vi.fn();
  close=await listenSidecar(home,pathToFileURL(replacement).href,unexpected,()=>true);
  await expect(service.createSession(request,undefined,true)).rejects.toMatchObject({status:409});
  expect(pick().id).not.toBe(choice.id);
  const next={...request,antigravityWorkspace:pick().id};
  await expect(service.createSession(next,undefined,true)).rejects.toMatchObject({status:409});
  await expect(service.sendManaged('antigravity',session.id,{requestId:randomUUID(),text:'second'})).rejects.toMatchObject({status:409});
  expect(unexpected).not.toHaveBeenCalled();
  expect(store.directory().sessions).toHaveLength(1);
  expect(store.getSession(session.id)?.cwd).toBe(cwd);
  close();
  await expect(service.createSession({...next,requestId:randomUUID()},undefined,true)).rejects.toMatchObject({status:409});
  expect(service.linkOptions('antigravity',room.id,true)).not.toHaveProperty('antigravityWorkspace');
 }finally{close();service.closeDeliveries();store.close();}
});

it('continues only an idle linked desktop conversation and never treats an ambiguous echo as delivery',async()=>{
 const {home,cwd,uri,add,transcript}=fixture(),id=add(),host=new HostAntigravity(home);
 const send=vi.fn();
 const close=await listenSidecar(home,uri,async command=>{
  if(command.op==='metadata')return {id:command.id,workspaceUri:uri};
  send(command.op);
  if(command.op==='send')appendFileSync(transcript(id),lines({...prompt,step_index:5,content:'another prompt'}));
  return {id};
 },()=>true);
 try{
  await host.connection();
  const options={workspaceId:randomUUID(),requestId:randomUUID(),linked:true};
  await expect(host.send(id,home,'hello',()=>{},options)).rejects.toMatchObject({delivery:'not-sent'});
  await expect(host.send(id,cwd,'hello',()=>{throw Error('revoked');},options)).rejects.toMatchObject({delivery:'not-sent'});
  expect(send).not.toHaveBeenCalled();
  await expect(host.send(id,cwd,'hello',()=>{},options)).rejects.toMatchObject({delivery:'unknown'});
  await expect(host.send(options.workspaceId,cwd,'hello',()=>{},{...options,linked:false})).rejects.toMatchObject({delivery:'unknown'});
  expect(send.mock.calls).toEqual([['send'],['new']]);
 }finally{close();}
 expect(await host.connection()).toMatchObject({desktop:'history',state:'unavailable'});
 expect(host.canCreateIn(cwd)).toBe(false);
});

it('recovers a delayed first turn after reopening the workspace only with the same ID, request, folder and first prompt',async()=>{
 const {home,cwd,uri,add,transcript}=fixture();
 const storePath=join(home,'office.db');
 let store=new WorkspaceStore(storePath);
 const project=store.importProject('fixture','Office',[cwd]);
 const workspace=()=>new AppWorkspaceService({store,antigravity:new HostAntigravity(home),roomDataDir:home,
   read:async()=>{throw Error('Unexpected Codex fallback');}});
 let service=workspace();
 let returned='',model:string|undefined='unset',creates=0;
 const close=await listenSidecar(home,uri,async command=>{
  if(command.op!=='new')throw Error();
  creates++;
  model=command.model;
  returned=add(lines({...prompt,content:'wrong message'}));
  return {id:returned};
 },()=>true);
 try{
  const {session}=await service.createSession({projectId:project.id,title:'Delayed',requestId:randomUUID(),agent:'antigravity',model:'pro'});
  const input={requestId:randomUUID(),text:'first',model:'default'};
  expect(await service.sendManaged('antigravity',session.id,input)).toMatchObject({status:'delivery_unknown'});
  expect(model).toBeUndefined();
  expect(store.boundDesktopIds('antigravity').has(returned)).toBe(true);
  expect(()=>store.finishDesktop(session.id,cwd,'antigravity',randomUUID(),input.requestId)).toThrow();
  expect(()=>store.finishDesktop(session.id,cwd,'antigravity',returned,randomUUID())).toThrow();
  service.closeDeliveries();
  store.close();
  store=new WorkspaceStore(storePath);
  service=workspace();
  await service.connection('antigravity');
  expect((await service.read(session.id,100)).items).toEqual([]);
  expect(store.desktopBinding(session.id,'antigravity')).toMatchObject({creating:true,linked:false});
  writeFileSync(transcript(returned),lines({...prompt,content:input.text},reply));
  expect((await service.read(session.id,100)).items.map(item=>item.text)).toEqual(['first','你好']);
  expect(store.desktopBinding(session.id,'antigravity')).toMatchObject({id:returned,creating:false,linked:true});
  await service.sendManaged('antigravity',session.id,input);
  expect(creates).toBe(1);
 }finally{close();service.closeDeliveries();store.close();}
});

it('follows a verified desktop title until a local alias is chosen and resumes when names match',async()=>{
 const {home,cwd,add,db}=fixture(),source=add();
 const store=new WorkspaceStore(join(home,'titles.db'));
 const project=store.importProject('fixture','Office',[cwd]);
 const service=new AppWorkspaceService({store,antigravity:new HostAntigravity(home),roomDataDir:home,read:async()=>{throw Error('unexpected');}});
 const native=(title:string)=>db.prepare('UPDATE conversation_summaries SET title=? WHERE conversation_id=?').run(title,source);
 try{
  const request={projectId:project.id,title:'原始标题',agent:'antigravity',requestId:randomUUID(),sourceSessionId:source};
  const {session:{id}}=await service.createSession(request);
  const first=await service.read(id);
  store.updateManagedSummary(id,first.session);
  expect(store.getSession(id)).toMatchObject({title:'原始标题',antigravityTitle:'原始标题'});
  native('Desktop 2');
  expect((await service.read(id)).session.title).toBe('Desktop 2');
  expect(store.getSession(id)).toMatchObject({title:'Desktop 2',summary:{title:'Desktop 2'}});
  await service.renameSession(id,{expectedTitle:'Desktop 2',title:'Ang1'});
  native('Desktop 3');
  expect((await service.read(id)).session.title).toBe('Ang1');
  expect(store.getSession(id)).toMatchObject({title:'Ang1',antigravityTitle:'Desktop 3'});
  await service.renameSession(id,{expectedTitle:'Ang1',title:'Desktop 3'});
  native('Desktop 4');
  expect((await service.read(id)).session.title).toBe('Desktop 4');
  for(const invalid of ['', 'x'.repeat(201), 'line\nbreak']){
   native(invalid);
   expect((await service.read(id)).session.title).toBe('Desktop 4');
   expect(store.getSession(id)?.antigravityTitle).toBe('Desktop 4');
  }
  expect(store.desktopBinding(id,'antigravity').id).toBe(source);
  expect(store.creationTitle(id)).toBe(request.title);
 }finally{service.closeDeliveries();store.close();}
});
