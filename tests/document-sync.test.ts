import {afterEach,expect,it,vi} from 'vitest';
import {watch} from 'node:fs';
import {stat as readStat,mkdir,mkdtemp,writeFile,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {watchDocumentSources} from '../src/server/uw/document-sync.js';

vi.mock('node:fs',async importOriginal=>{
 const fs=await importOriginal<typeof import('node:fs')>();
 return {...fs,watch:vi.fn(fs.watch)};
});
vi.mock('node:fs/promises',async importOriginal=>{
 const fs=await importOriginal<typeof import('node:fs/promises')>();
 return {...fs,stat:vi.fn(fs.stat)};
});
const cleanups:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup();});
async function fixture(){const folder=await mkdtemp(join(tmpdir(),'document-sync-'));cleanups.push(()=>rm(folder,{recursive:true,force:true}));const path=join(folder,'result.png');await writeFile(path,'first');return {folder,path};}
it('never watches or stats macOS Downloads originals on inventory, refresh or reconnect but still tracks local results',async()=>{
 const {folder,path}=await fixture(),downloads=join(folder,'Downloads'),nested=join(downloads,'reports');
 await mkdir(nested,{recursive:true});
 const original=join(downloads,'notes.md'),report=join(nested,'report.md');
 await writeFile(original,'notes');await writeFile(report,'report');
 vi.stubEnv('HOME',folder);vi.stubEnv('USERPROFILE',folder);
 vi.stubGlobal('process',Object.create(process,{platform:{value:'darwin'}}));
 cleanups.push(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
 const arm=vi.mocked(watch).mockClear(),stat=vi.mocked(readStat).mockClear(),onChange=vi.fn();
 const sources=[original,path];let online=true;
 const syncSources=vi.fn(async()=>sources.map(file=>({threadId:'a',path:file})));
 const enabled=vi.fn(()=>online);
 const stop=watchDocumentSources({documents:{syncSources},enabled,onChange,intervalMs:10});cleanups.push(stop);
 await vi.waitFor(()=>expect(stat).toHaveBeenCalledWith(path));
 sources.push(report);stop.refresh();
 await vi.waitFor(()=>expect(syncSources).toHaveBeenCalledTimes(2));
 online=false;enabled.mockClear();await vi.waitFor(()=>expect(enabled).toHaveReturnedWith(false));
 onChange.mockClear();await writeFile(path,'updated local result');online=true;
 await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('a'));
 const watched=arm.mock.calls.map(([dir])=>dir);
 expect(watched).not.toContain(downloads);
 expect(watched).not.toContain(nested);
 expect(stat).not.toHaveBeenCalledWith(original);
 expect(stat).not.toHaveBeenCalledWith(report);
});
it.each(['EPERM','EACCES'])('stops observing a denied folder through refreshes and reconnects (%s)',async code=>{
 const blocked=await fixture(),other=await fixture(),onChange=vi.fn();
 const denied=Object.assign(Error('denied'),{code});
 const arm=vi.mocked(watch).mockClear().mockImplementationOnce(()=>{throw denied;});
 const stat=vi.mocked(readStat).mockClear();
 let enabled=true;
 const sources=[{threadId:'a',path:blocked.path},{threadId:'b',path:other.path}];
 const syncSources=vi.fn(async()=>[...sources]);
 const stop=watchDocumentSources({documents:{syncSources},enabled:()=>enabled,onChange,intervalMs:10,registryMs:25});cleanups.push(stop);
 await vi.waitFor(()=>expect(stat).toHaveBeenCalledWith(other.path));
 enabled=false;await new Promise(resolve=>setTimeout(resolve,40));enabled=true;stop.refresh();
 await writeFile(other.path,'another version');
 await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('b'));
 expect(arm.mock.calls.filter(([root])=>root===blocked.folder)).toHaveLength(1);
 expect(stat).not.toHaveBeenCalledWith(blocked.path);
 sources.shift();stop.refresh();await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('a'));
 sources.push({threadId:'a',path:blocked.path});stop.refresh();
 await vi.waitFor(()=>expect(stat).toHaveBeenCalledWith(blocked.path));
});
it('does not poll a file denied by stat or report it as deleted',async()=>{
 const {path}=await fixture(),onChange=vi.fn();
 const stat=vi.mocked(readStat).mockClear();
 const syncSources=vi.fn(async()=>[{threadId:'a',path}]);
 const stop=watchDocumentSources({documents:{syncSources},enabled:()=>true,onChange,intervalMs:10,registryMs:30});cleanups.push(stop);
 await vi.waitFor(()=>expect(stat).toHaveBeenCalledWith(path));
 stat.mockClear().mockRejectedValueOnce(Object.assign(Error('denied'),{code:'EPERM'}));syncSources.mockClear();
 await vi.waitFor(()=>expect(syncSources.mock.calls.length).toBeGreaterThan(3));
 expect(stat).toHaveBeenCalledTimes(1);expect(onChange).not.toHaveBeenCalled();
});
it('notifies both owning chats when an existing file is atomically replaced, without rewriting files',async()=>{
  const {folder,path}=await fixture(),onChange=vi.fn();
  const syncSources=vi.fn(async()=>[{threadId:'a',path},{threadId:'b',path}]);
  const stop=watchDocumentSources({documents:{syncSources},enabled:()=>true,onChange,intervalMs:15});cleanups.push(stop);
  await vi.waitFor(()=>expect(syncSources).toHaveBeenCalled());await new Promise(r=>setTimeout(r,45));expect(onChange).not.toHaveBeenCalled();
  const replacement=join(folder,'next');await writeFile(replacement,'other');await rename(replacement,path);
  await vi.waitFor(()=>expect(onChange.mock.calls.map(c=>c[0]).sort()).toEqual(['a','b']));
  await new Promise(r=>setTimeout(r,45));expect(onChange).toHaveBeenCalledTimes(2);
  await rm(path);await vi.waitFor(()=>expect(onChange).toHaveBeenCalledTimes(4));
  await writeFile(path,'again');await vi.waitFor(()=>expect(onChange).toHaveBeenCalledTimes(6));
  stop();await writeFile(path,'last');await new Promise(r=>setTimeout(r,45));expect(onChange).toHaveBeenCalledTimes(6);
});
it('pauses without connected clients and catches up on return',async()=>{
  const {path}=await fixture();let enabled=false;const onChange=vi.fn(),syncSources=vi.fn(async()=>[{threadId:'a',path}]);
  cleanups.push(watchDocumentSources({documents:{syncSources},enabled:()=>enabled,onChange,intervalMs:15}));
  await new Promise(r=>setTimeout(r,45));expect(syncSources).not.toHaveBeenCalled();
  enabled=true;await vi.waitFor(()=>expect(syncSources).toHaveBeenCalled());await new Promise(r=>setTimeout(r,30));
  enabled=false;await writeFile(path,'updated during sleep');await new Promise(r=>setTimeout(r,45));expect(onChange).not.toHaveBeenCalled();
  enabled=true;await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('a'));
});
it('notifies newly added and removed space entries after the first inventory without endless repeats',async()=>{
  const {path}=await fixture();let sources:Array<{threadId:string;path:string}>=[];const onChange=vi.fn(),syncSources=vi.fn(async()=>sources);
  cleanups.push(watchDocumentSources({documents:{syncSources},enabled:()=>true,onChange,intervalMs:15,registryMs:20}));
  await vi.waitFor(()=>expect(syncSources).toHaveBeenCalledTimes(1));
  sources=[{threadId:'new-chat',path}];await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('new-chat'));
  await new Promise(r=>setTimeout(r,60));expect(onChange).toHaveBeenCalledTimes(1);
  sources=[];await vi.waitFor(()=>expect(onChange).toHaveBeenCalledTimes(2));
});

