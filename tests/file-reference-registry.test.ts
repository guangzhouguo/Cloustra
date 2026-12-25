import {it,expect,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {DatabaseSync} from 'node:sqlite';
import {CodexAdapter} from '../src/server/adapters/codex';
import {CodexHistoryReader} from '../src/server/adapters/codex-history-reader';
import {UwDocuments} from '../src/server/uw/documents';import {FileManager} from '../src/server/uw/file-manager';
import {SessionFileStore} from '../src/server/uw/session-files';
import {randomUUID} from 'node:crypto';
import {FileReferenceRegistry} from '../src/server/uw/file-reference-registry';import {FileLibrary} from '../src/server/uw/file-library';
const thread='11111111-1111-4111-8111-111111111111';
it('registers producer outputs before catalogue reads and retains them across restart without rescanning chat',async()=>{
 const root=await mkdtemp(join(tmpdir(),'file-register-')),home=join(root,'codex');await mkdir(home);
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 state.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,archived INTEGER,history_mode TEXT,rollout_path TEXT,updated_at_ms INTEGER,updated_at INTEGER)');state.prepare('INSERT INTO threads VALUES (?,?,?,0,?,?,1,1)').run(thread,'files',root,'paginated',join(home,'missing.jsonl'));
 history.exec('CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT,PRIMARY KEY(thread_id,turn_id));CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,created_at_ms INTEGER,PRIMARY KEY(thread_id,turn_id,item_id))');history.prepare('INSERT INTO thread_turns VALUES (?,?,1,?)').run(thread,'turn','completed');
 const add=(id:string,ordinal:number,type:string,body:object)=>history.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?,?)').run(thread,'turn',id,ordinal,ordinal,type,JSON.stringify(body),ordinal);
 const archive=join(root,'bundle.zip');await writeFile(archive,'archive');add('archive',1,'agentMessage',{text:`[bundle](<${archive}>)`});for(let i=2;i<260;i++)add('tool-'+i,i,'commandExecution',{command:'synthetic'});
 const source=new CodexHistoryReader({codexHome:home}),read=vi.spyOn(source,'read'),docs=new UwDocuments({directory:join(root,'docs'),python:'/missing-python',assertThread:async id=>{const detail=await source.read(id,1,{metadataOnly:true});if(detail.session.archived)throw Error('archived');}}),settingsPath=join(root,'manager.json'),directory=settingsPath+'.sources',changes:string[]=[];
 let registry=new FileReferenceRegistry({directory,documents:docs,source,onChange:id=>changes.push(id)});
 const manager=new FileManager(docs,async()=>{throw Error('A catalogue must not read conversation history');},{settingsPath,registeredOnly:true,provenance:async()=>[]});
 try{
  registry.start();await registry.settled();read.mockClear();
  expect((await manager.catalog(thread,{})).items.map(item=>item.name)).toEqual(['bundle.zip']);expect(read.mock.calls.every(call=>call[2]?.metadataOnly)).toBe(true);
  const note=join(root,'created.txt');await writeFile(note,'only the producer knows this path');add('file-change',260,'fileChange',{status:'completed',changes:[{path:note,kind:{type:'add'},diff:'private source bytes'}]});
  registry.notify(thread);await registry.settled();expect((await manager.catalog(thread,{})).total).toBe(2);expect(read.mock.calls.some(call=>call[2]?.fileReferences)).toBe(false);
  await registry.close();registry=new FileReferenceRegistry({directory,documents:docs,source,onChange:id=>changes.push(id)});read.mockClear();registry.notify(thread);await registry.settled();expect(read.mock.calls.some(call=>call[2]?.fileReferences)).toBe(false);
  await rm(archive);add('deleted-file',261,'fileChange',{status:'completed',changes:[{path:archive,kind:{type:'delete'}}]});registry.notify(thread);await registry.settled();
  const files=(await manager.catalog(thread,{})).items;expect(files).toHaveLength(2);expect(files.find(file=>file.name==='bundle.zip')?.available).toBe(false);expect(changes.length).toBeGreaterThan(1);expect((await docs.list(thread)).items).toEqual([]);
 }finally{await registry.close();await source.close();await docs.close();history.close();state.close();await rm(root,{recursive:true,force:true});}
});

