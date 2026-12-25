import { mkdtemp, mkdir, writeFile, appendFile, rm } from 'node:fs/promises';
import { writeFileSync, appendFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { watchNativeChanges } from '../src/server/change-watcher';
import { CodexHistoryReader } from '../src/server/adapters/codex-history-reader.js';
import type { ServerEvent } from '../src/shared/session-sync';

const nativeDelivery = vi.hoisted(() => ({ paused: false }));
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, watch: (path: string, options: { recursive?: boolean; persistent?: boolean },
    listener: (event: string, name: string | null) => void) => actual.watch(path, options, (event, name) => {
    // Reproduce the observed macOS startup gap while keeping real disk reads,
    // native watch creation, and cleanup intact.
    if (!nativeDelivery.paused) listener(event, name);
  }) };
});

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { nativeDelivery.paused = false; for (const close of cleanups.splice(0).reverse()) await close(); });
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
async function fixture(onQueueChange?:()=>void,changedThreads?:Parameters<typeof watchNativeChanges>[0]['changedThreads']) {
  const root = await mkdtemp(join(tmpdir(), 'butler-native-watch-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const codexHome = join(root, 'codex'), documentsDirectory = join(root, 'documents');
  await mkdir(join(codexHome, 'sessions', '2026'), { recursive: true });
  await mkdir(documentsDirectory);
  const events: ServerEvent[] = [];
  const watcher = watchNativeChanges({ codexHome, documentsDirectory, onQueueChange, changedThreads, debounceMs: 40, onEvent: event => events.push(event) });
  cleanups.push(() => watcher.close());
  return { codexHome, documentsDirectory, events, watcher };
}
it('debounces real native history writes without polling notifications or unrelated file events', async () => {
  const { codexHome, events, watcher } = await fixture();
  await writeFile(join(codexHome, 'config.toml'), 'unrelated');
  await pause(120);
  expect(events).toEqual([]);
  writeFileSync(join(codexHome, 'thread_history_1.sqlite-wal'), 'change');
  appendFileSync(join(codexHome, 'thread_history_1.sqlite-wal'), 'change again');
  await vi.waitFor(() => expect(events).toEqual([{ type: 'session.changed', app: 'codex' }]), { timeout: 3000 });
  await pause(100);
  expect(events).toHaveLength(1);
  events.length = 0;
  watcher.close();
  await appendFile(join(codexHome, 'thread_history_1.sqlite-wal'), 'after close');
  await pause(100);
  expect(events).toEqual([]);
});
it('preserves rollout hints during a slow database comparison and rechecks a concurrent WAL write',async()=>{
  const rollout = '11111111-1111-4111-8111-111111111111', indexed = '22222222-2222-4222-8222-222222222222';
  let finish!:(value:string[])=>void;
  const first = new Promise<string[]>(resolve=>{finish=resolve;});
  const read = vi.fn(async (source:string)=>source==='history'?[indexed]:[]).mockReturnValueOnce(first);
  const {codexHome,events} = await fixture(undefined,read);
  const wal = join(codexHome,'thread_history_1.sqlite-wal');
  writeFileSync(wal,'write');
  appendFileSync(wal,'burst');
  await vi.waitFor(()=>expect(read).toHaveBeenCalledWith('history'),{timeout:3000});
  appendFileSync(wal,'another transaction');
  writeFileSync(join(codexHome,'sessions','2026',`rollout-${rollout}.jsonl`),'content');
  await vi.waitFor(()=>expect(events).toEqual([{type:'session.changed',app:'codex',threadId:rollout}]),{timeout:3000});
  expect(read).toHaveBeenCalledTimes(1);
  finish([]);
  await vi.waitFor(()=>expect(events).toEqual([rollout,indexed].map(threadId=>({type:'session.changed',app:'codex',threadId}))),{timeout:3000});
  expect(read).toHaveBeenCalledTimes(2);
});

it('retains known thread IDs when another database lacks a usable baseline',async()=>{
  const id = '11111111-1111-4111-8111-111111111111';
  const read = vi.fn(async (source:string)=>source==='state'?null:[id]);
  const {codexHome,events} = await fixture(undefined,read);
  writeFileSync(join(codexHome,'thread_history_1.sqlite-wal'),'history');
  writeFileSync(join(codexHome,'state_5.sqlite'),'state');
  await vi.waitFor(()=>expect(events).toEqual(expect.arrayContaining([
    {type:'session.changed',app:'codex',threadId:id},
    {type:'session.changed',app:'codex'},
  ])),{timeout:3000});
});

it('scopes a real projection WAL update and ignores a checkpoint with unchanged versions',async()=>{
  const root = await mkdtemp(join(tmpdir(),'butler-projection-watch-'));
  cleanups.push(()=>rm(root,{recursive:true,force:true}));
  const db = new DatabaseSync(join(root,'thread_history_1.sqlite'));
  cleanups.push(()=>db.close());
  const threadId = '11111111-1111-4111-8111-111111111111';
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
    CREATE TABLE thread_history_projection_state(thread_id TEXT PRIMARY KEY,next_rollout_ordinal INTEGER);
    INSERT INTO thread_history_projection_state VALUES('${threadId}',1),('22222222-2222-4222-8222-222222222222',2)`);
  const reader = new CodexHistoryReader({codexHome:root});
  cleanups.push(()=>reader.close());
  expect(await reader.changedThreads('history')).toBeNull();
  const events:ServerEvent[]=[];
  const read=vi.fn((source:'history'|'state')=>reader.changedThreads(source));
  const watcher=watchNativeChanges({codexHome:root,documentsDirectory:join(root,'docs'),changedThreads:read,debounceMs:40,onEvent:event=>events.push(event)});
  cleanups.push(()=>watcher.close());
  // Keep the WAL open beyond the 250 ms startup comparison. A directory
  // watch alone can miss every commit until the writer closes on macOS.
  await pause(500);
  db.prepare('UPDATE thread_history_projection_state SET next_rollout_ordinal=2 WHERE thread_id=?').run(threadId);
  await vi.waitFor(()=>expect(events).toEqual([{type:'session.changed',app:'codex',threadId}]),{timeout:3000});
  read.mockClear();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  await vi.waitFor(()=>expect(read).toHaveBeenCalledWith('history'),{timeout:3000});
  await pause(100);
  expect(events).toHaveLength(1);
});

it('reports scoped rollouts and newly created result folders without exposing file paths or bytes', async () => {
  const { codexHome, documentsDirectory, events } = await fixture();
  const threadId = '11111111-1111-4111-8111-111111111111';
  await writeFile(join(codexHome, 'sessions', '2026', `rollout-2026-10-11-${threadId}.jsonl`), 'private message');
  await vi.waitFor(() => expect(events).toEqual([{ type: 'session.changed', app: 'codex', threadId }]), { timeout: 3000 });
  events.length = 0;
  const folder = join(documentsDirectory, '.results', threadId, 'source');
  await mkdir(folder, { recursive: true });
  await vi.waitFor(() => expect(events).toEqual([{ type: 'documents.changed' }]), { timeout: 3000 });
  events.length = 0;
  await writeFile(join(folder, 'result.pdf'), 'private document');
  await vi.waitFor(() => expect(events).toEqual([{ type: 'documents.changed', threadId }]), { timeout: 3000 });
});

it('recovers an immediate first write when the native watch silently drops startup events', async () => {
  nativeDelivery.paused = true;
  const { codexHome, events } = await fixture();
  const threadId = '22222222-2222-4222-8222-222222222222';
  const path = join(codexHome, 'sessions', '2026', `rollout-2026-10-11-${threadId}.jsonl`);
  writeFileSync(path, 'first native write');
  await vi.waitFor(() => expect(events).toEqual([{ type: 'session.changed', app: 'codex', threadId }]), { timeout: 3000 });
  nativeDelivery.paused = false;
  events.length = 0;
  appendFileSync(path, ' subsequent streaming write');
  await vi.waitFor(() => expect(events).toEqual([{ type: 'session.changed', app: 'codex', threadId }]), { timeout: 3000 });
});

it('uses one broad hint when startup recovery reaches its bounded directory depth', async () => {
  nativeDelivery.paused = true;
  const { codexHome, events } = await fixture();
  const folder = join(codexHome, 'sessions', ...Array.from({ length: 10 }, (_, i) => `nested-${i}`));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'rollout-2026-10-11-22222222-2222-4222-8222-222222222222.jsonl'), 'native write');
  await vi.waitFor(() => expect(events).toEqual([{ type: 'session.changed', app: 'codex' }]), { timeout: 3000 });
});
it('reports scoped script results in request folders without treating preview cache writes as saved files',async()=>{
 const {documentsDirectory,codexHome,events,watcher}=await fixture(),threadId='11111111-1111-4111-8111-111111111111',folder=join(documentsDirectory,'.results',threadId,'source','22222222-2222-4222-8222-222222222222');await mkdir(folder,{recursive:true});watcher.close();const armed=watchNativeChanges({codexHome,documentsDirectory,debounceMs:40,onEvent:event=>events.push(event)});cleanups.push(()=>armed.close());await pause(150);events.length=0;await writeFile(join(folder,'preview.png'),'cache only');await pause(200);expect(events).toEqual([]);await writeFile(join(folder,'result.py'),'print("saved")');await vi.waitFor(()=>expect(events).toContainEqual({type:'documents.changed',threadId}),{timeout:3000});
});

it('signals queue readers for native queue WAL changes without refreshing the session directory',async()=>{
  const onQueueChange=vi.fn();
  const {codexHome,events}=await fixture(onQueueChange);
  await writeFile(join(codexHome,'queue_1.sqlite-wal'),'native queue update');
  await vi.waitFor(()=>expect(onQueueChange).toHaveBeenCalled(),{timeout:3000});
  expect(events).toEqual([]);
});

it('invalidates the M space inventory on a new document and on result registration',async()=>{
  const root=await mkdtemp(join(tmpdir(),'catalog-watch-'));
  cleanups.push(()=>rm(root,{recursive:true,force:true}));
  const documentsDirectory=join(root,'documents'),results=join(documentsDirectory,'.results');
  await mkdir(results,{recursive:true});
  const onInventoryChange=vi.fn(),observer=watchNativeChanges({codexHome:root,documentsDirectory,onInventoryChange,onEvent:()=>{}});
  cleanups.push(()=>observer.close());
  await pause(80);
  await mkdir(join(documentsDirectory,'acd55dd2-3018-481c-8adc-da119e6b6034'));
  await vi.waitFor(()=>expect(onInventoryChange).toHaveBeenCalled());
  onInventoryChange.mockClear();
  const folder=join(results,'acd55dd2-3018-481c-8adc-da119e6b6034','a'.repeat(64));
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,'manifest.json'),'{}');
  await vi.waitFor(()=>expect(onInventoryChange).toHaveBeenCalled());
});