it('leaves idle paths alone and checks only the source named by a directory event',async()=>{
 const {folder,path}=await fixture(),other=join(folder,'other.md');
 await writeFile(other,'unchanged');
 const stat=vi.mocked(readStat);stat.mockClear();
 const syncSources=vi.fn(async()=>[{threadId:'a',path},{threadId:'b',path:other}]),onChange=vi.fn();
 cleanups.push(watchDocumentSources({documents:{syncSources},enabled:()=>true,onChange,intervalMs:15}));
 await vi.waitFor(()=>expect(stat).toHaveBeenCalledWith(other));
 stat.mockClear();
 await new Promise(r=>setTimeout(r,90));
 expect(stat.mock.calls.filter(([file])=>file===path||file===other)).toEqual([]);
 await writeFile(path,'changed');
 await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('a'));
 expect(stat).not.toHaveBeenCalledWith(other);
 expect(onChange).not.toHaveBeenCalledWith('b');
});

it('coalesces inventory notifications and picks up a new source without waiting for a periodic scan',async()=>{
 const {path}=await fixture(),onChange=vi.fn();
 let sources:Array<{threadId:string;path:string}>=[];
 const syncSources=vi.fn(async()=>sources);
 const stop=watchDocumentSources({documents:{syncSources},enabled:()=>true,onChange,intervalMs:15});
 cleanups.push(stop);
 await vi.waitFor(()=>expect(syncSources).toHaveBeenCalledTimes(1));
 sources=[{threadId:'new',path}];
 stop.refresh();stop.refresh();
 await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('new'));
 expect(syncSources).toHaveBeenCalledTimes(2);
});

it('waits for missing source directories without rescanning their files',async()=>{
 const {folder}=await fixture(),missing=join(folder,'missing'),path=join(missing,'notes.md'),onChange=vi.fn();
 const stat=vi.mocked(readStat);stat.mockClear();
 cleanups.push(watchDocumentSources({documents:{syncSources:async()=>[{threadId:'a',path}]},enabled:()=>true,onChange,intervalMs:15}));
 await vi.waitFor(()=>expect(stat).toHaveBeenCalledWith(path));stat.mockClear();
 await new Promise(r=>setTimeout(r,90));expect(stat).not.toHaveBeenCalledWith(path);
 await mkdir(missing);await writeFile(path,'new');
 await vi.waitFor(()=>expect(onChange).toHaveBeenCalledWith('a'));
});
