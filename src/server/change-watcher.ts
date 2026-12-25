import { existsSync, lstatSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import type { ServerEvent } from '../shared/session-sync.js';
import type { CodexChangeSource } from './adapters/codex.js';

interface Options {
  codexHome: string;
  documentsDirectory: string;
  onEvent: (event: ServerEvent) => void;
  changedThreads?: (source: CodexChangeSource) => Promise<string[] | null>;
  onCatalogChange?:()=>void;
  onInventoryChange?:()=>void;
  onQueueChange?:()=>void;
  onResultFile?: (threadId: string, path: string) => Promise<unknown>;
  debounceMs?: number;
}
/** Only filesystem hints and asynchronous revision comparisons. No message bodies. */
export function watchNativeChanges(options: Options): { close(): void } {
  const codexHome = resolve(options.codexHome), documentsDirectory = resolve(options.documentsDirectory);
  const results = join(documentsDirectory, '.results');
  const watchers = new Map<string, { watcher: FSWatcher; inode: number }>();
  const stamps = new Map<string, string>();
  const pending = new Map<string, ServerEvent>();
  const databases = new Set<CodexChangeSource | 'unknown'>();
  let comparing = false;
  const returnedFiles = new Map<string,string>();
  const startupChecks = new Set<ReturnType<typeof setTimeout>>();
  let closed = false, timer: ReturnType<typeof setTimeout> | undefined;
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const rolloutThread = new RegExp(`(${uuid})\\.jsonl$`, 'i');
  const validThread = new RegExp(`^${uuid}$`, 'i');
  const fileStamp = (path: string) => {
    try { const info = statSync(path); return `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`; }
    catch { return 'missing'; }
  };
  // macOS may return a watcher before its FSEvents stream is active, silently
  // dropping an immediate first write. Capture bounded metadata before arming
  // and reconcile once afterwards; normal events never trigger this scan.
  const startupSnapshot = (directory: string, recursive: boolean) => {
    const values = new Map<string, string>();
    const folders = [{ path: directory, depth: 0 }];
    let visited = 0, truncated = false;
    while (folders.length && visited++ < 256 && values.size < 4096) {
      const folder = folders.pop()!;
      let entries;
      try { entries = readdirSync(folder.path, { withFileTypes: true }); } catch { continue; }
      // Visit the most recent native date folders first within the safety cap.
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const path = join(folder.path, entry.name);
        if (entry.isDirectory()) {
          values.set(relative(directory, path), fileStamp(path));
          if (recursive && folder.depth < 8) folders.push({ path, depth: folder.depth + 1 });
          else if (recursive) truncated = true;
        } else if (!recursive || /(?:\.jsonl|^result\.[a-z0-9]{1,16})$/i.test(entry.name)) {
          values.set(relative(directory, path), fileStamp(path));
        }
        if (values.size >= 4096) { truncated = true; break; }
      }
    }
    return { values, truncated: truncated || folders.length > 0 };
  };
  const changedFile = (path: string) => {
    const stamp = fileStamp(path);
    const previous = stamps.get(path);
    stamps.delete(path); stamps.set(path, stamp);
    if (stamps.size > 1024) stamps.delete(stamps.keys().next().value!);
    return previous !== stamp;
  };
  const notify = (event: ServerEvent) => { try { if (!closed) options.onEvent(event); } catch { /* UI may have disconnected. */ } };
  const compareDatabases = async (events: ServerEvent[]) => {
    const read = options.changedThreads;
    if (!read || comparing || !databases.size || closed) return;
    const sources = [...databases];
    databases.clear();
    comparing = true;
    try {
      const batches = await Promise.all(sources.map(async source => {
        try { return source === 'unknown' ? null : await read(source); }
        catch { return null; }
      }));
      const seen = new Set(events.flatMap(event => event.type === 'session.changed' ? [event.threadId] : []));
      const ids = new Set(batches.flatMap(batch => batch ?? []));
      let broad = batches.includes(null) || ids.size > 64;
      if (ids.size <= 64) for (const threadId of ids) {
        if (!validThread.test(threadId)) broad = true;
        else if (!seen.has(threadId)) notify({ type:'session.changed', app:'codex', threadId });
      }
      if (broad && !seen.has(undefined)) notify({ type:'session.changed', app:'codex' });
    } finally {
      comparing = false;
      // A later WAL write must get a fresh read, never join a pre-write scan.
      if (!closed && databases.size) schedule();
    }
  };
  const queue = (kind: 'session' | 'documents', threadId?: string) => {
    if (closed || pending.has(kind)) return;
    // A whole-source hint covers all scoped changes, and bounds burst memory.
    if (!threadId || pending.size >= 64) {
      for (const key of pending.keys()) if (key.startsWith(kind + ':')) pending.delete(key);
      threadId = undefined;
    }
    const event: ServerEvent = kind === 'session' ? { type: 'session.changed', app: 'codex', ...(threadId ? { threadId } : {}) }
      : { type: 'documents.changed', ...(threadId ? { threadId } : {}) };
    pending.set(threadId ? `${kind}:${threadId}` : kind, event);
    schedule();
  };
  const schedule = () => {
    // Do not restart this timer: a continuously streaming rollout must still
    // notify the phone within one window instead of waiting for silence.
    timer ??= setTimeout(() => {
      timer = undefined;
      const events = [...pending.values()]; pending.clear();
      const files = [...returnedFiles]; returnedFiles.clear();
      // Explicit rollout IDs and document returns never wait on a busy database.
      void compareDatabases(events);
      for (const event of events) {
        if (event.type !== 'documents.changed' || !files.length) { notify(event); continue; }
        // Publish after the host has applied complete returns. Other sessions' events can proceed.
        void (async () => {
          for (const [path, thread] of files) if (!event.threadId || event.threadId === thread) {
            try { await options.onResultFile?.(thread, path); } catch { /* Partial writes generate another file event. */ }
          }
          notify(event);
        })();
      }
    }, options.debounceMs ?? 250);
    timer.unref();
  };
  const attach = (directory: string, recursive: boolean, changed: (name: string | null) => void) => {
    let inode: number;
    try { const info = statSync(directory); if (!info.isDirectory()) return false; inode = info.ino; } catch { return false; }
    const old = watchers.get(directory);
    if (old?.inode === inode) return true;
    if (old) { old.watcher.close(); watchers.delete(directory); }
    const baseline = startupSnapshot(directory, recursive);
    try {
      const watcher = watch(directory, { recursive, persistent: false }, (_type, filename) => {
        if (!closed) changed(filename === null ? null : filename.toString());
      });
      watchers.set(directory, { watcher, inode });
      watcher.on('error', () => { watcher.close(); if (watchers.get(directory)?.watcher === watcher) watchers.delete(directory); });
      const check = setTimeout(() => {
        startupChecks.delete(check);
        if (closed || watchers.get(directory)?.watcher !== watcher) return;
        const current = startupSnapshot(directory, recursive);
        // A broad hint asks clients to compare their cursor without extending
        // the bounded scan merely to discover an exact thread identifier.
        if (baseline.truncated || current.truncated) { changed(null); return; }
        for (const name of new Set([...baseline.values.keys(), ...current.values.keys()])) {
          if (baseline.values.get(name) !== current.values.get(name)) changed(name);
        }
      }, 250);
      startupChecks.add(check); check.unref();
      return true;
    } catch { return false; }
  };
  const ensureParent = (directory: string) => {
    let parent = dirname(directory);
    while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent);
    attach(parent, false, () => arm());
  };
  const databaseChange=(name:string)=>{
    if(!changedFile(join(codexHome,name)))return;
    const file=name.replace(/-wal$/, '');
    const source=file==='state_5.sqlite'?'state':file==='thread_history_1.sqlite'?'history':'unknown';
    if(options.changedThreads){databases.add(source);schedule();}
    else queue('session');
  };
  // Directory FSEvents on macOS can report writes to an existing WAL only
  // when its writer closes. Watch those two inodes directly as well. Keep
  // the parent watch to catch creation, checkpoint replacement and removal.
  const watchWal=(name:string)=>{
    if(process.platform!=='darwin'||!options.changedThreads||closed)return;
    const path=join(codexHome,name),old=watchers.get(path);
    let stat;
    try{stat=lstatSync(path,{throwIfNoEntry:false});}catch{return;}
    if(old&&old.inode===stat?.ino)return;
    if(old){old.watcher.close();watchers.delete(path);}
    if(!stat?.isFile())return;
    try{
      const watcher=watch(path,{persistent:false},event=>{
        if(closed||watchers.get(path)?.watcher!==watcher)return;
        databaseChange(name);
        if(event==='rename')watchWal(name);
      });
      watchers.set(path,{watcher,inode:stat.ino});
      watcher.on('error',()=>{
        watcher.close();
        if(watchers.get(path)?.watcher===watcher)watchers.delete(path);
      });
    }catch{ /* The parent watch and normal rearm remain available. */ }
  };
  const arm = () => {
    if (closed) return;
    if (!attach(codexHome, false, name => {
      if (name === null) {queue('session');options.onQueueChange?.();}
      else if (/^queue_\d+\.sqlite(?:-wal)?$/.test(name) && changedFile(join(codexHome,name))) options.onQueueChange?.();
      else if (/^(?:state_\d+|thread_history_\d+)\.sqlite(?:-wal)?$/.test(name)) {
        if(name==='state_5.sqlite-wal'||name==='thread_history_1.sqlite-wal')watchWal(name);
        databaseChange(name);
      }
      else if (['.codex-global-state.json', 'session_index.jsonl'].includes(name) && changedFile(join(codexHome, name))) {
        queue('session');
        options.onCatalogChange?.();
      }
      if (name === null || ['sessions', 'archived_sessions'].includes(name)) {
        const directory = name === null ? undefined : join(codexHome, name);
        const previous = directory ? watchers.get(directory)?.inode : undefined;
        arm();
        // macOS can deliver a directory's creation event after a watcher starts.
        // An existing, unchanged watch is not evidence of a new source change.
        if (directory && previous !== watchers.get(directory)?.inode) queue('session');
      }
    })) ensureParent(codexHome);
    watchWal('state_5.sqlite-wal');
    watchWal('thread_history_1.sqlite-wal');
    for (const root of ['sessions', 'archived_sessions']) {
      attach(join(codexHome, root), true, name => {
        if (name === null) return queue('session');
        if (!basename(name).endsWith('.jsonl') || !changedFile(join(codexHome, root, name))) return;
        queue('session', rolloutThread.exec(basename(name))?.[1]);
      });
    }
    if (!attach(documentsDirectory, false, name => {
      if (name === null || validThread.test(name)) options.onInventoryChange?.();
      if (name === null || name === '.results') {
        const previous = watchers.get(results)?.inode;
        arm();
        if (name === null || previous !== watchers.get(results)?.inode) queue('documents');
      }
    })) ensureParent(documentsDirectory);
    attach(results, true, name => {
      if (name === null || basename(name) === 'manifest.json') options.onInventoryChange?.();
      if (name === null) return queue('documents');
      const path = relative(results, resolve(results, name)).split(/[\\/]/);
      if ((path.length!==3&&path.length!==4)||!/^result\.[a-z0-9]{1,16}$/i.test(path.at(-1)!)) return;
      const output = resolve(results, name);
      if (!changedFile(output)) return;
      const thread = validThread.test(path[0]) ? path[0] : undefined;
      if (thread && options.onResultFile) returnedFiles.set(output, thread);
      queue('documents', thread);
    });
  };
  arm();
  // Retry a lost directory watch after atomic root replacement or a temporary
  // watch limit. This checks a handful of directories, never scans histories.
  const retry = setInterval(arm, 5000); retry.unref();
  return { close() {
    if (closed) return;
    closed = true;
    clearInterval(retry);
    if (timer) clearTimeout(timer);
    for (const check of startupChecks) clearTimeout(check);
    startupChecks.clear();
    pending.clear();
    databases.clear();
    stamps.clear();
    for (const { watcher } of watchers.values()) watcher.close();
    watchers.clear();
  } };
}