it('does not evict an earlier registered file when more than one thousand newer outputs arrive',async()=>{
 const root=await mkdtemp(join(tmpdir(),'file-retention-')),directory=join(root,'index'),docs=new UwDocuments({directory:join(root,'docs'),python:'/missing-python'}),library=new FileLibrary(docs,undefined,directory),session={id:thread,provider:'codex',cwd:root,archived:false} as any;
 try{const archive=join(root,'keep.zip');await writeFile(archive,'keep');await library.observe({session,items:[]},[archive],true);await library.observe({session,items:[]},Array.from({length:1001},(_,i)=>join(root,'new-'+i+'.zip')));const registered=await new FileLibrary(docs,async()=>{throw Error('no chat reads');},directory,true).discovered(thread);expect(registered).toHaveLength(1002);expect(registered.find(file=>file.name==='keep.zip')?.available).toBe(true);}finally{await docs.close();await rm(root,{recursive:true,force:true});}
});

it('aggregates registered producer files by original session and project and rechecks owner access',async()=>{
 const root=await mkdtemp(join(tmpdir(),'file-scope-')),other=randomUUID(),foreign=randomUUID(),directory=join(root,'manager.json.sources');let denied=false;
 const docs=new UwDocuments({directory:join(root,'docs'),python:'/missing-python',assertThread:async id=>{if(denied&&id===other)throw Error('revoked');}}),library=new FileLibrary(docs,undefined,directory),manager=new FileManager(docs,async()=>{throw Error('no chat reads');},{settingsPath:join(root,'manager.json'),registeredOnly:true,projectThreads:async()=>[thread,other],provenance:async()=>[]});
 try{
  for(const [id,name] of [[thread,'one.zip'],[other,'two.txt'],[foreign,'three.zip']]){const path=join(root,name);await writeFile(path,name);await library.observe({session:{id,provider:'codex',cwd:root,archived:false} as any,items:[]},[path],true);}
  expect((await manager.catalog(thread,{scope:'session'})).items.map(f=>f.name)).toEqual(['one.zip']);
  const project=await manager.catalog(thread,{scope:'project'});expect(project.total).toBe(2);expect(project.items.find(f=>f.name==='two.txt')?.threadId).toBe(other);
  expect((await manager.catalog(thread,{scope:'computer'})).total).toBe(3);
  const item=project.items.find(f=>f.threadId===other)!;expect((await manager.download(thread,item.id)).path).toBe(await realpath(join(root,'two.txt')));
  expect((await manager.open(thread,item.id)).name).toBe('two.txt');expect((await docs.list(thread)).items).toHaveLength(0);
  denied=true;expect((await manager.catalog(thread,{scope:'project'})).total).toBe(1);await expect(manager.download(thread,item.id)).rejects.toThrow();await expect(manager.open(thread,item.id)).rejects.toThrow();
 }finally{await docs.close();await rm(root,{recursive:true,force:true});}
});
it('lists an admitted session file only once after a producer references it',async()=>{
 const root=await mkdtemp(join(tmpdir(),'file-dedup-')),files=new SessionFileStore({dataDir:root,assertThread:()=>{},readContext:async()=>({sessionId:thread,cwd:root,projectRoots:[root]})}),docs=new UwDocuments({directory:join(root,'docs'),sessionFiles:files,python:'/missing-python'}),settingsPath=join(root,'manager.json'),library=new FileLibrary(docs,undefined,settingsPath+'.sources'),manager=new FileManager(docs,undefined,{settingsPath,registeredOnly:true,provenance:async()=>[]});
 try{const admitted=await files.admitBytes(thread,Buffer.from('archive'),'bundle.zip',{requestId:randomUUID(),purpose:'file'});await library.observe({session:{id:thread,provider:'codex',cwd:root,archived:false} as any,items:[]},[],true);const before=(await manager.catalog(thread,{})).items[0];await library.observe({session:{id:thread,provider:'codex',cwd:root,archived:false} as any,items:[]},[admitted.path]);const after=await manager.catalog(thread,{});expect(after.items).toHaveLength(1);expect(after.items[0].key).toBe(before.key);}finally{await docs.close();files.close();await rm(root,{recursive:true,force:true});}
});
