import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import type {SessionDetail,SessionItem} from '../src/shared/types.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {UwDocuments} from '../src/server/uw/documents.js';
import {FileLibrary} from '../src/server/uw/file-library.js';
import {FileReferenceRegistry} from '../src/server/uw/file-reference-registry.js';
import {fileReferenceId,readFileReferenceScope} from '../src/server/uw/file-reference-store.js';

const thread=randomUUID();
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),'mspace-delivery-'))),directory=join(root,'index');
 const docs=new UwDocuments({directory:join(root,'documents')});
 cleanup.push(async()=>{await docs.close();await rm(root,{recursive:true,force:true});});
 const session={id:thread,provider:'codex',cwd:root,archived:false} as SessionDetail['session'];
 return {root,directory,docs,session};
}
const reply=(text:string,fields:Partial<SessionItem>={}):SessionItem=>({id:randomUUID(),role:'assistant',kind:'agentMessage',text,timestamp:null,...fields});

it('distinguishes explicitly offered files from ordinary paths, examples and intermediate messages',async()=>{
 const {docs,session,root}=await fixture();
 for(const name of ['report.pdf','archive.zip','chart.png','legacy.txt'])await writeFile(join(root,name),'result');
 const items=[
  reply('[report](./report.pdf) ![chart](./chart.png) :codex-file-citation{path="archive.zip" purpose="output"}',{assistantPhase:'final'}),
  reply('[notes](<./legacy.txt>)'),
  reply('./report.pdf ./draft.pdf \x60./notes.txt\x60\n:codex-file-citation{path="untyped.pdf"}'),
  reply('[source](src.ts:77) [location](./doc.md#L4) invalid](./broken.txt)'),
  reply('[progress](work.pdf)',{assistantPhase:'commentary'}),
  reply('[question](question.pdf)',{asyncQuestions:[{title:'choose',options:null}]}),
  reply('[file](secret.txt)',{role:'user'}),reply('[file](private.txt)',{role:'tool'}),
  reply('[lock](~$report.xlsx) [scratch](draft.tmp) [cache](.cache/image.jpg) [scratch](tmp/preview.png)'),
 ];
 const files=await new FileLibrary(docs,async()=>({session,items} as SessionDetail)).discovered(thread);
 expect(files.filter(file=>file.delivered).map(file=>file.name).sort()).toEqual(['archive.zip','chart.png','legacy.txt','report.pdf']);
 expect(files.map(file=>file.name)).toEqual(expect.arrayContaining(['draft.pdf','notes.txt','work.pdf','src.ts','untyped.pdf','preview.png']));
 expect(files.some(file=>file.name==='private.txt'||file.name==='secret.txt')).toBe(false);
});

it('retains delivery across edits but never infers it from a saved file, an identically named file or a different owner',async()=>{
 const {docs,session,root,directory}=await fixture(),other=randomUUID();
 const file=join(root,'file.txt'),saved=join(root,'saved.txt'),copy=join(root,'other','file.txt');
 await mkdir(join(root,'other'));
 for(const path of [file,saved,copy])await writeFile(path,'data');
 await docs.open(thread,saved);
 const producer=new FileLibrary(docs,undefined,directory,false,async()=>[]);
 await producer.enrichRegistered(thread);
 await producer.observe({session,items:[]},[file,copy]);
 expect((await producer.registeredFiles()).some(row=>row.delivered)).toBe(false);
 expect((await producer.observe({session,items:[reply('[file](file.txt)')]})).changed).toBe(true);
 expect((await producer.observe({session,items:[reply('[file](file.txt)')]})).changed).toBe(false);
 await writeFile(file,'edited');
 await producer.observe({session,items:[]},[file]);
 await producer.observe({session:{...session,id:other},items:[]},[file]);
 const reader=new FileLibrary(docs,undefined,directory,true);
 expect((await reader.discovered(thread)).filter(row=>row.delivered).map(row=>row.sourcePath)).toEqual([file]);
 expect((await reader.registeredFiles()).filter(row=>row.delivered).map(row=>row.id)).toEqual([fileReferenceId(thread,file)]);
 expect((await reader.registeredFile(fileReferenceId(thread,file)))?.delivered).toBe(true);
});

