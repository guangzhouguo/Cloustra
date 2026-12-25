import {watch, type FSWatcher, type Stats, type Dirent, type Dir} from 'node:fs';
import {lstat, opendir, realpath} from 'node:fs/promises';
import {basename, join, relative, resolve, sep} from 'node:path';
import {fileSearchFsFlags as flags, safeSearchPathSyntax, sameSearchPath, unsafeSearchFileName, withinSearchRoot as inside} from './file-search-fs-safety.js';
import {compileFileIndexQuery} from './file-search-builtin-predicate.js';
import {builtinFileTypes, canReadBuiltinContent, readBuiltinFileContent, verifiedBuiltinFileTypes} from './file-search-builtin-content.js';

interface Options {
  roots: readonly string[]; maxEntries?: number; maxDirectories?: number; maxDepth?: number;
  ttlMs?: number; maxContentFiles?: number;
}
type PartialReason = 'scan'|'content'|'limit';
interface Stream {path?(value:string):void; truncated?():void; partial?(reason:PartialReason):void}
type Operation = 'find'|'metadata';
type Row = {path:string; name:string; types:string[]; folder:boolean; version:string};
type Content = Awaited<ReturnType<typeof readBuiltinFileContent>>;
const packageName = /\.(?:app|bundle|framework|plugin|kext|appex|xpc|workflow|action|pkg|mpkg|prefpane|qlgenerator|saver|photoslibrary|photolibrary|musiclibrary|imovielibrary|fcpbundle|xcassets|xcworkspace|xcodeproj|playground|rtfd|pages|numbers|key)$/iu;
const generatedDirectories = new Set(['node_modules','__pycache__','site-packages']);
const forbidden = () => Object.assign(new Error('File is outside the approved index scope'), {code:'EACCES'});
const stale = () => Object.assign(new Error('File changed during index inspection'), {code:'ESTALE'});
const partialCount = () => Object.assign(new Error('Local index coverage is partial'), {code:'EBUTLERPARTIAL'});
const version = (s: Stats) => [s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':');
function limit(value:number|undefined, fallback:number, ceiling:number) {
  return Number.isFinite(value) ? Math.max(1, Math.min(ceiling,Math.floor(value!))) : fallback;
}
function xml(text:string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu,'')
    .replace(/&/gu,'&amp;').replace(/</gu,'&lt;').replace(/>/gu,'&gt;');
}
function notify() {
  let wake!: () => void;
  const ready = new Promise<void>(resolve => {wake=resolve;});
  return {ready,wake};
}
function waitFor<T>(task:Promise<T>, signal:AbortSignal):Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve,reject) => {
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    task.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

async function packageDirectory(path:string,signal:AbortSignal) {
  if (packageName.test(basename(path))) return true;
  try {
    const contents=join(path,'Contents');
    if (!(await lstat(contents)).isDirectory()) return false;
    if (process.platform==='win32' && typeHidden(await flags(contents,signal),true)) return true;
    return (await lstat(join(path,'Contents','Info.plist'))).isFile();
  }
  catch(error) {
    if (['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??'')) return false;
    throw error;
  }
}
function typeHidden(attrs:Awaited<ReturnType<typeof flags>>, folder:boolean) {
  return attrs.hidden || attrs.alias || attrs.dataless || (folder && attrs.bundle);
}

interface Snapshot {
  scope:string;root:string;version:string;started:number;rows:Row[];controller:AbortController;
  changed:ReturnType<typeof notify>;refs:number;done:boolean;partial:boolean;limited:boolean;dirty:boolean;watchLimited:boolean;
}
type BodyJob = {controller:AbortController;refs:number;task:Promise<Content>};

export function createBuiltinIndex(options:Options) {
  const roots=[...new Set(options.roots.filter(path=>safeSearchPathSyntax(path)).map(path=>resolve(path)))];
  const maxEntries=limit(options.maxEntries,24_000,80_000), maxDirectories=limit(options.maxDirectories,2000,5000);
  const maxDepth=limit(options.maxDepth,16,64), ttl=limit(options.ttlMs,30_000,300_000);
  const maxContent=limit(options.maxContentFiles,24,100);
  const snapshots=new Map<string,Snapshot>(), watchers=new Map<string,FSWatcher>();
  const cache=new Map<string,{data:Content;bytes:number}>(), jobs=new Map<string,BodyJob>();
  let cacheBytes=0,closed=false,bodySlots=0;
  const slotWait=new Set<() => void>();

  function invalidate(path?:string) {
    for (const snap of snapshots.values()) if (!path || inside(snap.scope,path) || inside(path,snap.scope)) snap.dirty=true;
    if (!path) { cache.clear();cacheBytes=0; }
  }
  function observe(root:string) {
    if (watchers.has(root)) return true;
    if (closed || watchers.size>=512) return false;
    try {
      const watcher=watch(root,{recursive:process.platform==='darwin'||process.platform==='win32',persistent:false},(_kind,name)=>{
        if (name && name.split(sep).some(part=>part.startsWith('.')||generatedDirectories.has(part))) return;
        invalidate(name?join(root,name):root);
      });
      watchers.set(root,watcher);
      watcher.on('error',()=>{watcher.close();invalidate(root);});
      watcher.on('close',()=>{if (watchers.get(root)===watcher) watchers.delete(root);});
      return true;
    } catch {return false;}
  }
  async function authorize(input:string,signal:AbortSignal) {
    signal.throwIfAborted();
    if (closed || !safeSearchPathSyntax(input)) throw forbidden();
    const path=resolve(input);
    let root:string|undefined;
    for (const approved of roots) {
      // realpath may canonicalize macOS's /var or /tmp. Never follow the configured
      // root itself if it has become a symlink. Re-check authorization on every run.
      let actual:string;
      try {
        if (process.platform==='win32' && typeHidden(await flags(approved,signal),true)) continue;
        if (!(await lstat(approved)).isDirectory()) continue;
        actual=await realpath(approved);
      } catch {signal.throwIfAborted();continue;}
      if (inside(actual,path) && (!root||root.length>actual.length)) root=actual;
    }
    if (!root || root.split(sep).some(part=>part.startsWith('.')||packageName.test(part))) throw forbidden();
    const pieces=relative(root,path).split(sep).filter(Boolean);
    if (pieces.length>64 || pieces.some(part=>part.startsWith('.')||generatedDirectories.has(part)) ||
        pieces.slice(0,-1).some(part=>packageName.test(part))) throw forbidden();
    if (process.platform==='win32') {
      const attr=await flags(path,signal,root);
      if (typeHidden(attr,false)) throw forbidden();
    }
    if (!sameSearchPath(await realpath(path),path)) throw forbidden();
    let dir=root;
    for (const part of ['',...pieces.slice(0,-1)]) {
      if (part) dir=join(dir,part);
      const stat=await lstat(dir);
      if (!stat.isDirectory() || typeHidden(await flags(dir,signal),true) || await packageDirectory(dir,signal)) throw forbidden();
    }
    signal.throwIfAborted();
    return {root,path};
  }
  async function directoryEntry(path:string,item:Dirent,signal:AbortSignal,root:string):Promise<Row|undefined> {
    if (!item.isFile() && !item.isDirectory()) return;
    const attr=await flags(path,signal,root);
    if (typeHidden(attr,item.isDirectory()) || (item.isFile() && unsafeSearchFileName(item.name))) return;
    const stat=await lstat(path),folder=stat.isDirectory();
    if (folder!==item.isDirectory() || (!folder && (!stat.isFile()||stat.nlink!==1 || (process.platform!=='win32' && (stat.mode&0o111))))) return;
    if (folder && await packageDirectory(path,signal)) return;
    return {path,name:item.name,types:builtinFileTypes(path,folder),folder,version:version(stat)};
  }
  async function walk(snap:Snapshot) {
    const signal=snap.controller.signal;
    type Directory = {path:string;depth:number;handle?:Dir};
    const queue:Directory[]=[{path:snap.scope,depth:0}], opened=new Set<Dir>();
    let examined=0,discovered=1;
    const quantum=Math.min(96,Math.max(8,Math.floor(maxEntries/12)));
    const publish=()=>{const old=snap.changed;snap.changed=notify();old.wake();};
    try {
      for (let cursor=0; cursor<queue.length; cursor++) {
        signal.throwIfAborted();
        if (examined>=maxEntries) {snap.limited=true;break;}
        const directory=queue[cursor],{path,depth}=directory;
        try {
          if (typeHidden(await flags(path,signal,snap.root),true) || !sameSearchPath(await realpath(path),path) ||
              !(await lstat(path)).isDirectory() || await packageDirectory(path,signal)) {snap.partial=true;continue;}
          // Linux's non-recursive inotify registrations cover only directories the
          // bounded walker actually accepted. Never recursively watch a skipped tree.
          if (process.platform==='linux' && !observe(path)) snap.watchLimited=true;
          const dir=directory.handle??await opendir(path);
          opened.add(dir);
          let exhausted=false;
          for(let sent=0;sent<quantum && examined<maxEntries && !exhausted;) {
            const batch:Dirent[]=[];
            for(let i=0;i<24 && sent<quantum && examined<maxEntries;i++) {
              signal.throwIfAborted();
              const item=await dir.read();
              if (!item) {exhausted=true;break;}
              sent++;examined++;
              if (item.name.startsWith('.') || item.isSymbolicLink() || (item.isDirectory() && packageName.test(item.name))) continue;
              if (item.isDirectory() && generatedDirectories.has(item.name)) {snap.partial=true;continue;}
              batch.push(item);
            }
            const rows=await Promise.all(batch.map(async item=>{
              try {return await directoryEntry(join(path,item.name),item,signal,snap.root);}
              catch {signal.throwIfAborted();snap.partial=true;return undefined;}
            }));
            for (const row of rows) if (row) {
              snap.rows.push(row);
              if (row.folder) {
                if (depth+1>=maxDepth || discovered>=maxDirectories) snap.limited=true;
                else {queue.push({path:row.path,depth:depth+1});discovered++;}
              }
            }
            publish();
          }
          // Interleave wide directories with their already discovered siblings. Keep
          // only a bounded set of open OS enumeration cursors under very broad roots.
          if (!exhausted && examined<maxEntries && opened.size<=24) queue.push({...directory,handle:dir});
          else {
            if (!exhausted) snap.limited=true;
            opened.delete(dir);await dir.close();
          }
        } catch {signal.throwIfAborted();snap.partial=true;}
      }
    } finally {
      await Promise.allSettled([...opened].map(dir=>dir.close()));
      snap.done=true;publish();
    }
  }
  async function acquire(scope:string,root:string,signal:AbortSignal) {
    const stat=await lstat(scope);
    if (!stat.isDirectory() || typeHidden(await flags(scope,signal),true) || await packageDirectory(scope,signal)) throw forbidden();
    const watched=observe(root);
    let snap=snapshots.get(scope);
    if (!snap || snap.controller.signal.aborted || (snap.done && (snap.dirty || snap.version!==version(stat) || Date.now()-snap.started>=ttl))) {
      if (!snap && snapshots.size>=24) {
        for (const [key,old] of snapshots) if (!old.refs) {old.controller.abort();snapshots.delete(key);break;}
        if (snapshots.size>=24) throw partialCount();
      }
      snap={scope,root,version:version(stat),started:Date.now(),rows:[],controller:new AbortController(),
        changed:notify(),refs:0,done:false,partial:false,limited:false,dirty:false,watchLimited:!watched};
      snapshots.set(scope,snap);
      void walk(snap).catch(()=>{});
    }
    snap.refs++;
    return snap;
  }
  async function withSlot<T>(signal:AbortSignal,fn:()=>Promise<T>) {
    while(bodySlots>=2) {
      const gate=notify();slotWait.add(gate.wake);
      try {await waitFor(gate.ready,signal);} finally {slotWait.delete(gate.wake);}
    }
    signal.throwIfAborted();bodySlots++;
    try {return await fn();} finally {bodySlots--;for(const wake of slotWait) wake();}
  }
  async function body(row:Row,signal:AbortSignal,metadataOnly:boolean):Promise<Content> {
    const key=(metadataOnly?"meta:":"body:")+row.path+'\0'+row.version;
    if (unsafeSearchFileName(row.name) || (process.platform==='win32' && typeHidden(await flags(row.path,signal),false))) throw forbidden();
    const stat=await lstat(row.path);
    if (version(stat)!==row.version || stat.nlink!==1 || !stat.isFile() || (process.platform!=='win32' && (stat.mode&0o111)) || !sameSearchPath(await realpath(row.path),row.path)) throw stale();
    const cached=cache.get(key) ?? (metadataOnly ? cache.get('body:'+row.path+'\0'+row.version) : undefined);
    if (cached) {
      await authorize(row.path,signal);
      if(typeHidden(await flags(row.path,signal),false)) throw forbidden();
      return cached.data;
    }
    let job=jobs.get(key);
    if (!job || job.controller.signal.aborted) {
      const controller=new AbortController();
      const task=withSlot(controller.signal,async()=>{
        // A directory may have become hidden or acquired package flags since discovery.
        await authorize(row.path,controller.signal);
        if (typeHidden(await flags(row.path,controller.signal),false)) throw forbidden();
        const data=await readBuiltinFileContent(row.path,stat,controller.signal,metadataOnly);
        controller.signal.throwIfAborted();
        if (!sameSearchPath(await realpath(row.path),row.path) || version(await lstat(row.path))!==row.version) throw stale();
        const bytes=Buffer.byteLength(data.text)+Buffer.byteLength(data.title)+data.authors.join('').length*2;
        if (bytes<=512*1024 && !closed) {
          cache.set(key,{data,bytes});cacheBytes+=bytes;
          while(cache.size>192 || cacheBytes>6*1024*1024) {
            const first=cache.keys().next().value!;cacheBytes-=cache.get(first)!.bytes;cache.delete(first);
          }
        }
        return data;
      });
      job={controller,task,refs:0};jobs.set(key,job);
      const current=job;
      void task.finally(()=>{if(jobs.get(key)===current)jobs.delete(key);}).catch(()=>{});
    }
    job.refs++;
    try{return await waitFor(job.task,signal);}finally{if (--job.refs===0 && signal.aborted)job.controller.abort();}
  }
  async function search(args:string[],signal:AbortSignal,stream?:Stream) {
    const count=args[0]==='-count';
    if (!count && args[0]!=='-0') throw new Error('Unsupported local file-index output');
    const scopes:string[]=[];
    let pos=1;
    while (args[pos]==='-onlyin' && pos+1<args.length) {scopes.push(args[pos+1]);pos+=2;}
    if (!scopes.length || scopes.length>32 || args[pos]!=='-literal' || pos+2!==args.length) throw forbidden();
    const predicate=compileFileIndexQuery(args[pos+1]);
    const accepted=await Promise.all([...new Set(scopes)].map(path=>authorize(path,signal)));
    const unique=[...new Map(accepted.map(scope=>[scope.path,scope])).values()];
    const selected=unique.filter(({path})=>!unique.some(other=>other.path!==path && inside(other.path,path)));
    const emitted=new Set<string>(), partial=new Set<PartialReason>();
    const stop=new AbortController(), active=AbortSignal.any([signal,stop.signal]);
    let resultLimit=false;
    const note=(reason:PartialReason)=>{
      if (partial.has(reason)) return;
      partial.add(reason);
      if (stream?.partial) stream.partial(reason);
      else stream?.truncated?.();
    };
    const match=(row:Row)=>{
      if (emitted.has(row.path) || active.aborted) return;
      if (!count && emitted.size>=32) {resultLimit=true;stream?.truncated?.();stop.abort();return;}
      emitted.add(row.path);
      if (!count) stream?.path?.(row.path);
    };
    const scanScope=async ({path,root}:{path:string;root:string}) => {
      let snap:Snapshot;
      try {snap=await acquire(path,root,active);}
      catch(error) {
        active.throwIfAborted();
        if ((error as NodeJS.ErrnoException).code==='EBUTLERPARTIAL') {note('limit');return;}
        throw error;
      }
      const fromCache=snap.done;
      const accept=async(row:Row)=>{
        if (!count && (fromCache || snap.dirty)) {
          try {
            // Cached discovery can race with a rename, chmod, or a newly hidden ancestor.
            // Recheck before an old row is sent to a stream, including filename-only rows.
            await authorize(row.path,active);
            const attr=await flags(row.path,active,root),current=await lstat(row.path);
            if (version(current)!==row.version || typeHidden(attr,row.folder) ||
                (row.folder ? !current.isDirectory() || await packageDirectory(row.path,active) :
                  !current.isFile() || current.nlink!==1 || (process.platform!=='win32' && (current.mode&0o111)))) throw stale();
          } catch {
            active.throwIfAborted();snap.dirty=true;note('scan');return;
          }
        }
        match(row);
      };
      const tasks:Promise<void>[]=[];
      let index=0, scheduled=0;
      try {
        while(!active.aborted) {
          const ready=snap.changed.ready;
          while(index<snap.rows.length && !active.aborted) {
            const row=snap.rows[index++];
            const outcome=predicate.match(row);
            if (outcome===true) await accept(row);
            else if (outcome==='needs_content') {
              if (row.folder || !canReadBuiltinContent(row.path)) {
                if (!row.folder && row.types.some(type=>['public.text','public.composite-content','public.presentation','public.spreadsheet'].includes(type)))
                  note('content');
                if (predicate.match({...row,title:'',authors:[],text:''})===true) await accept(row);
              } else if (scheduled>=maxContent) note('content');
              else {
                scheduled++;
                // Evaluate text in separate slots while subsequent names keep streaming.
                tasks.push(body(row,active,!predicate.usesText).then(contents=>{
                  if (active.aborted) return;
                  if (contents.limited) note('content');
                  if (predicate.match({...row,...contents})===true) return accept(row);
                }).catch(()=>{if (!active.aborted) note('content');}));
              }
            }
          }
          if (snap.done) break;
          if (!active.aborted) await waitFor(ready,active);
        }
        if (snap.partial || snap.dirty || (fromCache && snap.watchLimited)) note('scan');
        if (snap.limited) note('limit');
        await Promise.all(tasks);
      } finally {
        if (--snap.refs===0 && !snap.done && signal.aborted) {snap.controller.abort();if(snapshots.get(path)===snap)snapshots.delete(path);}
      }
    };
    try {await Promise.all(selected.map(scanScope));}
    catch(error) {if (!resultLimit || signal.aborted) throw error;}
    finally {stop.abort();}
    signal.throwIfAborted();
    if (partial.size && !stream?.partial && (count || (!stream?.truncated && !emitted.size))) throw partialCount();
    return count?String(emitted.size):[...emitted].map(path=>path+'\0').join('');
  }
  async function metadata(args:string[],signal:AbortSignal) {
    if (args.length<3 || args[0]!=='-plist' || args[1]!=='-' || (args.length-3)%2) throw forbidden();
    const requested=new Set<string>();
    for (let i=2;i<args.length-1;i+=2) {
      if (args[i]!=='-name' || !['kMDItemTitle','kMDItemAuthors','kMDItemFSInvisible','kMDItemContentTypeTree'].includes(args[i+1])) throw forbidden();
      requested.add(args[i+1]);
    }
    const {path}=await authorize(args.at(-1)!,signal);
    const stat=await lstat(path),folder=stat.isDirectory(),attrs=await flags(path,signal);
    if (!folder && (!stat.isFile()||stat.nlink!==1||unsafeSearchFileName(basename(path)))) throw forbidden();
    if (attrs.dataless) throw forbidden();
    const bundled=folder && (attrs.bundle || await packageDirectory(path,signal));
    const types=attrs.alias?['com.apple.alias-file']: bundled?['com.apple.package','public.directory','public.item']:
      folder?builtinFileTypes(path,true):attrs.hidden?[]:process.platform!=='win32' && (stat.mode&0o111)?['public.executable']:await verifiedBuiltinFileTypes(path,stat,signal);
    let title='',authors:string[]=[];
    if (!folder && !attrs.hidden && !attrs.alias && types.length && !types.includes('public.executable') && canReadBuiltinContent(path) &&
        (requested.has('kMDItemTitle') || requested.has('kMDItemAuthors'))) {
      const content=await body({path,name:basename(path),types,folder,version:version(stat)},signal,true);
      title=content.title;authors=content.authors;
    }
    signal.throwIfAborted();
    const array=(values:readonly string[])=>'<array>'+values.map(t=>'<string>'+xml(t)+'</string>').join('')+'</array>';
    const fields:Record<string,string>={kMDItemTitle:'<string>'+xml(title)+'</string>',kMDItemAuthors:array(authors),
      kMDItemContentTypeTree:array(types),kMDItemFSInvisible:attrs.hidden?'<true/>':'<false/>'};
    return '<plist version="1.0"><dict>'+[...requested].map(key=>'<key>'+key+'</key>'+fields[key]).join('')+'</dict></plist>';
  }
  async function run(operation:Operation,args:string[],signal:AbortSignal=new AbortController().signal,stream?:Stream) {
    signal.throwIfAborted();
    if (operation==='find') return search(args,signal,stream);
    if (operation==='metadata') return metadata(args,signal);
    throw new Error('Only local index queries and metadata reads are supported');
  }
  function close() {
    closed=true;
    for (const watcher of watchers.values()) watcher.close();
    for (const snap of snapshots.values()) snap.controller.abort();
    for (const job of jobs.values()) job.controller.abort();
    watchers.clear();snapshots.clear();cache.clear();cacheBytes=0;
  }
  return {run,invalidate,close};
}
