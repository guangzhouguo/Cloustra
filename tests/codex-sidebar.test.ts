import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexSidebarReader } from '../src/server/adapters/codex-sidebar';
import type { CodexSidebar } from '../src/shared/codex-sidebar';

let home: string;
let db: DatabaseSync;
let reader: CodexSidebarReader;
const stateFile = () => join(home, '.codex-global-state.json');
const allThreads = (sidebar: CodexSidebar) => sidebar.sections.flatMap(section => [...section.threads, ...section.projects.flatMap(project => project.threads)]);
function globalState(value: Record<string, unknown>) { writeFileSync(stateFile(), JSON.stringify(value)); }
function thread(id: string, cwd: string, updated = 1, extra: { archived?: boolean; pinned?: boolean; section?: string; project?: string } = {}) {
  db.prepare('INSERT INTO threads (id,title,cwd,updated_at_ms,archived,is_pinned,thread_section_id,project_id) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, `Title ${id}`, cwd, updated, Number(extra.archived ?? false), Number(extra.pinned ?? false), extra.section ?? null, extra.project ?? null);
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'butler-sidebar-'));
  db = new DatabaseSync(join(home, 'state_5.sqlite'));
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY,title TEXT,name TEXT,cwd TEXT,model TEXT,updated_at_ms INTEGER,updated_at INTEGER,archived INTEGER,is_pinned INTEGER,thread_section_id TEXT,section_position INTEGER,project_id TEXT,first_user_message TEXT,source TEXT,thread_source TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY,name TEXT,position INTEGER);
    CREATE TABLE project_roots (project_id TEXT,path TEXT,position INTEGER);
    CREATE TABLE thread_sections (id TEXT PRIMARY KEY,name TEXT);`);
  reader = new CodexSidebarReader({ codexHome: home });
});
afterEach(() => { db.close(); rmSync(home, { recursive: true, force: true }); });

describe('Codex sidebar read-only metadata projection', () => {
  test('reports the latest native task lifecycle without using title or update-time changes as completion', async () => {
    thread('task', '/test');
    const path = join(home, 'thread_history_1.sqlite');
    const history = new DatabaseSync(path);
    try {
      history.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT,completed_at INTEGER);
        INSERT INTO thread_turns VALUES('task','old',1,'completed',1700000000);
        INSERT INTO thread_turns VALUES('task','new',2,'inProgress',NULL);`);
      let item = allThreads(await reader.read())[0];
      expect(item.state).toBe('inProgress');
      expect(item.latestTurn).toEqual({id:'new',status:'inProgress',ordinal:2});
      history.exec("UPDATE thread_turns SET status='completed',completed_at=1700000060 WHERE turn_id='new'");
      const before = readFileSync(path);
      item = allThreads(await reader.read())[0];
      expect(item.latestTurn).toEqual({id:'new',status:'completed',ordinal:2,completedAt:'2023-11-14T22:14:20.000Z'});
      expect(readFileSync(path)).toEqual(before);
      history.exec("UPDATE thread_turns SET status='futureStatus' WHERE turn_id='new'");
      expect(allThreads(await reader.read())[0].state).toBe('unknown');
    } finally { history.close(); }
  });

  test('restores legacy explicit assignments and includes projects outside the most recent 30 chats', async () => {
    globalState({ 'local-projects': {
      a: { id: 'a', name: 'nrpy-main', rootPaths: ['/a'] },
      b: { id: 'b', name: 'nrpydata', rootPaths: ['/b'] },
    }, 'thread-project-assignments': { oldest: { projectKind: 'local', projectId: 'b' } } });
    thread('oldest', '/a', 1);
    for (let i = 0; i < 45; i++) thread(`recent-${i}`, '/a', 10 + i);
    const result = await reader.read();
    const projects = result.sections.flatMap(section => section.projects);
    expect(projects.find(project => project.id === 'b')?.threads.map(item => item.id)).toEqual(['oldest']);
    expect(projects.find(project => project.id === 'a')?.threads).toHaveLength(45);
    expect(result).toMatchObject({ total: 46, loaded: 46, partial: false, source: 'codex-local-state' });
    expect(allThreads(result).length).toBe(46);
  });

  test('respects explicit projectless and missing assignments without merging same-named directories', async () => {
    globalState({ 'local-projects': {
      a: { id: 'a', name: 'same', rootPaths: ['/one/same'] },
      b: { id: 'b', name: 'same', rootPaths: ['/two/same'] },
    }, 'projectless-thread-ids': ['free'], 'thread-project-assignments': { moved: { projectKind: 'local', projectId: 'removed' } } });
    thread('a-thread', '/one/same'); thread('b-thread', '/two/same'); thread('free', '/one/same'); thread('moved', '/two/same');
    const result = await reader.read();
    const projects = result.sections.flatMap(section => section.projects);
    expect(projects.find(project => project.id === 'a')?.threads.map(item => item.id)).toEqual(['a-thread']);
    expect(projects.find(project => project.id === 'b')?.threads.map(item => item.id)).toEqual(['b-thread']);
    expect(result.sections.find(section => section.kind === 'threads')?.threads.map(item => item.id).sort()).toEqual(['free', 'moved']);
  });

  test('uses current sorting migrations and manual project/chat order only when valid', async () => {
    const state = { 'local-projects': { a: { id: 'a', name: 'A', rootPaths: ['/a'] }, b: { id: 'b', name: 'B', rootPaths: ['/b'] } },
      'sidebar-project-thread-orders': { a: ['older', 'newer'] },
      'electron-persisted-atom-state': { 'unified-sidebar-project-order-v1': ['codex:project:b', 'codex:project:a'],
        'flat-project-sidebar-preferences-v1': { mode: 'project', chatSortMode: 'manual', projectSortMode: 'manual', manualSortVersion: 1 } } };
    globalState(state); thread('older', '/a', 10); thread('newer', '/a', 100); thread('b-thread', '/b', 20);
    let result = await reader.read();
    expect(result.sections.find(section => section.kind === 'projects')?.projects.map(project => project.id)).toEqual(['b', 'a']);
    expect(result.sections.flatMap(section => section.projects).find(project => project.id === 'a')?.threads.map(item => item.id)).toEqual(['older', 'newer']);
    state['electron-persisted-atom-state']['flat-project-sidebar-preferences-v1'].manualSortVersion = 0;
    globalState(state); result = await reader.read();
    expect(result.preferences.chatSort).toBe('updated_at');
    expect(result.sections.find(section => section.kind === 'projects')?.projects.map(project => project.id)).toEqual(['a', 'b']);
  });

  test('preserves pinned chats, pinned projects and custom sections exactly once', async () => {
    globalState({ 'local-projects': { a: { id: 'a', name: 'A', rootPaths: ['/a'] }, b: { id: 'b', name: 'B', rootPaths: ['/b'] } },
      'pinned-project-ids': ['b'], 'pinned-thread-ids': ['pin2'],
      'electron-persisted-atom-state': {
        'unified-sidebar-pinned-order-v1': ['codex:thread:local:pin2', 'codex:thread:local:pin1'],
        'sidebar-custom-sections-v3': { account: { sections: [{ id: 'research', name: '研究', itemKeys: ['codex:project:a', 'codex:thread:local:loose'] }], sectionOrder: ['research', 'pinned', 'projects', 'threads'] } },
      } });
    thread('pin1', '/other', 100, { pinned: true }); thread('pin2', '/other', 1); thread('loose', '/other'); thread('a-thread', '/a'); thread('b-thread', '/b');
    const result = await reader.read();
    expect(result.sections[0]).toMatchObject({ id: 'research', name: '研究' });
    expect(result.sections[0].projects.map(project => project.id)).toEqual(['a']);
    expect(result.sections[0].threads.map(item => item.id)).toEqual(['loose']);
    expect(result.sections.find(section => section.kind === 'pinned')?.threads.map(item => item.id)).toEqual(['pin2', 'pin1']);
    expect(result.sections.find(section => section.kind === 'pinned')?.projects.map(project => project.id)).toEqual(['b']);
    expect(new Set(allThreads(result).map(item => item.id)).size).toBe(5);
    expect(allThreads(result)).toHaveLength(5);
  });

  test('uses native metadata when legacy assignments are unavailable, supports archive and project-name search', async () => {
    db.exec("INSERT INTO projects VALUES ('native','Native name',0); INSERT INTO project_roots VALUES ('native','/project',0); INSERT INTO thread_sections VALUES ('custom','Research');");
    thread('native-thread', '/elsewhere', 1, { project: 'native' }); thread('archive', '/project', 1, { archived: true }); thread('sectioned', '/none', 1, { section: 'custom' });
    const result = await reader.read({ search: 'Native name' });
    expect(allThreads(result).map(item => item.id)).toEqual(['native-thread']);
    expect(allThreads(await reader.read({ archived: true })).map(item => item.id)).toEqual(['archive']);
    expect((await reader.read()).sections.find(section => section.id === 'custom')?.threads[0]?.id).toBe('sectioned');
  });

  test('falls back by full workspace path with an explicit source note and excludes private fields', async () => {
    writeFileSync(stateFile(), 'broken-json');
    thread('one', '/one/same'); thread('two', '/two/same');
    db.exec("UPDATE threads SET first_user_message='PRIVATE BODY';");
    const result = await reader.read();
    expect(result.source).toBe('workspace-fallback');
    expect(result.note).toContain('工作目录');
    expect(result.sections.flatMap(section => section.projects)).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('PRIVATE BODY');
  });

  test('does not modify database or global state and never returns unrelated saved settings', async () => {
    thread('fixture', '/test'); globalState({ privateSecret: 'DO-NOT-EXPOSE', 'electron-persisted-atom-state': { arbitrary: 'DO-NOT-EXPOSE' } });
    const beforeState = readFileSync(stateFile()); const beforeDb = readFileSync(join(home, 'state_5.sqlite'));
    const result = await reader.read();
    expect(readFileSync(stateFile())).toEqual(beforeState); expect(readFileSync(join(home, 'state_5.sqlite'))).toEqual(beforeDb);
    expect(JSON.stringify(result)).not.toContain('DO-NOT-EXPOSE');
  });

  test('does not invent projects for unmatched directories when saved projects are readable', async () => {
    globalState({ 'local-projects': { actual: { id: 'actual', name: 'Actual', rootPaths: ['/actual'] } } });
    thread('inside', '/actual'); thread('loose', '/tmp/new-chat');
    const result = await reader.read();
    expect(result.sections.flatMap(section => section.projects).map(project => project.id)).toEqual(['actual']);
    expect(result.sections.find(section => section.kind === 'threads')?.threads.map(item => item.id)).toEqual(['loose']);
  });

  test('hides native and legacy subagent records while retaining user-created and ordinary automation chats', async () => {
    globalState({ 'local-projects': { actual: { id: 'actual', name: 'Actual', rootPaths: ['/actual'] } } });
    for (const id of ['user', 'automation', 'child', 'legacy-child', 'api-child', 'fix-automation']) thread(id, '/actual');
    db.prepare('UPDATE threads SET thread_source=? WHERE id=?').run('user', 'user');
    db.prepare('UPDATE threads SET thread_source=? WHERE id=?').run('automation', 'automation');
    db.prepare('UPDATE threads SET thread_source=? WHERE id=?').run('subagent', 'child');
    db.prepare('UPDATE threads SET source=? WHERE id=?').run(JSON.stringify({ subagent: { thread_spawn: {} } }), 'legacy-child');
    db.prepare('UPDATE threads SET source=? WHERE id=?').run(JSON.stringify({ subAgent: { threadSpawn: {} } }), 'api-child');
    db.prepare('UPDATE threads SET thread_source=? WHERE id=?').run('pull_request_fix_automation', 'fix-automation');
    const result = await reader.read();
    expect(allThreads(result).map(item => item.id).sort()).toEqual(['automation', 'user']);
    expect(result).toMatchObject({ total: 2, loaded: 2, partial: false });
  });
});

test('keeps legacy sidebar ordering while exposing the explicit native project identity',async()=>{
 globalState({'local-projects':{legacy:{id:'legacy',name:'Legacy name',rootPaths:['/project']}},
  'app-server-project-id-by-legacy-project-id-by-host':{[`local:${home}`]:{legacy:'native'},'local:/other':{legacy:'wrong-host'}},
  'pinned-project-ids':['legacy']});
 db.exec("INSERT INTO projects VALUES ('native','Native name',0); INSERT INTO project_roots VALUES ('native','/project',0);");
 thread('existing','/project',1,{project:'native'});
 const result=await reader.read();
 const projects=result.sections.flatMap(section=>section.projects);
 expect(projects).toHaveLength(1);
 expect(result.sections.find(section=>section.kind==='pinned')?.projects[0]).toMatchObject({id:'legacy',nativeProjectId:'native',threads:[{id:'existing'}]});
});