it('backfills an old index from bounded native output batches once and keeps live registration incremental',async()=>{
 const {root,directory,docs}=await fixture();await mkdir(directory);
 const state=new DatabaseSync(join(root,'state_5.sqlite')),history=new DatabaseSync(join(root,'thread_history_1.sqlite'));
 cleanup.push(async()=>{state.close();history.close();});
 state.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,archived INTEGER,history_mode TEXT,rollout_path TEXT,updated_at_ms INTEGER,updated_at INTEGER)');
 state.prepare('INSERT INTO threads VALUES (?,?,?,0,?,?,1,1)').run(thread,'files',root,'paginated',join(root,'missing.jsonl'));
 history.exec('CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT,PRIMARY KEY(thread_id,turn_id));CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,created_at_ms INTEGER,PRIMARY KEY(thread_id,turn_id,item_id))');
 history.prepare('INSERT INTO thread_turns VALUES (?,?,1,?)').run(thread,'turn','completed');
 const add=(ordinal:number,body:object,type='agentMessage')=>history.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?,?,?,?)').run(thread,'turn','id-'+ordinal,ordinal,ordinal,type,JSON.stringify(body),ordinal);
 add(1,{text:'[preview](work.pdf)',phase:'commentary'});
 add(2,{text:'[prompt](ask.pdf)',phase:'final_answer',delivery:'async',questions:[{title:'choose',options:null}]});
 add(3,{status:'completed',changes:[{path:join(root,'patch.pdf')}]},'fileChange');
 for(let n=4;n<69;n++)add(n,{text:'no files'});
 add(69,{text:'[unknown](unregistered.pdf)',phase:'final_answer'});
 add(70,{text:'[download](result.pdf)',phase:'final_answer'});
 const db=new DatabaseSync(join(directory,'catalog.sqlite'));
 try{
  db.exec('CREATE TABLE registered_threads(thread_id TEXT PRIMARY KEY); CREATE TABLE references_index(thread_id TEXT NOT NULL,path TEXT NOT NULL,id TEXT,name TEXT NOT NULL,kind TEXT NOT NULL,size INTEGER,available INTEGER NOT NULL,updated_at TEXT,apps TEXT,PRIMARY KEY(thread_id,path))');
  db.prepare('INSERT INTO registered_threads VALUES (?)').run(thread);
  for(const name of ['work.pdf','ask.pdf','patch.pdf','result.pdf']){
   const path=join(root,name);await writeFile(path,'data');
   db.prepare('INSERT INTO references_index VALUES (?,?,?,?,?,4,1,NULL,?)').run(thread,path,fileReferenceId(thread,path),name,'pdf','["safari"]');
  }
 }finally{db.close();}
 expect(readFileReferenceScope(directory).some(row=>row.delivered)).toBe(false);
 await writeFile(join(directory,thread+'.cursor.json'),JSON.stringify({version:1,threadId:thread,backfilled:true,cursor:{revision:70,turnId:'turn',itemId:'id-70'}}));
 const source=new CodexAdapter({codexHome:root}),read=vi.spyOn(source,'read'),outputs=vi.spyOn(source,'fileOutputs');
 const provenance=vi.fn(async()=>[] as string[]),onChange=vi.fn();
 const options={directory,documents:docs,source,onChange,provenance};
 let registry=new FileReferenceRegistry(options);cleanup.push(()=>registry.close());
 registry.notify(thread);await registry.settled();
 expect(readFileReferenceScope(directory)).toHaveLength(4);
 expect(readFileReferenceScope(directory).filter(row=>row.delivered)).toMatchObject([{name:'result.pdf',apps:['safari']}]);
 expect(onChange).toHaveBeenCalledWith(thread);
 expect(provenance).not.toHaveBeenCalled();
 await registry.close();outputs.mockClear();
 add(71,{text:'[working](partial.pdf)',phase:'commentary'});
 add(72,{text:'[final](new.pdf)',phase:'final_answer'});
 await writeFile(join(root,'new.pdf'),'new');
 registry=new FileReferenceRegistry(options);registry.notify(thread);await registry.settled();
 expect(read.mock.calls.every(call=>call[2]?.metadataOnly)).toBe(true);
 expect(outputs.mock.calls.map(call=>call[1]?.revision)).toEqual([70]);
 expect(readFileReferenceScope(directory).filter(row=>row.delivered).map(row=>row.name).sort()).toEqual(['new.pdf','result.pdf']);
});
